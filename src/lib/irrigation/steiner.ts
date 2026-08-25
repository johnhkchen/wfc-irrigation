/**
 * The deterministic yardstick: a classic greedy Steiner-tree heuristic on the
 * same routing grid the WFC solver uses.
 *
 * "Efficient" is not a number until something else has laid the same pipe. So
 * this module routes the same {@link DripInput} the banded-WFC solver takes,
 * emits the same {@link DripNetwork}, and passes the same `validateNetwork` —
 * only greedily, with no rng anywhere. Two runs on one input are byte-for-byte
 * the same network.
 *
 * The heuristic, in one paragraph: start the tree at the source. Then, over
 * and over, find the unconnected terminal the tree can reach most cheaply and
 * splice in the whole shortest path to it. "Most cheaply" is a Dijkstra fanned
 * out from EVERY cell already in the tree at once, so a terminal is measured
 * against the nearest pipe rather than against the source — which is the whole
 * difference between a tree and a fan of separate runs. Entering a cell that
 * touches the existing tree costs {@link ADJACENT_COST} where an open cell
 * costs {@link OPEN_COST}: paths that hug pipe already in the ground are
 * cheaper than paths through open dirt, so parallel runs collapse onto shared
 * trunks instead of sprawling. A cell an EARLIER network already opened
 * (`DripInput.openGround`, trenches.ts) is cheaper still at
 * {@link SHARED_COST} — that ground needs no digging at all, and this is where
 * the yard's runs come to share one trench.
 *
 * Bands are tree depth — the hop count from the source along the pipe — which
 * is exactly the invariant `validateNetwork` enforces. A terminal whose path
 * would sit past `maxBands` is a run longer than drip tubing may be, so the
 * whole zone comes back null, the same answer `solveDrip` gives.
 *
 * Pure and framework-free, meters and y-down like everything in this folder.
 */
import type { DripCell, DripNetwork } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';
import { OPEN_TRENCH, solveDrip } from './wfc';

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const; // N E S W column deltas
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1
const OPP = [2, 3, 0, 1] as const;

/**
 * What it costs to route through a cell of open ground. Integers, not 1.0 and
 * 0.9, so the priority queue compares exactly and two runs can never disagree
 * about a tie by a rounding bit.
 */
export const OPEN_COST = 10;

/**
 * What it costs to route through a cell that already touches the tree: **0.9**
 * of an open cell. Small enough that a path never takes a long detour to hug
 * pipe, large enough that when two routes are otherwise a wash the one running
 * beside the existing trunk wins — which is how trunks form at all.
 */
export const ADJACENT_COST = 9;

/**
 * What it costs to route through a cell an EARLIER network already opened (or
 * the ground within one cell of it — `DripInput.openGround`): **0.5** of an
 * open cell, the cheapest ground on the grid.
 *
 * Deeper than the discount for hugging this run's own trunk, because the
 * saving is bigger. Two of this network's own runs side by side still need one
 * trench dug; a run that drops into a trench somebody else's pipe is already
 * lying in needs no digging at all. That is worth a real detour, and a half is
 * how long a detour it is worth: up to twice the cells, if they are cells
 * nobody has to open.
 */
export const SHARED_COST = 2;

/** Stand-in for "nothing has been dug yet" — indexing it always reads 0. */
const EMPTY_OPEN = new Uint8Array(0);

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

/**
 * Lay one zone's tubing greedily. Same input, same output, same validator as
 * `solveDrip` — null on the same refusals: nothing to water, a source on
 * ground no trench may open, a terminal that cannot be reached, or a run
 * longer than `maxBands` cells.
 */
