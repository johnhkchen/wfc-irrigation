/**
 * The deterministic yardstick: a classic greedy Steiner-tree heuristic on the
 * same routing grid the WFC solver uses, plus a refinement pass that buys back
 * what greedy insertion order left on the table.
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
 * Greedy has a known weakness: whichever terminal was joined first got the
 * whole grid to itself, and everything after it had to work around that first
 * run. {@link improveSteiner} fixes what it can after the fact — it pulls each
 * terminal's private branch back out and re-routes it against the tree the
 * others built, keeping the new route only when it is strictly shorter, and it
 * runs the whole build a second time joining the FARTHEST terminal first, then
 * ships whichever of the two trees carries less tubing. Both halves are
 * deterministic and rng-free, so the refined tree is still one network per
 * input, and refining an already-refined tree changes nothing.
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

/** Which terminal the greedy build joins next: the cheapest, or the dearest. */
type InsertOrder = 'nearest' | 'farthest';

// ---------------------------------------------------------------------------
// The grid, the tree on it, and the fan-out both passes share
// ---------------------------------------------------------------------------

/**
 * The routing grid, the tree grown on it so far, and the Dijkstra scratch.
 *
 * One object because the greedy build and the refinement pass want exactly the
 * same three things: somewhere to record who a cell's parent is, a count of
 * how much tree is standing next to a cell (so the discount for hugging pipe
 * is right after a branch is pulled back OUT, not only as the tree grows), and
 * one reusable heap. Nothing here reads a clock or an rng.
 */
class RouteState {
	readonly n: number;
	/** 1 where a cell carries pipe. */
	readonly inTree: Uint8Array;
	/** Tree depth — hop count from the source — or -1 off the tree. */
	readonly band: Int32Array;
	/** The cell one hop nearer the source; -1 at the source and off the tree. */
	readonly parent: Int32Array;
	/** How many children a tree cell has. With `parent`, that is its degree. */
	readonly kids: Int32Array;
	/** How many tree cells share an edge with this cell. */
	readonly adj: Int32Array;
	/** Whose fan-out reached a cell, filled by {@link dijkstra}. */
	readonly from: Int32Array;
	size = 0;

	private readonly SPAN: number;
	private readonly key: Float64Array;
	private readonly depth: Int32Array;
	private readonly settledFlag: Uint8Array;
	private readonly heapD: Float64Array;
	private readonly heapI: Int32Array;
	private heapLen = 0;

	constructor(
		readonly cols: number,
		readonly rows: number,
		readonly passable: Uint8Array,
		readonly open: Uint8Array
	) {
		const n = cols * rows;
		this.n = n;
		this.inTree = new Uint8Array(n);
		this.band = new Int32Array(n).fill(-1);
		this.parent = new Int32Array(n).fill(-1);
		this.kids = new Int32Array(n);
		this.adj = new Int32Array(n);
		this.from = new Int32Array(n).fill(-1);
		// The Dijkstra key is lexicographic — path cost first, then how deep the
		// cell would hang off the source — packed into one number as
		// `cost * (n + 1) + depth`. Cost decides; depth only breaks its ties, and
		// it breaks them toward the shallow attachment. That is what keeps a
		// dense bed a comb hung off a trunk instead of one enormous snake: both
		// cost the same tubing, but the snake spends the whole band budget and
		// the comb spends almost none.
		this.SPAN = n + 1;
		this.key = new Float64Array(n);
		this.depth = new Int32Array(n);
		this.settledFlag = new Uint8Array(n);
		// Every cell is pushed once as a tree source plus at most once per
		// incoming edge, so five slots a cell is a ceiling the queue cannot reach.
		this.heapD = new Float64Array(n * 5 + 8);
		this.heapI = new Int32Array(n * 5 + 8);
	}

	inGrid(c: number, r: number): boolean {
		return c >= 0 && c < this.cols && r >= 0 && r < this.rows;
	}

	/** Hang `i` off `p` (or root it, at `p < 0`), band and neighbour counts kept. */
	join(i: number, p: number): void {
		this.inTree[i] = 1;
		this.parent[i] = p;
		this.band[i] = p < 0 ? 0 : this.band[p] + 1;
		if (p >= 0) this.kids[p]++;
		this.size++;
		const c = i % this.cols,
			r = (i / this.cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (this.inGrid(nc, nr)) this.adj[nr * this.cols + nc]++;
		}
	}

