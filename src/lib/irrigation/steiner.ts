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
 * difference between a tree and a fan of separate runs. It fans out over
 * (cell, incoming direction) rather than over cells, so that carrying straight
 * on through a cell costs what the cell costs and turning in it costs
 * {@link TURN_COST} more: an installer pulls straight runs, and a staircase and
 * a straight pull are otherwise the same number of cells. Entering a cell that
 * touches the existing tree costs {@link ADJACENT_COST} where an open cell
 * costs {@link OPEN_COST}: paths that hug pipe already in the ground are
 * cheaper than paths through open dirt, so parallel runs collapse onto shared
 * trunks instead of sprawling. A cell an EARLIER network already opened
 * (`DripInput.openGround`, trenches.ts) is cheaper still at
 * {@link SHARED_COST} — that ground needs no digging at all, and this is where
 * the yard's runs come to share one trench; the ground within one cell of it
 * is priced like ground beside this run's own pipe, since it still has to be
 * dug.
 *
 * With open ground in hand the objective itself shifts: a tree is judged on
 * the meters it OPENS first and the meters of pipe it lays second, because
 * that is what the trencher is quoting. See {@link improveSteiner}.
 *
 * Greedy has a known weakness: whichever terminal was joined first got the
 * whole grid to itself, and everything after it had to work around that first
 * run. {@link improveSteiner} fixes what it can after the fact — it pulls each
 * terminal's private branch back out and re-routes it against the tree the
 * others built, keeping the new route only when the INSTALLER is better off
 * (`installerScore`, not raw meters, so the pass never trades one long run for
 * two short jogs), and it runs the whole build a second time joining the
 * FARTHEST terminal first, then ships whichever of the two trees is the
 * cheaper install. Both halves are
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
import { frictionLossKPa } from './hydraulic-audit';
import type { PortalGate } from './portals';
import { crossesOnce, gateAllows, withoutGate } from './portals';
import { networkPolylines, selfParallelStretches, withTautMeters } from './taut';
import { networkRiskM, riskExtraM, riskNote, withoutRisk, worstRiskDisk } from './risk';
import type { RiskDisk } from './risk';
import { routeOpen } from './open-tree';
import { routeTrident, teeSpacingCov } from './trident';
import { routeRowLines } from './row-lines';
import type { DripCell, DripNetwork, Vec2, Yard } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';
import type { PriceList } from './wfc';
import {
	OPEN_TRENCH,
	PARALLEL_RUN_PENALTY,
	installerScore,
	pricesFor,
	scoreFor,
	scoreTerms,
	solveDrip
} from './wfc';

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
 * What it costs to route through a cell an EARLIER network already opened
 * (`DripInput.openGround` at {@link OPEN_TRENCH}): **0.2** of an open cell,
 * the cheapest ground on the grid.
 *
 * Deeper than the discount for hugging this run's own trunk, because the
 * saving is bigger. Two of this network's own runs side by side still need one
 * trench dug; a run that drops into a trench somebody else's pipe is already
 * lying in needs no digging at all. That is worth a real detour, and a fifth
 * is how long a detour it is worth: up to five times the cells, if they are
 * cells nobody has to open.
 *
 * The ground WITHIN ONE CELL of that trench is a different thing and is priced
 * at {@link ADJACENT_COST} instead — heading for a corridor is worth a small
 * detour, but a meter beside a trench is still a meter somebody has to open,
 * and trenches.ts bills it as one. Pricing the halo as though it were free
 * makes a yard dig MORE, not less: on the sample yard it took the ground
 * opened from 135.5 m to 158.5 m, because every run wandered through a halo it
 * then had to pay to dig.
 */
export const SHARED_COST = 2;

/**
 * What it costs to change direction in a cell: **15**, an integer like every
 * other price here so the priority queue never compares a rounding bit.
 *
 * The Dijkstra below prices cells, and a path that stair-steps across a yard
 * touches exactly as many cells as one that runs straight — so without this
 * the two are the same route and the search picks between them on a tie. They
 * are not the same route to the person laying the pipe. Every direction change
 * is a bend stake driven, a coil fought straight again, or a fitting cut, and
 * an installer will walk a longer straight run rather than jog.
 *
 * Fifteen is a turn priced at **1.5 open cells** ({@link OPEN_COST} = 10),
 * which is {@link ELBOW_COST}'s scale against a meter of tubing carried onto
 * this grid: a turn is worth a real detour and never worth a long one. Small
 * enough that a run still bends around a keep-out without hesitating; large
 * enough that the staircase never wins a tie.
 */
export const TURN_COST = 15;

/**
 * What a step into ground under a tree costs on top of the cell itself, in the
 * same integer units the rest of this fan-out is priced in: **`OPEN_COST`
 * times what the risk multiplier adds**, rounded — 6, at
 * `RISK_COST_FACTOR` 1.6 and {@link OPEN_COST} 10.
 *
 * Integer, like every other price on this grid and for the same reason: a
 * fraction would put the priority queue's comparisons at the mercy of a
 * rounding bit and cost the router its determinism (see {@link TURN_COST}).
 * Zero wherever the run pays no risk at all, which is drip and every control,
 * and then the fan-out is the search it has always been.
 */
export function riskStepCost(input: DripInput): number {
	const factor = input.risk?.factor ?? 1;
	return factor > 1 ? Math.round(OPEN_COST * (factor - 1)) : 0;
}