export function routeSteiner(input: DripInput): DripNetwork | null {
	const { grid, passable, source, maxBands } = input;
	const { cols, rows, cellM } = grid;
	const n = cols * rows;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;

	if (input.emitters.length === 0) return null; // nothing to water
	if (!inGrid(source.col, source.row)) return null;
	const srcI = source.row * cols + source.col;
	if (!passable[srcI]) return null;

	const emitterFlag = new Uint8Array(n);
	/** Per-cell discharge, 0 = "use the network default" (see DripCell.emitterLph). */
	const emitterLph = new Float64Array(n);
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row)) return null;
		const i = e.row * cols + e.col;
		if (!passable[i]) return null; // must be pipe but cannot be
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}

	/** Ground earlier networks already opened; empty when this is the first. */
	const open = input.openGround ?? EMPTY_OPEN;

	// The tree so far, and the ground beside it.
	const inTree = new Uint8Array(n);
	const band = new Int32Array(n).fill(-1);
	const conn = new Uint8Array(n);
	/** 1 where a cell shares an edge with a cell already in the tree. */
	const treeAdj = new Uint8Array(n);
	let treeSize = 0;

	const join = (i: number, b: number): void => {
		inTree[i] = 1;
		band[i] = b;
		treeSize++;
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (inGrid(nc, nr)) treeAdj[nr * cols + nc] = 1;
		}
	};

	/** Terminals still to reach, ascending by cell index so ties resolve the same way twice. */
	const pending = new Set<number>();
	for (let i = 0; i < n; i++) if (emitterFlag[i]) pending.add(i);

	join(srcI, 0);
	pending.delete(srcI);

	// -- Dijkstra scratch, reused across rounds.
	//
	// The key is lexicographic — path cost first, then how deep the cell would
	// hang off the source — packed into one number as `cost * (n + 1) + depth`.
	// Cost decides; depth only breaks its ties, and it breaks them toward the
	// shallow attachment. That is what keeps a dense bed a comb hung off a
	// trunk instead of one enormous snake: both cost the same tubing, but the
	// snake spends the whole band budget and the comb spends almost none.
	const SPAN = n + 1;
	const key = new Float64Array(n);
	const depth = new Int32Array(n);
	const from = new Int32Array(n);
	const settled = new Uint8Array(n);
	// Every cell is pushed once as a tree source plus at most once per incoming
	// edge, so five slots a cell is a ceiling the queue can never reach.
	const heapD = new Float64Array(n * 5 + 8);
	const heapI = new Int32Array(n * 5 + 8);
	let heapLen = 0;

	const heapLess = (a: number, b: number): boolean =>
		heapD[a] < heapD[b] || (heapD[a] === heapD[b] && heapI[a] < heapI[b]);

	const heapPush = (d: number, i: number): void => {
		let k = heapLen++;
		heapD[k] = d;
		heapI[k] = i;
		while (k > 0) {
			const p = (k - 1) >> 1;
			if (!heapLess(k, p)) break;
			const td = heapD[k],
				ti = heapI[k];
			heapD[k] = heapD[p];
			heapI[k] = heapI[p];
			heapD[p] = td;
			heapI[p] = ti;
			k = p;
		}
	};

	const heapPop = (): number => {
		const top = heapI[0];
		heapLen--;
		if (heapLen > 0) {
			heapD[0] = heapD[heapLen];
			heapI[0] = heapI[heapLen];
			let k = 0;
			for (;;) {
				const l = k * 2 + 1,
					r = l + 1;
				let m = k;
				if (l < heapLen && heapLess(l, m)) m = l;
				if (r < heapLen && heapLess(r, m)) m = r;
				if (m === k) break;
				const td = heapD[k],
					ti = heapI[k];
				heapD[k] = heapD[m];
				heapI[k] = heapI[m];
				heapD[m] = td;
				heapI[m] = ti;
				k = m;
			}
		}
		return top;
	};

	/**
	 * The pending terminal the tree reaches most cheaply, and the path to it —
	 * a multi-source Dijkstra over passable ground, every tree cell a source at
	 * cost 0, stopped the moment a terminal settles. Null when none is
	 * reachable at all.
	 */
	const nearestTerminal = (): number => {
		key.fill(Infinity);
		depth.fill(0);
		from.fill(-1);
		settled.fill(0);
		heapLen = 0;
		for (let i = 0; i < n; i++)
			if (inTree[i]) {
				depth[i] = band[i];
				key[i] = band[i]; // cost 0, depth = the band it already has
				heapPush(key[i], i);
			}
		while (heapLen > 0) {
			const i = heapPop();
			if (settled[i]) continue;
			settled[i] = 1;
			if (pending.has(i)) return i; // cheapest, then shallowest, then lowest index
			const cost = Math.floor(key[i] / SPAN);
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (!passable[j] || settled[j]) continue;
				const step = open[j] === OPEN_TRENCH ? SHARED_COST : treeAdj[j] ? ADJACENT_COST : OPEN_COST;
				const nk = (cost + step) * SPAN + depth[i] + 1;
				if (nk < key[j]) {
					key[j] = nk;
					depth[j] = depth[i] + 1;
					from[j] = i;
					heapPush(nk, j);
				} else if (nk === key[j] && i < from[j]) {
					// Same cost and same depth by a different route: keep the
					// lower-index parent, so a tie never depends on settle order.
					from[j] = i;
				}
			}
		}
		return -1;
	};

	let longestBand = 0;
	while (pending.size > 0) {
		const target = nearestTerminal();
		if (target < 0) return null; // an emitter with no diggable path from the tree

		// Walk the path back to the tree, then splice it in root-first so every
		// cell's band is its parent's plus one — tree depth, which is what the
		// validator reads a band as.
		const path: number[] = [];
		for (let i = target; i >= 0 && !inTree[i]; i = from[i]) path.push(i);
		const root = from[path[path.length - 1]];
		if (root < 0 || !inTree[root]) return null; // unreachable; nearestTerminal already guards it
		path.reverse();

		if (band[root] + path.length > maxBands) return null; // longer than one run may be

		let prev = root;
		for (const i of path) {
			join(i, band[prev] + 1);
			if (band[i] > longestBand) longestBand = band[i];
			// The edge between them, both ends.
			const pc = prev % cols,
				pr = (prev / cols) | 0;
			for (let d = 0; d < 4; d++) {
				if ((pr + DR[d]) * cols + (pc + DC[d]) !== i) continue;
				conn[prev] |= DIR_BITS[d];
				conn[i] |= DIR_BITS[OPP[d]];
				break;
			}
			pending.delete(i);
			prev = i;
		}
	}

	// A tree of one cell carries no pipe at all — the source has no connection
	// to name, and a cell with an empty mask is not a network. That happens
	// only when the source is the zone's one and only emitter.
	if (treeSize < 2) return null;

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0;
	for (let i = 0; i < n; i++) {
		if (!inTree[i]) continue;
		const mask = conn[i];
		const p = popc4(mask);
		bits += p;
		if (p === 2 && mask !== (N | S) && mask !== (E | W)) elbows++;
		else if (p === 3) tees++;
		else if (p === 4) crosses++;
		cells.push({
			col: i % cols,
			row: (i / cols) | 0,
			connections: mask,
			band: band[i],
			emitter: emitterFlag[i] === 1,
			...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
		});
	}

	const tubingM = (bits / 2) * cellM;
	return {
		zoneId: input.zoneId,
		grid,
		source: { col: source.col, row: source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: [
			`greedy Steiner tree: ${input.emitters.length} terminals joined nearest-first, ${cells.length} pipe cells, ${tubingM.toFixed(2)} m of tubing, deepest band ${longestBand}/${maxBands}`,
			`path costs ${OPEN_COST} through open ground and ${ADJACENT_COST} beside pipe already laid (${(ADJACENT_COST / OPEN_COST).toFixed(2)}x), so runs gather onto shared trunks`,
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]
	};
}

/** What the two routers made of the same zone. */
export interface RouterComparison {
	/** The greedy tree, or null where the greedy router refused the zone. */
	steiner: DripNetwork | null;
	/** The banded-WFC tree, or null where the solver refused or ran out of attempts. */
	wfc: DripNetwork | null;
	/**
	 * `wfc.tubingM / steiner.tubingM` — above 1.0 means WFC laid more pipe
	 * than the greedy bound. Null when either router came back empty, or when
	 * the greedy tree measures zero meters, since neither is a ratio.
	 */
	ratio: number | null;
}

/**
 * Route one zone both ways and price the difference.
 *
 * The greedy tree is the yardstick: it optimizes tubing and nothing else,
 * where WFC also pays for turns, tees and kinks. A ratio near 1.0 says the
 * pretty layout costs nothing extra in pipe; a large one says the shaping is
 * being paid for in meters.
 */
export function compareRouters(input: DripInput): RouterComparison {
	const steiner = routeSteiner(input);
	const wfc = solveDrip(input);
	const ratio = steiner && wfc && steiner.tubingM > 0 ? wfc.tubingM / steiner.tubingM : null;
	return { steiner, wfc, ratio };
}