	/** Take `i` back out. Only ever called on a cell with no children left. */
	drop(i: number): void {
		const p = this.parent[i];
		if (p >= 0) this.kids[p]--;
		this.inTree[i] = 0;
		this.parent[i] = -1;
		this.band[i] = -1;
		this.size--;
		const c = i % this.cols,
			r = (i / this.cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (this.inGrid(nc, nr)) this.adj[nr * this.cols + nc]--;
		}
	}

	settled(i: number): boolean {
		return this.settledFlag[i] === 1;
	}

	private less(a: number, b: number): boolean {
		return (
			this.heapD[a] < this.heapD[b] ||
			(this.heapD[a] === this.heapD[b] && this.heapI[a] < this.heapI[b])
		);
	}

	private push(d: number, i: number): void {
		let k = this.heapLen++;
		this.heapD[k] = d;
		this.heapI[k] = i;
		while (k > 0) {
			const p = (k - 1) >> 1;
			if (!this.less(k, p)) break;
			const td = this.heapD[k],
				ti = this.heapI[k];
			this.heapD[k] = this.heapD[p];
			this.heapI[k] = this.heapI[p];
			this.heapD[p] = td;
			this.heapI[p] = ti;
			k = p;
		}
	}

	private pop(): number {
		const top = this.heapI[0];
		this.heapLen--;
		if (this.heapLen > 0) {
			this.heapD[0] = this.heapD[this.heapLen];
			this.heapI[0] = this.heapI[this.heapLen];
			let k = 0;
			for (;;) {
				const l = k * 2 + 1,
					r = l + 1;
				let m = k;
				if (l < this.heapLen && this.less(l, m)) m = l;
				if (r < this.heapLen && this.less(r, m)) m = r;
				if (m === k) break;
				const td = this.heapD[k],
					ti = this.heapI[k];
				this.heapD[k] = this.heapD[m];
				this.heapI[k] = this.heapI[m];
				this.heapD[m] = td;
				this.heapI[m] = ti;
				k = m;
			}
		}
		return top;
	}

	/**
	 * Multi-source Dijkstra over passable ground with every tree cell a source
	 * at cost 0. Returns the first target to settle — the one the tree reaches
	 * most cheaply, then most shallowly, then by lowest index — or, at
	 * `farthest`, the LAST one to settle after the whole grid is exhausted.
	 * -1 when no target is reachable at all.
	 */
	dijkstra(isTarget: (i: number) => boolean, farthest = false): number {
		const { n, cols, passable, open, inTree, band, adj, from, key, depth, SPAN } = this;
		key.fill(Infinity);
		depth.fill(0);
		from.fill(-1);
		this.settledFlag.fill(0);
		this.heapLen = 0;
		for (let i = 0; i < n; i++)
			if (inTree[i]) {
				depth[i] = band[i];
				key[i] = band[i]; // cost 0, depth = the band it already has
				this.push(key[i], i);
			}
		let last = -1;
		while (this.heapLen > 0) {
			const i = this.pop();
			if (this.settledFlag[i]) continue;
			this.settledFlag[i] = 1;
			if (isTarget(i)) {
				if (!farthest) return i;
				last = i;
			}
			const cost = Math.floor(key[i] / SPAN);
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!this.inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (!passable[j] || this.settledFlag[j]) continue;
				const step = open[j] === OPEN_TRENCH ? SHARED_COST : adj[j] > 0 ? ADJACENT_COST : OPEN_COST;
				const nk = (cost + step) * SPAN + depth[i] + 1;
				if (nk < key[j]) {
					key[j] = nk;
					depth[j] = depth[i] + 1;
					from[j] = i;
					this.push(nk, j);
				} else if (nk === key[j] && i < from[j]) {
					// Same cost and same depth by a different route: keep the
					// lower-index parent, so a tie never depends on settle order.
					from[j] = i;
				}
			}
		}
		return farthest ? last : -1;
	}

	/**
	 * The off-tree cells the last {@link dijkstra} would splice in to reach
	 * `target`, root-first: `path[0]`'s parent is already in the tree.
	 */
	pathTo(target: number): number[] {
		const path: number[] = [];
		for (let i = target; i >= 0 && !this.inTree[i]; i = this.from[i]) path.push(i);
		path.reverse();
		return path;
	}
}