/** States per cell in the fan-out: one per incoming direction, plus "no turn owed". */
const DIRS = 5;
/** The state a tree cell starts in — nothing was entered, so nothing is a turn. */
const FREE_DIR = 4;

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
	/**
	 * Which STATE a state was reached from, filled by {@link dijkstra}: index
	 * `i * DIRS + d`, where `d` is the direction the run was travelling when it
	 * entered cell `i` ({@link FREE_DIR} at a cell it started on).
	 */
	readonly from: Int32Array;
	/**
	 * The tree cell the last {@link pathTo} hangs its path off — the cell one
	 * hop back from `path[0]`, already carrying pipe. -1 before any path is read.
	 */
	attach = -1;
	size = 0;

	private readonly SPAN: number;
	private readonly turn: number;
	private readonly key: Float64Array;
	private readonly depth: Int32Array;
	private readonly settledFlag: Uint8Array;
	/** 1 once the CHEAPEST state of a cell has settled — what `settled` reports. */
	private readonly cellDone: Uint8Array;
	/** The state the last {@link dijkstra} settled its returned target in. */
	private hitState = -1;
	private readonly heapD: Float64Array;
	private readonly heapI: Int32Array;
	private heapLen = 0;

	constructor(
		readonly cols: number,
		readonly rows: number,
		readonly passable: Uint8Array,
		readonly open: Uint8Array,
		turnCost: number = TURN_COST,
		/**
		 * Ground under a tree (risk.ts), 1 per cell, and what a step into one
		 * costs on top of the cell. Empty and 0 leave the fan-out exactly the
		 * search it was before T-023-02 — which is every drip run and every
		 * control.
		 */
		readonly risk: Uint8Array = EMPTY_OPEN,
		readonly riskStep: number = 0,
		/**
		 * Where this run may cross into the ground its zone waters (portals.ts).
		 * Absent, every step is allowed and the search is exactly what it was
		 * before T-016-01.
		 */
		readonly gate: PortalGate | null = null
	) {
		const n = cols * rows;
		this.n = n;
		this.turn = turnCost;
		this.inTree = new Uint8Array(n);
		this.band = new Int32Array(n).fill(-1);
		this.parent = new Int32Array(n).fill(-1);
		this.kids = new Int32Array(n);
		this.adj = new Int32Array(n);
		this.from = new Int32Array(n * DIRS).fill(-1);
		// The Dijkstra key is lexicographic — path cost first, then how deep the
		// cell would hang off the source — packed into one number as
		// `cost * (n + 1) + depth`. Cost decides; depth only breaks its ties, and
		// it breaks them toward the shallow attachment. That is what keeps a
		// dense bed a comb hung off a trunk instead of one enormous snake: both
		// cost the same tubing, but the snake spends the whole band budget and
		// the comb spends almost none.
		this.SPAN = n + 1;
		this.key = new Float64Array(n * DIRS);
		this.depth = new Int32Array(n * DIRS);
		this.settledFlag = new Uint8Array(n * DIRS);
		this.cellDone = new Uint8Array(n);
		// A state is pushed once as a tree source plus at most once per state of
		// the one cell that can enter it in that direction, so DIRS slots a state
		// is a ceiling the queue cannot reach.
		this.heapD = new Float64Array(n * DIRS * DIRS + 8);
		this.heapI = new Int32Array(n * DIRS * DIRS + 8);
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
		return this.cellDone[i] === 1;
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
	 * The heading the pipe already runs on into tree cell `i` — the direction its
	 * parent edge points. {@link FREE_DIR} at the source, which no run enters.
	 */
	private headingInto(i: number): number {
		const p = this.parent[i];
		if (p < 0) return FREE_DIR;
		const pc = p % this.cols,
			pr = (p / this.cols) | 0;
		for (let d = 0; d < 4; d++) if ((pr + DR[d]) * this.cols + (pc + DC[d]) === i) return d;
		return FREE_DIR;
	}

	/**
	 * Multi-source Dijkstra over passable ground with every tree cell a source
	 * at cost 0. Returns the first target to settle — the one the tree reaches
	 * most cheaply, then most shallowly, then by lowest index — or, at
	 * `farthest`, the LAST one to settle after the whole grid is exhausted.
	 * -1 when no target is reachable at all.
	 *
	 * The search is over (cell, incoming direction), not cells: carrying on
	 * straight through a cell costs what the cell costs, and turning in it costs
	 * that plus {@link TURN_COST}. Same grid, same prices, same tie order — a
	 * staircase and a straight pull simply stop being the same route. A tree
	 * cell is entered from nowhere, so its first step out is never a turn.
	 */
	dijkstra(isTarget: (i: number) => boolean, farthest = false): number {
		const {
			n,
			cols,
			passable,
			open,
			risk,
			riskStep,
			inTree,
			band,
			adj,
			from,
			key,
			depth,
			SPAN,
			turn
		} = this;
		key.fill(Infinity);
		depth.fill(0);
		from.fill(-1);
		this.settledFlag.fill(0);
		this.cellDone.fill(0);
		this.heapLen = 0;
		this.hitState = -1;
		for (let i = 0; i < n; i++)
			if (inTree[i]) {
				const s = i * DIRS + this.headingInto(i);
				depth[s] = band[i];
				key[s] = band[i]; // cost 0, depth = the band it already has
				this.push(key[s], s);
			}
		let last = -1;
		let lastState = -1;
		while (this.heapLen > 0) {
			const s = this.pop();
			if (this.settledFlag[s]) continue;
			this.settledFlag[s] = 1;
			const i = (s / DIRS) | 0;
			const din = s - i * DIRS;
			// A cell settles once, in the cheapest direction it can be entered by;
			// its dearer states stay live, because a turn paid here can be cheaper
			// than the two a straighter arrival would owe further on.
			if (!this.cellDone[i]) {
				this.cellDone[i] = 1;
				if (isTarget(i)) {
					if (!farthest) {
						this.hitState = s;
						return i;
					}
					last = i;
					lastState = s;
				}
			}
			const cost = Math.floor(key[s] / SPAN);
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!this.inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				// A tree cell is already a source at cost 0; there is never anything
				// to gain by walking into one from outside.
				if (!passable[j] || inTree[j]) continue;
				// One way in: a step across the edge of the zone's own ground is
				// allowed at that area's portal and nowhere else.
				if (this.gate && !gateAllows(this.gate, i, j)) continue;
				const js = j * DIRS + d;
				if (this.settledFlag[js]) continue;
				// Ground an earlier run already opened is the cheapest there is. The
				// cell BESIDE it is worth exactly what a cell beside this run's own
				// pipe is worth and no more: heading for a corridor is worth a small
				// detour, but that meter still has to be opened by somebody.
				const base =
					open[j] === OPEN_TRENCH
						? SHARED_COST
						: open[j] !== 0 || adj[j] > 0
							? ADJACENT_COST
							: OPEN_COST;
				// And the trees. A cell under one is a cell somebody reopens
				// through a root mat, so it is dearer whatever else it is — a
				// shared trench beside a trunk is still beside the trunk.
				const step = base + (risk.length > 0 && risk[j] ? riskStep : 0);
				// The turn is charged where it is made — leaving cell `i` on a
				// heading it was not entered on.
				const bend = din !== FREE_DIR && din !== d ? turn : 0;
				const nk = (cost + step + bend) * SPAN + depth[s] + 1;
				if (nk < key[js]) {
					key[js] = nk;
					depth[js] = depth[s] + 1;
					from[js] = s;
					this.push(nk, js);
				} else if (nk === key[js] && s < from[js]) {
					// Same cost and same depth by a different route: keep the
					// lower-index predecessor, so a tie never depends on settle order.
					from[js] = s;
				}
			}
		}
		if (farthest) this.hitState = lastState;
		return farthest ? last : -1;
	}

	/**
	 * The off-tree cells the last {@link dijkstra} would splice in to reach
	 * `target`, root-first: `path[0]`'s parent is {@link attach}, which is
	 * already in the tree.
	 */
	pathTo(target: number): number[] {
		const path: number[] = [];
		this.attach = -1;
		for (let s = this.hitState; s >= 0; s = this.from[s]) {
			const i = (s / DIRS) | 0;
			if (this.inTree[i]) {
				this.attach = i;
				break;
			}
			path.push(i);
		}
		if (this.attach < 0 || path.length === 0 || path[0] !== target) {
			// The walk did not end on the tree, or `target` is not the cell the last
			// fan-out settled: there is no path to splice.
			this.attach = -1;
			return [];
		}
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

/**
 * The deepest band this run may reach — `maxBands`, and the pressure rail
 * (T-016-03) where the caller set one.
 *
 * A band IS a cell of pipe from the source, so at the run's whole flow the
 * friction down to a cell of band `b` is exactly `b` cell-steps of
 * Hazen-Williams: a fixed price per band. "No path may lose more than this
 * zone's whole budget" is therefore a band ceiling and nothing more exotic,
 * which is why it is enforced beside `maxBands` rather than as a second
 * mechanism. Pricing at the WHOLE flow is what makes it a bound: no segment of
 * the run can ever carry more than that.
 *
 * A rail so tight that not even the first cell fits leaves a ceiling of 0, and
 * the router refuses the zone — which is the honest answer, and the one the
 * remediation ladder is there to catch.
 */
export function bandCeiling(input: DripInput): number {
	const rail = input.lossRail;
	if (!rail || !(rail.budgetKPa > 0)) return input.maxBands;
	const perCell = frictionLossKPa(rail.cls, rail.flowLph, input.grid.cellM);
	if (!(perCell > 0)) return input.maxBands;
	return Math.min(input.maxBands, Math.floor(rail.budgetKPa / perCell));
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
	const { grid, passable } = input;
	const maxBands = bandCeiling(input);
	const st = new RouteState(
		grid.cols,
		grid.rows,
		passable,
		input.openGround ?? EMPTY_OPEN,
		input.turnCost ?? TURN_COST,
		input.risk?.cells ?? EMPTY_OPEN,
		riskStepCost(input),
		input.portals ?? null
	);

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
		const root = st.attach;
		if (path.length === 0 || root < 0) return null; // unreachable; dijkstra already guards it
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
	// Measured the way it is laid: each run pulled taut inside its own corridor
	// (taut.ts), which is the figure the parts list and the installer's score
	// price. `tubingM` stays the grid's own cell-to-cell count.
	return withTautMeters({
		zoneId: input.zoneId,
		grid: input.grid,
		source: { col: input.source.col, row: input.source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: notes(deepest, tubingM, cells.length)
	});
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
		`a direction change costs ${input.turnCost ?? TURN_COST} on top of the cell (${((input.turnCost ?? TURN_COST) / OPEN_COST).toFixed(2)} open cells), so the search buys long straight runs rather than stair-steps`,
		'deterministic: no rng, no sampling, no restarts — one input, one network'
	]);
}