// ---------------------------------------------------------------------------
// Reading the input, growing a tree, writing a network
// ---------------------------------------------------------------------------

interface Terminals {
	srcI: number;
	emitterFlag: Uint8Array;
	/** Per-cell discharge, 0 = "use the network default" (see DripCell.emitterLph). */
	emitterLph: Float64Array;
}

/** The terminals, or null on the refusals every router in this file shares. */
function readTerminals(input: DripInput): Terminals | null {
	const { grid, passable, source } = input;
	const { cols, rows } = grid;
	const n = cols * rows;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;

	if (input.emitters.length === 0) return null; // nothing to water
	if (!inGrid(source.col, source.row)) return null;
	const srcI = source.row * cols + source.col;
	if (!passable[srcI]) return null;

	const emitterFlag = new Uint8Array(n);
	const emitterLph = new Float64Array(n);
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row)) return null;
		const i = e.row * cols + e.col;
		if (!passable[i]) return null; // must be pipe but cannot be
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}
	return { srcI, emitterFlag, emitterLph };
}

/**
 * Grow one tree greedily in the given insertion order. Null on the same
 * refusals `routeSteiner` reports: a terminal nothing can reach, or a run
 * longer than `maxBands` cells.
 */
function growTree(input: DripInput, order: InsertOrder, t: Terminals): RouteState | null {
	const { grid, passable, maxBands } = input;
	const st = new RouteState(grid.cols, grid.rows, passable, input.openGround ?? EMPTY_OPEN);

	/** Terminals still to reach, ascending by cell index so ties resolve the same way twice. */
	const pending = new Set<number>();
	for (let i = 0; i < st.n; i++) if (t.emitterFlag[i]) pending.add(i);
	st.join(t.srcI, -1);
	pending.delete(t.srcI);

	const isPending = (i: number): boolean => pending.has(i);
	while (pending.size > 0) {
		const target = st.dijkstra(isPending, order === 'farthest');
		if (target < 0) return null; // an emitter with no diggable path from the tree
		// At farthest-first every terminal must have settled, or one of them is
		// walled off and this zone is refused just the same.
		if (order === 'farthest') for (const p of pending) if (!st.settled(p)) return null;

		// Splice the path in root-first so every cell's band is its parent's plus
		// one — tree depth, which is what the validator reads a band as.
		const path = st.pathTo(target);
		const root = st.from[path[0]];
		if (root < 0 || !st.inTree[root]) return null; // unreachable; dijkstra already guards it
		if (st.band[root] + path.length > maxBands) return null; // longer than one run may be

		let prev = root;
		for (const i of path) {
			st.join(i, prev);
			pending.delete(i);
			prev = i;
		}
	}
	return st;
}

/** Turn a standing tree into the network the rest of the planner reads. */
function emitNetwork(
	input: DripInput,
	st: RouteState,
	t: Terminals,
	notes: (deepestBand: number, tubingM: number, cellCount: number) => string[]
): DripNetwork | null {
	// A tree of one cell carries no pipe at all — the source has no connection
	// to name, and a cell with an empty mask is not a network. That happens
	// only when the source is the zone's one and only emitter.
	if (st.size < 2) return null;
	const { cols, cellM } = input.grid;

	const conn = new Uint8Array(st.n);
	let deepest = 0;
	for (let i = 0; i < st.n; i++) {
		if (!st.inTree[i]) continue;
		if (st.band[i] > deepest) deepest = st.band[i];
		const p = st.parent[i];
		if (p < 0) continue;
		const pc = p % cols,
			pr = (p / cols) | 0;
		for (let d = 0; d < 4; d++) {
			if ((pr + DR[d]) * cols + (pc + DC[d]) !== i) continue;
			conn[p] |= DIR_BITS[d];
			conn[i] |= DIR_BITS[OPP[d]];
			break;
		}
	}

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0;
	for (let i = 0; i < st.n; i++) {
		if (!st.inTree[i]) continue;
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
			band: st.band[i],
			emitter: t.emitterFlag[i] === 1,
			...(t.emitterLph[i] > 0 ? { emitterLph: t.emitterLph[i] } : {})
		});
	}

	const tubingM = (bits / 2) * cellM;
	return {
		zoneId: input.zoneId,
		grid: input.grid,
		source: { col: input.source.col, row: input.source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: notes(deepest, tubingM, cells.length)
	};
}

/**
 * Lay one zone's tubing greedily. Same input, same output, same validator as
 * `solveDrip` — null on the same refusals: nothing to water, a source on
 * ground no trench may open, a terminal that cannot be reached, or a run
 * longer than `maxBands` cells.
 */
export function routeSteiner(input: DripInput): DripNetwork | null {
	const t = readTerminals(input);
	if (!t) return null;
	const st = growTree(input, 'nearest', t);
	if (!st) return null;
	return emitNetwork(input, st, t, (deepest, tubingM, cellCount) => [
		`greedy Steiner tree: ${input.emitters.length} terminals joined nearest-first, ${cellCount} pipe cells, ${tubingM.toFixed(2)} m of tubing, deepest band ${deepest}/${input.maxBands}`,
		`path costs ${OPEN_COST} through open ground and ${ADJACENT_COST} beside pipe already laid (${(ADJACENT_COST / OPEN_COST).toFixed(2)}x), so runs gather onto shared trunks`,
		'deterministic: no rng, no sampling, no restarts — one input, one network'
	]);
}

// ---------------------------------------------------------------------------
// improveSteiner: delete-and-reroute, then the order duel
// ---------------------------------------------------------------------------

/** Read a finished network back into a standing tree. Null if it is not one. */
function stateFromNetwork(input: DripInput, net: DripNetwork, t: Terminals): RouteState | null {
	const { cols } = input.grid;
	const st = new RouteState(cols, input.grid.rows, input.passable, input.openGround ?? EMPTY_OPEN);
	// Shallowest first, so a cell's parent is always already standing.
	const cells = [...net.cells].sort((a, b) => a.band - b.band);
	for (const c of cells) {
		if (!st.inGrid(c.col, c.row)) return null;
		const i = c.row * cols + c.col;
		if (st.inTree[i]) return null; // the same cell twice is not a tree
		if (c.band === 0) {
			if (i !== t.srcI) return null;
			st.join(i, -1);
			continue;
		}
		let p = -1;
		for (let d = 0; d < 4; d++) {
			if (!(c.connections & DIR_BITS[d])) continue;
			const nc = c.col + DC[d],
				nr = c.row + DR[d];
			if (!st.inGrid(nc, nr)) continue;
			const j = nr * cols + nc;
			if (st.inTree[j] && st.band[j] === c.band - 1) {
				p = j;
				break;
			}
		}
		if (p < 0) return null; // no parent one band nearer the source
		st.join(i, p);
	}
	return st.inTree[t.srcI] ? st : null;
}

/**
 * Delete-and-reroute sweeps, in place.
 *
 * For each terminal in a fixed order — ascending cell index, so the sweep is
 * the same sweep twice — pull out its PRIVATE branch: the run from the
 * terminal back to the first cell that anchors anything else (a fork, another
 * terminal, or the source). Nothing else hangs off those cells, so taking them
 * out cannot orphan a neighbour. Then re-route to the terminal against the
 * tree the other terminals built, with the same fan-out the greedy build uses,
 * and keep the new run only when it is strictly shorter. A tie keeps the
 * original — otherwise two equally good routes could trade places forever.
 * Sweep until a whole pass changes nothing.
 */