// ---------------------------------------------------------------------------
// improveSteiner: delete-and-reroute, then the order duel
// ---------------------------------------------------------------------------

/** Read a finished network back into a standing tree. Null if it is not one. */
function stateFromNetwork(input: DripInput, net: DripNetwork, t: Terminals): RouteState | null {
	const { cols } = input.grid;
	const st = new RouteState(
		cols,
		input.grid.rows,
		input.passable,
		input.openGround ?? EMPTY_OPEN,
		input.turnCost ?? TURN_COST,
		input.risk?.cells ?? EMPTY_OPEN,
		riskStepCost(input),
		input.portals ?? null
	);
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
 * Cells of a run that nobody has dug yet — the meters this run opens itself.
 *
 * A cell already carrying an earlier network's trench is ground that needs no
 * digging, so it is not counted. With no open ground in hand this is simply
 * the cell count.
 */
function freshCells(st: RouteState, cells: readonly number[]): number {
	let fresh = 0;
	for (const i of cells) if (st.open[i] !== OPEN_TRENCH) fresh++;
	return fresh;
}

/** Whether `path` is cheaper to dig than `branch`: fresh ground first, pipe second. */
function cheaperToDig(st: RouteState, path: readonly number[], branch: readonly number[]): boolean {
	const a = freshCells(st, path);
	const b = freshCells(st, branch);
	return a < b || (a === b && path.length < branch.length);
}

/** The whole standing tree's fresh ground, in cells. */
function freshSize(st: RouteState): number {
	let fresh = 0;
	for (let i = 0; i < st.n; i++) if (st.inTree[i] && st.open[i] !== OPEN_TRENCH) fresh++;
	return fresh;
}

/**
 * What the tree standing in `st` costs against `prices`, without building the
 * network to ask — the same number `scoreFor` returns for the network this
 * tree emits.
 *
 * Same terms, one pass over the grid and no allocation: the refinement pass
 * asks this once per candidate re-route, which is far too often to be emitting
 * a whole `DripNetwork` and walking it with a Map. The equality with the score
 * of the emitted network is pinned by a test — if one of the two ever moves,
 * the test says so rather than the router quietly choosing by a stale price
 * list.
 *
 * `conn` is scratch the caller owns and this fills; it must be `st.n` long.
 */
function stateScore(
	st: RouteState,
	t: Terminals,
	cellM: number,
	conn: Uint8Array,
	prices: PriceList,
	parallelPenalty: number,
	/** What a meter under a tree costs ON TOP of itself — `factor - 1`, 0 risk-blind. */
	riskExtraPerM = 0
): number {
	const { cols, n } = st;
	conn.fill(0);
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0,
		kinkPairs = 0,
		parallelPairs = 0,
		nonEmitter = 0,
		deepest = 0,
		riskCells = 0,
		sharedCells = 0;
	for (let i = 0; i < n; i++) {
		if (!st.inTree[i]) continue;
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
	const isElbow = (m: number): boolean => popc4(m) === 2 && m !== (N | S) && m !== (E | W);
	for (let i = 0; i < n; i++) {
		if (!st.inTree[i]) continue;
		const mask = conn[i];
		const deg = popc4(mask);
		bits += deg;
		if (isElbow(mask)) elbows++;
		else if (deg === 3) tees++;
		else if (deg === 4) crosses++;
		if (st.band[i] > deepest) deepest = st.band[i];
		if (!t.emitterFlag[i]) nonEmitter++;
		if (st.open[i] === OPEN_TRENCH) sharedCells++;
		if (riskExtraPerM > 0 && st.risk.length > 0 && st.risk[i]) riskCells++;
		const col = i % cols;
		// East and south only, so each unordered pair of neighbours is seen
		// once; the column guard keeps `i + 1` on the last column from being
		// read as the next row's first cell, which shares no wall with it.
		if (col + 1 < cols && st.inTree[i + 1]) {
			if (mask & E) {
				if (isElbow(mask) && isElbow(conn[i + 1])) kinkPairs++;
			} else parallelPairs++;
		}
		if (i + cols < n && st.inTree[i + cols]) {
			if (mask & S) {
				if (isElbow(mask) && isElbow(conn[i + cols])) kinkPairs++;
			} else parallelPairs++;
		}
	}
	const tubingM = (bits / 2) * cellM;
	return (
		tubingM -
		sharedCells * cellM +
		// The trees, priced the same way the fan-out prices them, so a sweep
		// cannot undo a detour the greedy build paid for (T-023-02).
		riskCells * cellM * riskExtraPerM +
		prices.elbow * elbows +
		prices.tee * tees +
		prices.cross * crosses +
		prices.kinkPair * kinkPairs +
		prices.nonEmitter * nonEmitter +
		prices.depth * deepest +
		parallelPenalty * parallelPairs
	);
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
function refineTree(st: RouteState, t: Terminals, input: DripInput): void {
	const maxBands = bandCeiling(input);
	const conn = new Uint8Array(st.n);
	const prices = pricesFor(input);
	const penalty = input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY;
	const riskExtraPerM = Math.max(0, (input.risk?.factor ?? 1) - 1);
	const score = (): number =>
		stateScore(st, t, input.grid.cellM, conn, prices, penalty, riskExtraPerM);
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
			const was = score(); // the tree as it stands, branch included
			for (const i of branch) st.drop(i); // leaf-first, so each drop is childless

			const reached = st.dijkstra((i) => i === term);
			if (reached === term) {
				const path = st.pathTo(term);
				const root = st.attach;
				if (
					path.length > 0 &&
					root >= 0 &&
					st.band[root] + path.length <= maxBands // a refinement past the budget is no refinement
				) {
					let prev = root;
					for (const i of path) {
						st.join(i, prev);
						prev = i;
					}
					// Accept iff the INSTALLER is better off: meters of fresh ground
					// and pipe, plus what the fittings the re-route lands on cost to
					// cut. A shorter run that arrives as a tee into the middle of a
					// straight trunk is not an improvement, and priced this way it no
					// longer reads as one. A tie keeps the original — otherwise two
					// equally good routes could trade places forever.
					if (score() < was - 1e-9) {
						changed = true;
						continue;
					}
					// Worse or a wash: take the new run back out, leaf-first.
					for (let k = path.length - 1; k >= 0; k--) st.drop(path[k]);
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
 * way, and ships whichever tree is cheaper to dig (a tie keeps nearest-first,
 * the order that was already here).
 *
 * "Cheaper to dig" is meters of FRESH ground first and meters of pipe second.
 * On a zone routed cold the two are the same number and this is plain "less
 * tubing" — never returns more tubing than it was handed, and returns `net`
 * itself untouched when neither pass finds a better tree. Handed
 * `DripInput.openGround`, they part company: a run that drops into a trench
 * somebody already opened is cheaper to dig than a shorter one through fresh
 * dirt, and this pass will spend pipe to buy that. Which is the whole point of
 * routing a yard in sequence — see trenches.ts.
 *
 * Safe to run over any valid network, and running it on its own output changes
 * nothing either way.
 */
export function improveSteiner(net: DripNetwork, input: DripInput): DripNetwork {
	const t = readTerminals(input);
	if (!t) return net;
	const cellM = input.grid.cellM;
	const tubing = (st: RouteState): number => (st.size - 1) * cellM;
	/** Meters of ground a tree opens itself — its pipe, less what is already dug. */
	const digM = (st: RouteState): number => Math.max(0, freshSize(st) - 1) * cellM;
	/** What a tree costs the person installing it — the only judge in this pass. */
	const conn = new Uint8Array(input.grid.cols * input.grid.rows);
	const prices = pricesFor(input);
	const penalty = input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY;
	const cost = (st: RouteState): number => stateScore(st, t, cellM, conn, prices, penalty);

	const near = stateFromNetwork(input, net, t);
	if (!near) return net; // not a tree this pass knows how to read; leave it alone
	const wasDigM = digM(near);
	const wasCost = scoreFor(input, net);
	refineTree(near, t, input);
	const nearM = tubing(near);

	let best = near;
	let winner: InsertOrder = 'nearest';
	let farM: number | null = null;
	const far = growTree(input, 'farthest', t);
	if (far) {
		refineTree(far, t, input);
		farM = tubing(far);
		// The duel is settled on the installer's bill, not on meters: the tree
		// that lays a little more tape off two tees beats the tighter one that
		// cuts five. A tie keeps nearest-first, the order that was already here.
		if (cost(far) < cost(near) - 1e-9) {
			best = far;
			winner = 'farthest';
		}
	}

	// Nothing gained: hand back what came in.
	const bestCost = cost(best);
	if (!(bestCost < wasCost - 1e-9)) return net;
	const bestDigM = digM(best);

	const duel =
		farM === null
			? 'farthest-first found no tree, so the nearest-first one ships'
			: `insertion-order duel: nearest-first ${nearM.toFixed(2)} m vs farthest-first ${farM.toFixed(2)} m — kept ${winner}-first`;
	const dug = input.openGround
		? [
				`ground opened: ${wasDigM.toFixed(2)} m → ${bestDigM.toFixed(2)} m — the meters this run ` +
					`digs itself, the rest dropping into trench earlier runs already opened`
			]
		: [];
	return (
		emitNetwork(input, best, t, (deepest, tubingM, cellCount) => [
			`refined Steiner tree: ${input.emitters.length} terminals, ${cellCount} pipe cells, ${tubingM.toFixed(2)} m of tubing, deepest band ${deepest}/${input.maxBands}`,
			`refined: ${net.tubingM.toFixed(2)} m → ${tubingM.toFixed(2)} m`,
			`installer cost: ${wasCost.toFixed(2)} → ${bestCost.toFixed(2)} — ${scoreTerms(prices)}`,
			...dug,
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
	/** What the greedy tree costs the installer, or null where there is none. */
	steinerScore: number | null;
	/** What the WFC tree costs the installer, or null where there is none. */
	wfcScore: number | null;
	/**
	 * Which tree the installer is better off with — the one with the lower
	 * {@link installerScore}. `'steiner'` on a tie, the answer that was already
	 * here. Null when either router came back empty and there is nothing to
	 * compare.
	 */
	cheaper: SupplyRouter | null;
}

/**
 * Route one zone both ways and price the difference.
 *
 * The deterministic tree is the yardstick, and it is the REFINED one: it
 * optimizes the installer's bill and nothing else, so the tighter it is the
 * more honest the comparison. Two numbers come back for it. `ratio` is the
 * old one — meters against meters, which says how much pipe the sampled
 * layout costs. `cheaper` is the one that decides anything: both trees priced
 * by {@link installerScore}, so a layout that saves a meter of tape by cutting
 * a tee reads as what it is, which is more expensive.
 */
export function compareRouters(input: DripInput, steiner?: DripNetwork | null): RouterComparison {
	// A caller that has already routed this input deterministically hands the
	// tree in rather than paying for it twice; the answer is the same either way.
	const tree =
		steiner !== undefined
			? steiner
			: (() => {
					const greedy = routeSteiner(input);
					return greedy ? improveSteiner(greedy, input) : null;
				})();
	const wfc = solveDrip(input);
	const ratio = tree && wfc && tree.tubingM > 0 ? wfc.tubingM / tree.tubingM : null;
	const score = (net: DripNetwork | null): number | null => (net ? scoreFor(input, net) : null);
	const steinerScore = score(tree);
	const wfcScore = score(wfc);
	const cheaper: SupplyRouter | null =
		steinerScore === null || wfcScore === null
			? null
			: wfcScore < steinerScore - 1e-9
				? 'wfc'
				: 'steiner';
	return { steiner: tree, wfc, ratio, steinerScore, wfcScore, cheaper };
}

// ---------------------------------------------------------------------------
// routeSupply: the one entry point every supply run in a plan goes through
// ---------------------------------------------------------------------------

/**
 * Which router lays a supply run.
 *
 * `steiner` is the shipping answer and the default. `wfc` exists so a test can
 * dig the same yard the old way and measure the difference; nothing on the
 * shipping path ever asks for it.
 */
export type SupplyRouter = 'steiner' | 'wfc';

/** What {@link routeSupply} needs to know beyond the input itself. */
export interface SupplyRouteOptions {
	/** What this run is made of, named in the notes — a pipe class from components.ts. */
	tubing?: string;
	/** Which router lays it (default `steiner`). */
	router?: SupplyRouter;
	/**
	 * Plan supply runs in the OPEN — on true free-space Euclidean distances —
	 * before validating them on the grid (T-019-01, open-tree.ts). Default true,
	 * and true is the shipping behavior.
	 *
	 * Only a test standing up the pre-T-019-01 control has any business turning
	 * it off. Routing only: no hard rule, no domain and no validator reads it,
	 * and the banded-WFC solver does not read it at all.
	 */
	openRoute?: boolean;
	/**
	 * Lay this run under its portal gate WITHOUT the free-first attempt below.
	 *
	 * The free-first shortcut exists because a run that already crosses once
	 * has nothing to gain from being told where. A caller that has already
	 * chosen the crossing on purpose — the feed-point pass in feed-choice.ts,
	 * which picked that cell for the pressure it saves — is not asking that
	 * question, and letting the free route win would quietly throw its answer
	 * away.
	 */
	forceGate?: boolean;
	/**
	 * The yard this run is dug in. With one in hand the run is PLANNED IN THE
	 * OPEN first (open-tree.ts): its topology is chosen on true free-space
	 * Euclidean distances rather than on rectilinear grid ones, junctions
	 * settle toward the ~120 degree meet, and a corridor beside a bed edge or a
	 * path edge is priced a little under open ground. The grid still validates
	 * the result and the grid router still lays every run the open plan cannot.
	 *
	 * Without one, this is exactly the router that shipped before T-019-01.
	 */
	yard?: Yard;
	/**
	 * Offer the CONSTRUCTED trident (trident.ts) alongside the free-space
	 * Steiner tree, and ship whichever of the two costs the installer less
	 * (T-024-02).
	 *
	 * Set by the callers laying a TRENCHED run out to a spread of devices — the
	 * sprinkler laterals (laterals.ts) and the drip supply spines (plan.ts) —
	 * because those are the runs a crew digs as string lines and the ones a
	 * spine-and-branches shape is a real answer for. The mainline is not one of
	 * them: it runs from the tap to a handful of valve boxes, there is no
	 * lattice under it, and asking a second router about it would be a solve
	 * bought for a note that always reads "the Steiner tree ships".
	 *
	 * Off leaves this function exactly what it was before T-024-02.
	 */
	trident?: boolean;
	/**
	 * Offer the CONSTRUCTED row lines (row-lines.ts) as the third candidate
	 * alongside the Steiner tree and the trident (T-026-02). Default true, and
	 * true is the shipping behavior — but it only ever changes anything where
	 * the caller also handed over {@link DripInput.headRows}, because a run with
	 * no rows behind it has no rows to lay lines down.
	 *
	 * Only a test standing up the pre-T-026-02 control has any business turning
	 * it off.
	 */
	rowLines?: boolean;
	/**
	 * The trenches this yard has ALREADY OPENED, as they were laid
	 * (`OpenGround.lines`, trenches.ts) — handed to the OPEN planner so it can
	 * follow one rather than cut a second beside it (T-026-03, open-tree.ts
	 * `OpenRouteOptions.trenchLines`).
	 *
	 * The same record `DripInput.openGround` is masked from, so the two halves
	 * of the router see one yard: until this existed the grid half knew where
	 * the ground was open and the half that chooses the SHAPE did not, and
	 * every station after the first won the duel by riding trenches as a comb.
	 *
	 * Absent or empty is exactly the behavior that shipped before it.
	 */
	trenchLines?: readonly (readonly Vec2[])[];
}

/**
 * Lay one supply run — mainline, a station's laterals, a drip spine out to
 * scattered plants — deterministically.
 *
 * A supply run has FIXED terminals: the valve box is where it is, the heads
 * are where they are, and there is no shape to discover. So the greedy tree
 * refined ({@link routeSteiner} then {@link improveSteiner}) is simply the
 * best known answer, and sampling toward it was indirection. The banded-WFC
 * solver keeps the job it is genuinely for — laying a dense emitter field
 * inside a bed, where the shape of the lattice is the whole question.
 *
 * The sampler is still run once, through {@link compareRouters}, and what it
 * would have laid goes in the notes. That is information for a person reading
 * the plan, not a vote: the deterministic tree ships either way.
 *
 * Null on the refusals `routeSteiner` reports — nothing to water, a source on
 * ground no trench may open, a terminal nothing reaches, a run past `maxBands`.
 */
export function routeSupply(input: DripInput, opts: SupplyRouteOptions = {}): DripNetwork | null {
	if ((opts.router ?? 'steiner') === 'wfc') {
		// The sampler cannot be told where to cross a zone's edge — no rule of its
		// reads a portal — so it is not handed one at all. Half-reading it (its
		// own deterministic bound obeying, its samples not) would leave the arm
		// answering neither question.
		return solveDrip(withoutGate(input));
	}

	// One way in (T-016-01). The run is laid FREE first and then asked whether
	// it already came onto the ground it waters once, which is usually the
	// answer — a run that crossed once because that was the cheapest thing to
	// do has nothing to gain from being told where to cross, and re-routing it
	// through a portal it was never going to use could only cost meters. Only
	// the run that walked in twice is laid again under the gate.
	const gate = input.portals ?? null;
	if (!gate) return layRun(input, opts);
	if (opts.forceGate) {
		const pinned = layRun(input, opts);
		if (pinned) pinned.notes.push(...gate.notes);
		return pinned;
	}

	const free = layRun(withoutGate(input), opts);
	if (free && crossesOnce(free, gate)) {
		free.notes.push(...gate.notes);
		return free;
	}
	const gated = layRun(input, opts);
	if (gated) {
		gated.notes.push(
			...gate.notes,
			`laid again under that rule: routed freely this run crossed onto the ground it waters ` +
				`more than once`
		);
		return gated;
	}
	// No run obeys the rule at all. A plan that refuses the yard is worse than
	// one that crosses twice and says so.
	if (free)
		free.notes.push(
			'no run reaches everything this one waters while crossing onto that ground once, so ' +
				'this one crosses wherever it must'
		);
	return free;
}

/**
 * Could this run have had anything to do with a tree? Its own bounding box,
 * grown by the widest risk disk in the yard, against each trunk — cheap, and
 * conservative in the only direction that matters: it says yes wherever a
 * detour could have been on the table.
 */
function nearAnyDisk(net: DripNetwork, disks: readonly RiskDisk[]): boolean {
	if (disks.length === 0) return false;
	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	for (const line of networkPolylines(net))
		for (const [x, y] of line) {
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
	if (!Number.isFinite(minX)) return false;
	for (const disk of disks) {
		const r = disk.radiusM;
		if (
			disk.at[0] >= minX - r &&
			disk.at[0] <= maxX + r &&
			disk.at[1] >= minY - r &&
			disk.at[1] <= maxY + r
		)
			return true;
	}
	return false;
}

/**
 * The same run, laid with the trees taken out of the price list — the control
 * a risk note quotes its detour against. Null wherever the run does not solve
 * risk-blind either, and then the note simply has nothing to compare with.
 */
function riskBlindRoute(input: DripInput): DripNetwork | null {
	const blind = withoutRisk(input);
	const greedy = routeSteiner(blind);
	return greedy ? improveSteiner(greedy, blind) : null;
}

/** One run laid by the deterministic router, with its notes written. */
function layRun(input: DripInput, opts: SupplyRouteOptions): DripNetwork | null {
	const greedy = routeSteiner(input);
	if (!greedy) return null;
	const grid = improveSteiner(greedy, input);

	// Planned in the open wherever the yard is in hand. A portal gate is a rule
	// about which CELL a run crosses on, and the open plan has no cells — so the
	// plan chooses the shape and the raster keeps the rule when the run is
	// traced back onto it (open-tree.ts). A shape no gated chain can follow
	// simply comes back null and the grid router lays it.
	//
	// Both runs are laid and the one that lays less pipe ships. On a yard with
	// something to sweep round that is the open plan by a wide margin; on a
	// fence bed, where straight was already optimal, the two agree and the grid
	// route is kept unchanged.
	const open =
		opts.yard && opts.openRoute !== false
			? routeOpen(input, {
					yard: opts.yard,
					maxBands: bandCeiling(input),
					gate: input.portals ?? null,
					...(opts.trenchLines && opts.trenchLines.length > 0
						? { trenchLines: opts.trenchLines }
						: {})
				})
			: null;
	// Judged the way the trencher quotes: meters of ground this run has to OPEN
	// first, meters of pipe second. With no trench already in the yard the two
	// are the same number and this is plain "less pipe"; where an earlier run
	// has opened one, a route that drops into it beats a shorter one through
	// fresh dirt — which is the whole point of routing a yard in sequence
	// (trenches.ts), and it is the grid router that knows how to do it.
	// The trees (T-023-02). A run that pays the tree-risk multiplier is judged
	// on meters PLUS what the meters under a tree cost on top of themselves —
	// otherwise the open plan would sweep round a trunk, come back a meter
	// longer, and lose to the grid route it went round to beat. At factor 1,
	// which is drip and every control, `riskExtraM` is zero and every number
	// below is exactly the number that shipped before this existed.
	const riskFactor = input.risk?.factor ?? 1;
	const disks = input.risk?.disks ?? [];

	const gridRiskM = networkRiskM(grid, disks);
	const openRiskM = open ? networkRiskM(open, disks) : 0;
	// The control the risk note is measured against: this same run laid by this
	// same fan-out with the trees taken out of the price list. It is the grid
	// route alone — the cheap half of the two below — because the question it
	// answers is "what would the router have done if it did not mind the tree?",
	// and a route that minds nothing is a route the grid lays as well as
	// anything. Nothing ships off it: it exists to put a number on the detour.
	//
	// Only laid where a tree is near enough to this run for the answer to be
	// anything but "the same route": a run nowhere near one detoured round
	// nothing, and routing it twice to prove that would be a second solve per
	// station bought for a sentence that reads "none of it".
	const blind =
		riskFactor > 1 && (nearAnyDisk(grid, disks) || (open !== null && nearAnyDisk(open, disks)))
			? riskBlindRoute(input)
			: null;
	// The duel used to be judged on FRESH trench meters alone — and since the
	// grid router is the one that knows how to drop into a trench an earlier
	// run opened, every station after the first rode the shared trenches and
	// shipped as a grid comb, staircases and all. Fresh meters are real money,
	// but so are the elbows, the kink pairs and the trench-pass setups a comb
	// is made of — so the duel is now judged by the same pass-aware
	// {@link installerScore} every other selector in this codebase chooses by,
	// with the opened ground handed in (the sharing discount is IN the score)
	// and the tree-risk surcharge on top of each side. A tie keeps the grid
	// route, which is the standing answer.
	const duelPrice = (net: DripNetwork, riskM: number): number =>
		installerScore(
			net,
			input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
			input.openGround,
			undefined,
			undefined,
			opts.yard
		) + riskExtraM(riskM, riskFactor);
	const openWins = open !== null && duelPrice(open, openRiskM) < duelPrice(grid, gridRiskM) - 1e-6;
	const steinerNet = open && openWins ? open : grid;
	const openLaidM = open ? (open.tautM ?? open.tubingM) : Infinity;
	const gridLaidM = grid.tautM ?? grid.tubingM;
	// The second shape (T-024-02), settled BEFORE anything else is written down:
	// every note below — what the trees cost, which router laid it, what the
	// sampler would have done — is a note about the run that ships, and writing
	// them onto a layout that then loses the duel would leave the shipped run
	// silent about itself.
	// A caller that has turned the open plan off is standing up the pre-T-019-01
	// control, and the trident is planned in exactly that continuous space — so
	// it is off in that arm too. Otherwise a control meant to measure one change
	// would be measuring two.
	const duel =
		opts.trident && opts.yard && opts.openRoute !== false
			? bestOfShapes(input, steinerNet, opts.yard, opts.rowLines !== false)
			: null;
	const net = duel ? duel.net : steinerNet;
	if (open && steinerNet === open)
		steinerNet.notes.push(
			`planned in the open against the grid route: ${openLaidM.toFixed(2)} m laid against ` +
				`${gridLaidM.toFixed(2)} m — the open plan ships`
		);
	else if (open)
		steinerNet.notes.push(
			`planned in the open as well and it laid ${openLaidM.toFixed(2)} m against this ` +
				`${gridLaidM.toFixed(2)} m, so the grid route ships`
		);
	if (duel) net.notes.push(...duel.notes);

	// What the trees cost this run, and what going round them bought — said
	// whichever way the choice went, because "we paid it knowingly" is exactly
	// as much a decision as "we went round".
	if (riskFactor > 1) {
		const shippedRiskM =
			net === open ? openRiskM : net === grid ? gridRiskM : networkRiskM(net, disks);
		const shippedLaidM = net === open ? openLaidM : (net.tautM ?? net.tubingM);
		net.notes.push(
			riskNote({
				what: input.zoneId,
				riskM: shippedRiskM,
				controlRiskM: blind ? networkRiskM(blind, disks) : shippedRiskM,
				laidM: shippedLaidM,
				controlLaidM: blind ? (blind.tautM ?? blind.tubingM) : shippedLaidM,
				disk: worstRiskDisk(blind ?? net, disks)
			})
		);
	}

	const made = opts.tubing ? ` of ${opts.tubing}` : '';
	net.notes.push(
		duel && duel.shape === 'row-lines'
			? `router: row lines, constructed and deterministic — ${net.tubingM.toFixed(2)} m${made} on ` +
					`the grid, ${(net.tautM ?? net.tubingM).toFixed(2)} m as it is really laid: one straight ` +
					`pull down each row of heads the layout laid, and one header joining their ends`
			: net !== open && net !== grid
				? `router: trident, constructed and deterministic — ${net.tubingM.toFixed(2)} m${made} on ` +
					`the grid, ${(net.tautM ?? net.tubingM).toFixed(2)} m as it is really laid: one spine ` +
					`down the grain of this ground with straight branches square off it`
				: net === open
					? `router: free-space Steiner, deterministic — ${net.tubingM.toFixed(2)} m${made} on the ` +
						`grid, ${(net.tautM ?? net.tubingM).toFixed(2)} m as it is really laid, planned in ` +
						`continuous space from fixed terminals and validated on the grid`
					: `router: ${net === greedy ? 'greedy' : 'refined'} Steiner, deterministic — ` +
						`${net.tubingM.toFixed(2)} m${made}, laid from fixed terminals with no sampling and no seed`
	);

	if (input.openGround) {
		let openCells = 0;
		for (const level of input.openGround) if (level !== 0) openCells++;
		net.notes.push(
			`trench sharing on: ${openCells} cells of ground earlier networks already opened ` +
				`(and the ground within one cell of it) cost ${SHARED_COST} to route through against ` +
				`${OPEN_COST} for fresh ground`
		);
	}

	// The sampler here is INFORMATION — the deterministic tree ships either way
	// — and a supply run's notes may not depend on the plan seed (the plan-twice
	// tests hold every byte of a supply network still across seeds). So the
	// comparison always samples at seed 1, whatever the caller was planned with.
	const { wfc, ratio, steinerScore, wfcScore, cheaper } = compareRouters(
		{ ...input, seed: 1 },
		net
	);
	net.notes.push(
		wfc === null || ratio === null
			? 'banded WFC found nothing to price this against, so there is no comparison ratio (information only)'
			: `banded WFC would lay ${wfc.tubingM.toFixed(2)} m against this ${net.tubingM.toFixed(2)} m — ` +
					`ratio ${ratio.toFixed(3)} (information only; the deterministic tree ships)`
	);
	if (steinerScore !== null && wfcScore !== null)
		net.notes.push(
			`priced the way it gets installed, that is ${steinerScore.toFixed(2)} against ` +
				`${wfcScore.toFixed(2)} — the ${cheaper === 'wfc' ? 'sampler' : 'deterministic tree'} is ` +
				`the cheaper install (${scoreTerms(pricesFor(input))})`
		);
	return net;
}

/**
 * How close two layouts have to be in price before the SHAPE gets to choose
 * between them: **1%**.
 *
 * The number is not this ticket's to pick. It is the operator ruling behind
 * T-021-02, quoted as it was written: prefer the layout the ground asks for
 * where the two are "within 1% of equal cost". freespace.ts declined to spend
 * it on meters and says at length why — a band wide enough to buy pipe is a
 * band wide enough to wander. Here nothing is bought with it either: both
 * layouts are already laid and already priced, and this only settles which of
 * two near-equal bills ships.
 */
export const SHAPE_TIE_BAND = 0.01;

/**
 * The free-space Steiner tree against the two CONSTRUCTED shapes — the trident
 * (trident.ts) and the row lines (row-lines.ts) — priced the way the crew
 * installs them, and the cheapest one shipped (T-024-02, widened to three by
 * T-026-02).
 *
 * All three are judged by the PASS-AWARE {@link installerScore} — the yard in
 * hand, so every setup the trencher makes is on the bill (passes.ts). That is
 * the whole reason this duel is worth having: on meters alone the discovered
 * tree usually wins, and on meters plus setups a shape somebody can string a
 * line down usually does.
 *
 * The challengers are taken in a FIXED order, each against the answer standing
 * at the time — the Steiner tree first, then whatever has beaten it — so the
 * three-way is decided by the same one-on-one rule the two-way was, and a run
 * with no rows behind it gets byte for byte the layout it got before row lines
 * existed.
 *
 * **The tie-break, and only as a tie-break.** Inside {@link SHAPE_TIE_BAND} of
 * equal cost the layout whose tees are more EVENLY spaced ships — the lower
 * coefficient of variation (trident.ts `teeSpacingCov`), which is what "every
 * so many meters down one line" measures. Where that cannot separate them the
 * standing answer stands. Nothing here buys a meter: the band only chooses
 * between two bills that are already the same.
 *
 * **The doubles-back guard.** A shape that runs beside itself is a shape nobody
 * digs, however it prices. `PARALLEL_RUN_PENALTY` charges by the PAIR OF CELLS
 * and a constructed layout can lay a long line a cell off its header for a
 * handful of them — so the stretch itself is the check, and the standing run is
 * the bar: a challenger may not double back on itself any further than the tree
 * it is trying to beat already does.
 *
 * Every score goes in the notes whichever way it went, because "we looked and
 * kept what we had" is exactly as much a decision as "we changed shape".
 */
function bestOfShapes(
	input: DripInput,
	steinerNet: DripNetwork,
	yard: Yard,
	rowLines: boolean
): { net: DripNetwork; notes: string[]; shape: ShapeName } {
	const price = (net: DripNetwork): number =>
		installerScore(
			net,
			input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
			input.openGround,
			undefined,
			undefined,
			yard
		);
	const worstM = (net: DripNetwork): number => selfParallelStretches(net, { yard })[0]?.meters ?? 0;
	// The trees (T-023-02). A constructed shape is a straight cut and cannot
	// sweep round a trunk, so left to the bill alone it would win a lawn by
	// driving a line through roots the discovered tree had just gone round —
	// and the surcharge on a meter of trench is nowhere near enough to stop it.
	// So the trees are a GUARD here rather than a price, exactly like the
	// doubles-back one below and read the same way: a challenger may not buy
	// more ground under a tree than the run it is trying to beat already does.
	// At factor 1, which is drip and every control, there are no disks and this
	// reads zero against zero for every shape.
	const disks = input.risk?.disks ?? [];
	const underTreesM = (net: DripNetwork): number => networkRiskM(net, disks);
	// The two shapes disagree about the ground the zone waters, not about how the
	// water gets there — so both constructed candidates borrow this run's
	// approach and the duel is fought over the part that is genuinely in dispute.
	const shapeOpts = {
		yard,
		maxBands: bandCeiling(input),
		gate: input.portals ?? null,
		approach: steinerNet
	};
	const trident = routeTrident(input, shapeOpts);
	const rows = rowLines ? routeRowLines(input, shapeOpts) : null;

	const standing = {
		shape: 'steiner' as ShapeName,
		net: steinerNet,
		score: price(steinerNet),
		cov: teeSpacingCov(steinerNet, yard),
		doublesBackM: worstM(steinerNet),
		underTreesM: underTreesM(steinerNet)
	};
	const challengers = [
		{ shape: 'trident' as ShapeName, net: trident },
		{ shape: 'row-lines' as ShapeName, net: rows }
	]
		.filter((c): c is { shape: ShapeName; net: DripNetwork } => c.net !== null)
		.map((c) => ({
			...c,
			score: price(c.net),
			cov: teeSpacingCov(c.net, yard),
			doublesBackM: worstM(c.net),
			underTreesM: underTreesM(c.net)
		}));

	let best = standing;
	const beaten: string[] = [];
	for (const c of challengers) {
		// One cell of it is the raster, not two trenches: a constructed line is
		// planned in the open and traced onto cells, and a chain that steps round
		// a corner lies a cell beside its neighbour for a cell's length. The bar
		// is therefore the standing run's own doubling or one cell, whichever is
		// the more forgiving — and a real stretch, meters of trench laid beside
		// meters of trench, is nowhere near either.
		const doublesBack = c.doublesBackM > Math.max(standing.doublesBackM, input.grid.cellM) + 1e-9;
		const underTrees = c.underTreesM > standing.underTreesM + 1e-9;
		const tied =
			Math.abs(c.score - best.score) <= SHAPE_TIE_BAND * Math.min(c.score, best.score) + 1e-9;
		const wins =
			!doublesBack &&
			!underTrees &&
			(tied
				? c.cov !== null && (best.cov === null || c.cov < best.cov - 1e-9)
				: c.score < best.score - 1e-9);
		if (underTrees)
			beaten.push(
				`${SHAPE_WORDS[c.shape]} would put ${c.underTreesM.toFixed(1)} m of trench inside a ` +
					`tree's risk disk against this run's ${standing.underTreesM.toFixed(1)} m, and a ` +
					`straight cut cannot sweep round a trunk — so it does not ship whatever it prices`
			);
		else if (doublesBack)
			beaten.push(
				`${SHAPE_WORDS[c.shape]} runs beside itself for ${c.doublesBackM.toFixed(2)} m against ` +
					`this run's ${standing.doublesBackM.toFixed(2)} m, and two trenches a cell apart is ` +
					`one trench nobody wanted — so it does not ship whatever it prices`
			);
		else if (tied)
			beaten.push(
				`${SHAPE_WORDS[c.shape]} is within ${(SHAPE_TIE_BAND * 100).toFixed(0)}% of ` +
					`${SHAPE_WORDS[best.shape]}, so the T-021-02 ruling settles it as a tie-break and ` +
					`nothing more — the evener tee spacing ships: ${SHAPE_WORDS[best.shape]} ` +
					`${covSaid(best.cov)} against ${SHAPE_WORDS[c.shape]} ${covSaid(c.cov)}`
			);
		else
			beaten.push(
				`${SHAPE_WORDS[c.shape]} against ${SHAPE_WORDS[best.shape]} is not a tie — ` +
					`${(SHAPE_TIE_BAND * 100).toFixed(0)}% apart is ` +
					`${(SHAPE_TIE_BAND * Math.min(c.score, best.score)).toFixed(2)} here and these two ` +
					`are ${Math.abs(c.score - best.score).toFixed(2)} apart, so the bill decides and the ` +
					`tee spacing is information only (${SHAPE_WORDS[best.shape]} ${covSaid(best.cov)}, ` +
					`${SHAPE_WORDS[c.shape]} ${covSaid(c.cov)})`
			);
		if (wins) best = c;
	}

	const scoreSaid = (shape: ShapeName, net: DripNetwork | null, score: number | null): string =>
		net === null || score === null
			? `no ${SHAPE_WORDS[shape]} (this ground does not take one)`
			: `${SHAPE_WORDS[shape]} ${score.toFixed(2)}`;
	const found = new Map(challengers.map((c) => [c.shape, c]));
	const said =
		`best of three shapes, priced the way they get installed with every trench setup on the ` +
		`bill: ${scoreSaid('steiner', steinerNet, standing.score)} against ` +
		`${scoreSaid('trident', trident, found.get('trident')?.score ?? null)} against ` +
		`${scoreSaid('row-lines', rows, found.get('row-lines')?.score ?? null)} — the ` +
		`${SHAPE_WORDS[best.shape]} ships by ${Math.abs(best.score - standing.score).toFixed(2)}`;
	return {
		net: best.net,
		shape: best.shape,
		notes: beaten.length > 0 ? [said, ...beaten] : [said]
	};
}

/** Which of the three shapes a run was laid as. */
type ShapeName = 'steiner' | 'trident' | 'row-lines';

/** What each shape is called in a note a person reads. */
const SHAPE_WORDS: Record<ShapeName, string> = {
	steiner: 'free-space Steiner',
	trident: 'trident',
	'row-lines': 'row lines'
};

/** A tee-spacing reading, or why there is not one. */
const covSaid = (cov: number | null): string =>
	cov === null ? 'too few tees to compare' : cov.toFixed(3);