function refineTree(st: RouteState, t: Terminals, maxBands: number): void {
	const terminals: number[] = [];
	for (let i = 0; i < st.n; i++) if (t.emitterFlag[i] && i !== t.srcI) terminals.push(i);

	for (;;) {
		let changed = false;
		for (const term of terminals) {
			if (!st.inTree[term] || st.kids[term] > 0) continue; // not a leaf: nothing private to pull

			const branch = [term];
			let p = st.parent[term];
			while (p >= 0 && p !== t.srcI && !t.emitterFlag[p] && st.kids[p] === 1) {
				branch.push(p);
				p = st.parent[p];
			}
			const anchor = p;
			if (anchor < 0) continue; // the source itself; nothing to re-route

			const oldParents = branch.map((i) => st.parent[i]);
			for (const i of branch) st.drop(i); // leaf-first, so each drop is childless

			const reached = st.dijkstra((i) => i === term);
			if (reached === term) {
				const path = st.pathTo(term);
				const root = st.from[path[0]];
				if (
					root >= 0 &&
					st.inTree[root] &&
					path.length < branch.length && // strictly shorter, or it was not worth it
					st.band[root] + path.length <= maxBands // a refinement past the budget is no refinement
				) {
					let prev = root;
					for (const i of path) {
						st.join(i, prev);
						prev = i;
					}
					changed = true;
					continue;
				}
			}
			// Nothing better: put the branch back exactly as it stood.
			for (let k = branch.length - 1; k >= 0; k--) st.join(branch[k], oldParents[k]);
		}
		if (!changed) return;
	}
}

/**
 * Buy back what greedy insertion order left on the table.
 *
 * Two passes, both deterministic and rng-free. First the delete-and-reroute
 * sweeps above, run on `net` itself. Then the ORDER DUEL: `routeSteiner`
 * joins the nearest terminal first, which is a good guess and not always the
 * right one, so this builds the farthest-first tree too, refines that the same
 * way, and ships whichever tree carries less tubing (a tie keeps nearest-first,
 * the order that was already here).
 *
 * Never returns more tubing than it was handed — when neither pass finds a
 * shorter tree it returns `net` itself, untouched — so it is safe to run over
 * any valid network, and running it on its own output changes nothing.
 */
export function improveSteiner(net: DripNetwork, input: DripInput): DripNetwork {
	const t = readTerminals(input);
	if (!t) return net;
	const cellM = input.grid.cellM;
	const tubing = (st: RouteState): number => (st.size - 1) * cellM;

	const near = stateFromNetwork(input, net, t);
	if (!near) return net; // not a tree this pass knows how to read; leave it alone
	refineTree(near, t, input.maxBands);
	const nearM = tubing(near);

	let best = near;
	let winner: InsertOrder = 'nearest';
	let farM: number | null = null;
	const far = growTree(input, 'farthest', t);
	if (far) {
		refineTree(far, t, input.maxBands);
		farM = tubing(far);
		if (farM < nearM - 1e-9) {
			best = far;
			winner = 'farthest';
		}
	}

	const bestM = tubing(best);
	if (bestM >= net.tubingM - 1e-9) return net; // nothing gained: hand back what came in

	const duel =
		farM === null
			? 'farthest-first found no tree, so the nearest-first one ships'
			: `insertion-order duel: nearest-first ${nearM.toFixed(2)} m vs farthest-first ${farM.toFixed(2)} m — kept ${winner}-first`;
	return (
		emitNetwork(input, best, t, (deepest, tubingM, cellCount) => [
			`refined Steiner tree: ${input.emitters.length} terminals, ${cellCount} pipe cells, ${tubingM.toFixed(2)} m of tubing, deepest band ${deepest}/${input.maxBands}`,
			`refined: ${net.tubingM.toFixed(2)} m → ${tubingM.toFixed(2)} m`,
			'delete-and-reroute swept every terminal in index order until a whole pass changed nothing',
			duel,
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]) ?? net
	);
}

/** What the two routers made of the same zone. */
export interface RouterComparison {
	/** The refined greedy tree, or null where the greedy router refused the zone. */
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
 * The deterministic tree is the yardstick, and it is the REFINED one: it
 * optimizes tubing and nothing else, where WFC also pays for turns, tees and
 * kinks, so the tighter it is the more honest the ratio. A ratio near 1.0 says
 * the pretty layout costs nothing extra in pipe; a large one says the shaping
 * is being paid for in meters.
 */
export function compareRouters(input: DripInput): RouterComparison {
	const greedy = routeSteiner(input);
	const steiner = greedy ? improveSteiner(greedy, input) : null;
	const wfc = solveDrip(input);
	const ratio = steiner && wfc && steiner.tubingM > 0 ? wfc.tubingM / steiner.tubingM : null;
	return { steiner, wfc, ratio };
}
