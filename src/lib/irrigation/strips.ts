/**
 * Header-and-strips: the bed layout a person would actually lay.
 *
 * Walk any real drip bed and it is the same two pieces every time. A HEADER —
 * the supply manifold — runs along the edge nearest the valve. STRIPS of tape
 * or dripline run off it down the bed's long axis, parallel, evenly spread,
 * one take-off each and nothing cut into them after that. It is not a clever
 * layout. It is the layout, because it is the one a person can walk down,
 * count, flush, and repair without a plan in their hand.
 *
 * Neither of the other two routers will find it reliably. The banded-WFC
 * solver samples layouts and keeps the cheapest, and a comb is a very small
 * island in that space. The greedy Steiner tree optimizes the installer's
 * bill cell by cell and will happily save half a meter with a jog. So this
 * module generates the shape directly, deterministically, and lets it compete
 * on the same {@link installerScore} everything else is judged by — see
 * `routeDripZone` in plan.ts, where in-bed zones now solve best-of-three.
 *
 * How it lays one:
 *
 * 1. The zone's emitter cells are cut into maximal RECTANGLES, row-major and
 *    greedily ({@link bedSegments}). A plain bed is one rectangle; an L-shaped
 *    bed is two, each with its own long axis and so its own strip direction.
 * 2. The feed reaches each rectangle at a CORNER — never through the middle of
 *    a bed, and never at an interior header cell, which would put a cross on
 *    the manifold. The corner it enters at is whichever one the tree already
 *    standing reaches most cheaply, so the header lands on the supply-entry
 *    edge without anyone naming that edge.
 * 3. From that corner the header runs across the rectangle's short axis, and
 *    every strip leaves it once and runs to the far edge. The take-offs
 *    between the two ends are tees; the far end of the header turns the corner
 *    into the last strip, which is an elbow. That is not a shortcut — a linear
 *    header in a TREE cannot give every take-off three legs, because the far
 *    end has nothing beyond it to connect to. One take-off per strip, and the
 *    only fitting mid-strip is none.
 * 4. Rectangles after the first are reached from the pipe already laid, so an
 *    L-shaped bed is joined once, at the corner where the two halves meet.
 *
 * And when the bed CURVES, straight rows are the wrong answer and this module
 * says so and lays the other one (T-019-02). The choice is made on the bed's
 * own geometry before anything is routed: the rows straight mode would really
 * give a bed are the strips of the rectangles that carry more than one, and
 * where those would leave more than {@link CURVED_MODE_UNCOVERED_FRACTION} of
 * its demand dry, the bed is laid in CONTOUR ROWS instead —
 *
 * - a row is a level set of `signedDepth` (geometry.ts, contours.ts): depth
 *   from the boundary IS the offset-curve field, so a row at 0.2 m in is the
 *   bed's own edge walked inward 0.2 m, which is the line a person lays
 *   dripline along in a curved border;
 * - one header runs straight across the bed at the middle of its spine,
 *   square to the grid, cutting every level set in two — each half is a row
 *   fed at the cut, one take-off each, nothing between them;
 * - the curve costs no fittings. Flexible dripline and 13 mm poly sweep corner
 *   after corner the same way for nothing; only a zigzag buys elbows. That
 *   rule lives next to the rest of the bend policy in bends.ts (`turnSign`).
 *
 * And a ladder can be CLOSED (T-020-03). The reference bed manifolds put a
 * header at BOTH ends of the rows, so every row is fed from two sides at once —
 * half the length and half the flow per side, which is the same trade
 * center-feeding makes, bought with a return header's tubing and its fittings
 * instead of with a longer walk to the valve. Sometimes that wins and sometimes
 * it does not, so the looped layout is generated as a candidate of its own and
 * `installerScore` settles it per bed, pressure term included ({@link
 * bestLadder}). A loop is not a tree, so it is modelled as the tree the
 * validator already accepts plus a marked list of the return header's legs
 * (`DripNetwork.closureSegments`, types.ts): real pipe, bought, dug and drawn,
 * that the band walk never sees.
 *
 * The rows are planned in continuous space and the grid is asked afterwards,
 * which is the T-019-01 mechanism: the cells carry the tree, the bands and the
 * diggability `validateNetwork` checks, and the polylines ride along on
 * `DripNetwork.routes` as what actually gets laid.
 *
 * Bands are tree depth, the invariant `validateNetwork` enforces. The refusals
 * are the ones every router in this folder shares — nothing to water, a source
 * on ground no trench may open, a terminal nothing reaches, a run past
 * `maxBands` — plus one of this router's own: a tap standing INSIDE the bed is
 * not a bed with a header along its edge, and this router says so by refusing
 * rather than by inventing plumbing.
 *
 * Pure, framework-free, and rng-free: one input, one network, byte for byte.
 * Meters and y-down like everything else here.
 */
import { withTautMeters } from './taut';
import type { ClosureSegment, DripCell, DripNetwork, DripRoute, Ring, Vec2 } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';
import { OPEN_TRENCH, PARALLEL_RUN_PENALTY, installerScore } from './wfc';
import { pressureSpreadKPa } from './feed-point';
import { ADJACENT_COST, OPEN_COST, SHARED_COST } from './steiner';
import { dist, distToSegment, polylineLength, signedDepth } from './geometry';
import {
	CONTOUR_SAMPLE_M,
	ROW_SAMPLE_M,
	arcBetween,
	crossingsAlong,
	deepestLegalOffset,
	shortestChordThrough
} from './contours';
import { minBendRadiusM } from './bends';
import { traceLegWidening } from './open-tree';
import { TAPE_SPEC } from './components';
import type { PipeClass } from './components';

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const; // N E S W column deltas
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1
const OPP = [2, 3, 0, 1] as const;

/** Stand-in for "nothing has been dug yet" — indexing it always reads 0. */
const EMPTY_OPEN = new Uint8Array(0);

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

// ---------------------------------------------------------------------------
// Cutting a zone's emitters into rectangles
// ---------------------------------------------------------------------------

/**
 * One rectangle of a zone's emitter cells, and which way its strips run.
 *
 * Bounds are inclusive cell indices. `axis` is `'col'` when the rectangle is
 * at least as tall as it is wide — strips run DOWN the columns, one per
 * column, and the header runs along a row. `'row'` is the mirror: strips run
 * across the rows and the header runs down a column. Either way the strips
 * follow the rectangle's long axis and the header sits on a short edge, which
 * is what `layoutTape` (tape.ts) does with the same bed in plan geometry.
 */
export interface StripSegment {
	/** Leftmost column, inclusive. */
	c0: number;
	/** Rightmost column, inclusive. */
	c1: number;
	/** Topmost row, inclusive (y is down). */
	r0: number;
	/** Bottom row, inclusive. */
	r1: number;
	/** Which way the strips run: down columns, or across rows. */
	axis: 'col' | 'row';
	/** How many strips this rectangle holds — one per column, or one per row. */
	strips: number;
}

/**
 * Cut a zone's emitter cells into maximal rectangles, top-left first.
 *
 * Greedy and row-major: take the first cell nothing covers yet, run it as far
 * right as the row allows, then push that whole span down as far as every
 * column of it stays covered. That is one rectangle; repeat. A plain bed comes
 * back as one, an L-shaped bed as two — which is exactly the decomposition
 * that gives each arm of the L its own long axis.
 *
 * Deterministic, and it reads nothing but the emitter list, so the number of
 * strips a bed will get can be asked for without routing anything.
 */
export function bedSegments(input: DripInput): StripSegment[] {
	const { cols, rows } = input.grid;
	const flag = new Uint8Array(cols * rows);
	for (const e of input.emitters) {
		if (e.col < 0 || e.col >= cols || e.row < 0 || e.row >= rows) continue;
		flag[e.row * cols + e.col] = 1;
	}

	const covered = new Uint8Array(cols * rows);
	const segments: StripSegment[] = [];
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (!flag[i] || covered[i]) continue;

			let c1 = c;
			while (c1 + 1 < cols && flag[r * cols + c1 + 1] && !covered[r * cols + c1 + 1]) c1++;

			let r1 = r;
			for (;;) {
				const nr = r1 + 1;
				if (nr >= rows) break;
				let whole = true;
				for (let cc = c; cc <= c1; cc++) {
					const j = nr * cols + cc;
					if (!flag[j] || covered[j]) {
						whole = false;
						break;
					}
				}
				if (!whole) break;
				r1 = nr;
			}

			for (let rr = r; rr <= r1; rr++) for (let cc = c; cc <= c1; cc++) covered[rr * cols + cc] = 1;

			const width = c1 - c + 1;
			const height = r1 - r + 1;
			// Strips follow the LONG axis. A square rectangle has no long axis, so
			// it takes the columns — a fixed answer beats a coin either way.
			const axis: 'col' | 'row' = height >= width ? 'col' : 'row';
			segments.push({ c0: c, c1, r0: r, r1, axis, strips: axis === 'col' ? width : height });
		}
	}
	return segments;
}

// ---------------------------------------------------------------------------
// The tree, and the fan-out that reaches the next rectangle
// ---------------------------------------------------------------------------

/**
 * The grid, the tree standing on it, and one reusable heap.
 *
 * The same shape as steiner.ts's private `RouteState` and priced off the same
 * exported constants, because a feed run that has to cross a yard to reach a
 * bed is the same problem there as here: hug pipe already laid, drop into
 * ground somebody already opened, and prefer the shallow attachment when two
 * routes cost the same. What it does NOT carry is any of the refinement
 * machinery — this router's shape is decided before the first cell is joined,
 * so there is nothing to improve afterwards.
 */
class StripTree {
	readonly n: number;
	/** 1 where a cell carries pipe. */
	readonly inTree: Uint8Array;
	/** Tree depth — hop count from the source — or -1 off the tree. */
	readonly band: Int32Array;
	/** The cell one hop nearer the source; -1 at the source and off the tree. */
	readonly parent: Int32Array;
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
		readonly ground: Uint8Array,
		readonly open: Uint8Array
	) {
		const n = cols * rows;
		this.n = n;
		this.inTree = new Uint8Array(n);
		this.band = new Int32Array(n).fill(-1);
		this.parent = new Int32Array(n).fill(-1);
		this.adj = new Int32Array(n);
		this.from = new Int32Array(n).fill(-1);
		// Lexicographic key packed into one number: path cost first, then how
		// deep the cell would hang off the source. Cost decides; depth only ever
		// breaks its ties, and it breaks them toward the shallow attachment.
		this.SPAN = n + 1;
		this.key = new Float64Array(n);
		this.depth = new Int32Array(n);
		this.settledFlag = new Uint8Array(n);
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
		this.size++;
		const c = i % this.cols,
			r = (i / this.cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (this.inGrid(nc, nr)) this.adj[nr * this.cols + nc]++;
		}
	}

	private less(a: number, b: number): boolean {
		return (
			this.heapD[a] < this.heapD[b] ||
			(this.heapD[a] === this.heapD[b] && this.heapI[a] < this.heapI[b])
		);
	}

	private swap(a: number, b: number): void {
		const td = this.heapD[a],
			ti = this.heapI[a];
		this.heapD[a] = this.heapD[b];
		this.heapI[a] = this.heapI[b];
		this.heapD[b] = td;
		this.heapI[b] = ti;
	}

	private push(d: number, i: number): void {
		let k = this.heapLen++;
		this.heapD[k] = d;
		this.heapI[k] = i;
		while (k > 0) {
			const p = (k - 1) >> 1;
			if (!this.less(k, p)) break;
			this.swap(k, p);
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
				this.swap(k, m);
				k = m;
			}
		}
		return top;
	}

	/**
	 * Multi-source Dijkstra over routable ground with every tree cell a source
	 * at cost 0. Returns the first target to settle — the one the standing tree
	 * reaches most cheaply, then most shallowly, then by lowest index — or -1
	 * when no target is reachable at all.
	 */
	dijkstra(isTarget: (i: number) => boolean): number {
		const { n, cols, ground, open, inTree, band, adj, from, key, depth, SPAN } = this;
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
		while (this.heapLen > 0) {
			const i = this.pop();
			if (this.settledFlag[i]) continue;
			this.settledFlag[i] = 1;
			if (isTarget(i)) return i;
			const cost = Math.floor(key[i] / SPAN);
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!this.inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (!ground[j] || this.settledFlag[j]) continue;
				const step =
					open[j] === OPEN_TRENCH
						? SHARED_COST
						: open[j] !== 0 || adj[j] > 0
							? ADJACENT_COST
							: OPEN_COST;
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
		return -1;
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
// routeHeaderStrips
// ---------------------------------------------------------------------------

/** The four corner cells of a rectangle, in a fixed order. */
function corners(s: StripSegment, cols: number): number[] {
	return [s.r0 * cols + s.c0, s.r0 * cols + s.c1, s.r1 * cols + s.c0, s.r1 * cols + s.c1];
}

/**
 * Lay one rectangle: the header out from `entry` across the short axis, then
 * one strip off every header cell down the long axis. False when the shape is
 * not one this can lay — a corner that is not on the header edge, or a cell
 * something already put pipe in, both of which would make a graph that is not
 * the tree the validator wants.
 */
function laySegment(st: StripTree, s: StripSegment, entry: number, cols: number): boolean {
	const ec = entry % cols,
		er = (entry / cols) | 0;
	if ((ec !== s.c0 && ec !== s.c1) || (er !== s.r0 && er !== s.r1)) return false;

	/** Chain a straight run of cells off `prev`, in the order water reaches them. */
	const run = (from: number, cells: number[]): boolean => {
		let prev = from;
		for (const i of cells) {
			if (st.inTree[i]) return false;
			st.join(i, prev);
			prev = i;
		}
		return true;
	};

	if (s.axis === 'col') {
		// Header along row `er`, strips down every column of it.
		const step = ec === s.c0 ? 1 : -1;
		const header: number[] = [];
		for (let c = ec + step; c >= s.c0 && c <= s.c1; c += step) header.push(er * cols + c);
		if (!run(entry, header)) return false;

		const down = er === s.r0 ? 1 : -1;
		for (let c = s.c0; c <= s.c1; c++) {
			const strip: number[] = [];
			for (let r = er + down; r >= s.r0 && r <= s.r1; r += down) strip.push(r * cols + c);
			if (!run(er * cols + c, strip)) return false;
		}
	} else {
		// Header down column `ec`, strips across every row of it.
		const step = er === s.r0 ? 1 : -1;
		const header: number[] = [];
		for (let r = er + step; r >= s.r0 && r <= s.r1; r += step) header.push(r * cols + ec);
		if (!run(entry, header)) return false;

		const across = ec === s.c0 ? 1 : -1;
		for (let r = s.r0; r <= s.r1; r++) {
			const strip: number[] = [];
			for (let c = ec + across; c >= s.c0 && c <= s.c1; c += across) strip.push(r * cols + c);
			if (!run(r * cols + ec, strip)) return false;
		}
	}
	return true;
}

/**
 * Lay one zone as a header with strips off it — the layout an installer would
 * build, generated rather than searched for.
 *
 * Null on the refusals every router here shares: nothing to water, a source on
 * ground no trench may open, a terminal that cannot be reached, a run longer
 * than `maxBands` cells — and on the one that is this router's own, a tap
 * standing inside the bed it is meant to feed from the edge.
 */
export function routeHeaderStrips(input: DripInput): DripNetwork | null {
	// A bed that curves is laid the way it curves. The choice is made on the
	// bed's own geometry, before anything is routed, and straight mode is
	// untouched by it — see {@link wantsCurvedRows}.
	if (wantsCurvedRows(input)) {
		const curved = bestLadder(input, routeCurvedRows(input), routeCurvedRows(input, true));
		if (curved) return curved;
	}
	return bestLadder(input, routeStraightStrips(input), routeStraightStrips(input, true));
}

/**
 * The pressure a bed's own layouts are compared at, where its input carries
 * one: the class the run is laid in and the pressure the tap holds, which is
 * exactly what `buildDripInput` already worked out for the hard loss rail
 * (`DripInput.lossRail`, T-016-03).
 *
 * Absent on a hand-built input that named no rail, and then the loop is judged
 * on its hardware alone — which is the honest answer when nobody has said what
 * feeds it.
 */
function bedPressure(input: DripInput): { cls: PipeClass; inletKPa: number } | undefined {
	const rail = input.lossRail;
	return rail ? { cls: rail.cls, inletKPa: rail.budgetKPa } : undefined;
}

/**
 * The open ladder and the looped one, priced against each other, and the one
 * that earns it shipped.
 *
 * The loop is not free and is never taken for granted: `installerScore` with
 * its pressure term charges the return header's meters and every fitting it
 * buys ({@link ClosureSegment}) against the unevenness it takes out
 * (`PRESSURE_PENALTY` × the kPa past the even-watering band). A bed with short
 * rows loses nothing worth a second header and keeps the open ladder; a bed
 * with long ones is where a person would really run the return, and the score
 * says so on its own.
 *
 * Ties go to the OPEN ladder: two layouts costing the same are one header and
 * two, and the simpler install is the better plan.
 */
function bestLadder(
	input: DripInput,
	open: DripNetwork | null,
	looped: DripNetwork | null
): DripNetwork | null {
	if (!open) return looped;
	if (!looped || !looped.closureSegments || looped.closureSegments.length === 0) return open;
	const pressure = bedPressure(input);
	const penalty = input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY;
	// Priced with the grain in hand where the input carries one (T-021-02), so
	// the twist term speaks: a contour row and the return header that closes it
	// both bend with the ground and owe nothing for the bend, and a ladder that
	// wanders off the grain to close itself pays for every degree of it.
	// And with the YARD in hand where the input carries one (T-022-01), so the
	// meters are priced by how they are really laid: the ladder's rows lie on
	// grade inside the bed and cost almost nothing, while a return header that
	// leaves the bed to close itself pays the trench it needs.
	const openScore = installerScore(
		open,
		penalty,
		input.openGround,
		pressure,
		input.grain,
		input.yard
	);
	const loopScore = installerScore(
		looped,
		penalty,
		input.openGround,
		pressure,
		input.grain,
		input.yard
	);

	const flows = pressure ? { cls: pressure.cls } : undefined;
	const openSpread = flows ? pressureSpreadKPa(open, flows) : 0;
	const loopSpread = flows ? pressureSpreadKPa(looped, flows) : 0;
	const spread = `spread ${Math.round(openSpread)}→${Math.round(loopSpread)} kPa`;
	const legs = looped.closureSegments;
	const returnM = legs.reduce((sum, leg) => sum + leg.lengthM, 0);
	const joints = legs.flatMap((leg) => [leg.startFitting, leg.endFitting]);
	const elbows = joints.filter((joint) => joint === 'elbow').length;
	const tees = joints.filter((joint) => joint === 'tee').length;
	const hardware =
		`${returnM.toFixed(2)} m of return header in ${legs.length} leg` +
		`${legs.length === 1 ? '' : 's'}, ${elbows} elbow${elbows === 1 ? '' : 's'} and ` +
		`${tees} tee${tees === 1 ? '' : 's'}`;

	if (loopScore < openScore - 1e-9) {
		looped.notes.push(
			`looped header: ${spread} — a header at BOTH ends of the rows, so every row is fed ` +
				`from two sides (half the length, half the flow per side). It costs ${hardware}, and ` +
				`it earns them: ${loopScore.toFixed(2)} against the open ladder's ${openScore.toFixed(2)}.`
		);
		return looped;
	}
	open.notes.push(
		`open ladder kept: closing it would cost ${hardware} and take the ${spread}, which the ` +
			`score does not buy — ${openScore.toFixed(2)} open against ${loopScore.toFixed(2)} looped.`
	);
	return open;
}

/**
 * Lay one zone as a header with straight strips off it — the layout this
 * module has always laid, unchanged.
 */
function routeStraightStrips(input: DripInput, loop = false): DripNetwork | null {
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
	// A tap inside the bed is a different plumbing problem — the header has no
	// edge to sit on that the supply is not already standing in the middle of.
	if (emitterFlag[srcI]) return null;

	const segments = bedSegments(input);
	if (segments.length === 0) return null;

	// Ground the FEED may run through: everything diggable except the inside of
	// a bed, with the four corners of each rectangle punched back open. That is
	// what keeps a supply run from wandering up the middle of a bed on its way
	// somewhere, and what makes every rectangle enter at a corner — the one
	// place on a header where a take-off cannot become a cross.
	const ground = new Uint8Array(passable);
	const cornerSeg = new Map<number, number>();
	segments.forEach((s, k) => {
		for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) ground[r * cols + c] = 0;
		for (const i of corners(s, cols)) {
			ground[i] = 1;
			if (!cornerSeg.has(i)) cornerSeg.set(i, k);
		}
	});

	const st = new StripTree(cols, rows, ground, input.openGround ?? EMPTY_OPEN);
	st.join(srcI, -1);

	const pending = new Set<number>(segments.map((_, k) => k));
	/** Which corner each rectangle was entered at — where its header starts. */
	const entryOf = new Map<number, number>();
	const isEntry = (i: number): boolean => {
		const k = cornerSeg.get(i);
		return k !== undefined && pending.has(k);
	};
	while (pending.size > 0) {
		const target = st.dijkstra(isEntry);
		if (target < 0) return null; // a bed nothing can reach from the tap
		const path = st.pathTo(target);
		if (path.length === 0) return null; // already pipe: not a shape this lays
		const root = st.from[path[0]];
		if (root < 0 || !st.inTree[root]) return null;

		let prev = root;
		for (const i of path) {
			st.join(i, prev);
			prev = i;
		}
		const k = cornerSeg.get(target)!;
		if (!laySegment(st, segments[k], target, cols)) return null;
		entryOf.set(k, target);
		pending.delete(k);
	}

	if (st.size < 2) return null; // one cell carries no pipe and is not a network

	// Masks from parent links, then the fittings recounted off the masks — the
	// same two passes the other routers make, and the same ones the validator
	// makes again afterwards.
	const conn = new Uint8Array(n);
	let deepest = 0;
	for (let i = 0; i < n; i++) {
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
	if (deepest > maxBands) return null; // longer than one drip run may be

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0;
	for (let i = 0; i < n; i++) {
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
			emitter: emitterFlag[i] === 1,
			...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
		});
	}

	const tubingM = (bits / 2) * cellM;
	const closure = loop ? closeStraightLadder(input, segments, entryOf) : null;
	if (loop && !closure) return null; // nothing here a return header could close
	const strips = segments.reduce((sum, s) => sum + s.strips, 0);
	const shape = segments
		.map(
			(s) =>
				`${s.c1 - s.c0 + 1}x${s.r1 - s.r0 + 1} (${s.strips} ${s.axis === 'col' ? 'down' : 'across'})`
		)
		.join(', ');
	return withTautMeters({
		zoneId: input.zoneId,
		grid,
		source: { col: source.col, row: source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		...(closure ? { closureSegments: closure } : {}),
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: [
			`header and strips: ${strips} strips off ${segments.length} header${segments.length === 1 ? '' : 's'}, ` +
				`${cells.length} pipe cells, ${tubingM.toFixed(2)} m of tubing, deepest band ${deepest}/${maxBands}`,
			`rectangles, top-left first: ${shape} — strips run the long axis, the header sits on the ` +
				`short edge the supply reaches first`,
			'one take-off per strip and nothing cut mid-strip: the take-offs between the header ends are ' +
				'tees, and the far end turns the corner into the last strip',
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]
	});
}

/**
 * Close a straight ladder: a return header along the far end of every
 * rectangle's strips, so each strip is fed from both ends instead of one.
 *
 * The reference bed manifolds all do this. A header runs down the near edge
 * and a second one down the far edge, and every row between them is fed from
 * two sides at once — which is the same trade center-feeding makes, half the
 * length and half the flow per side, bought with a run of tubing and its
 * fittings rather than with a longer walk to the valve.
 *
 * The legs are laid cell to cell along the far edge, so the run is exactly the
 * ground between two strip ends and the trench ledger can claim it edge by
 * edge like any other (trenches.ts). The fittings are counted where they are
 * really cut: a TEE at every strip end the return header passes through, and
 * the two CLOSING fittings at its ends, where the run stops and turns into the
 * outermost strip — an elbow each. So a rectangle of `n` strips closes with
 * `n - 1` legs, `n - 2` tees and 2 elbows.
 *
 * Null where there is nothing to close: a rectangle carrying one strip is one
 * tooth, not a ladder, and strips of no length have no far end to run along.
 */
function closeStraightLadder(
	input: DripInput,
	segments: readonly StripSegment[],
	entryOf: ReadonlyMap<number, number>
): ClosureSegment[] | null {
	const { cols } = input.grid;
	const legs: ClosureSegment[] = [];

	/** One step of the return header, and the joints this leg is the one to buy. */
	const leg = (
		aC: number,
		aR: number,
		bC: number,
		bR: number,
		first: boolean,
		last: boolean
	): void => {
		const from = centerOfCell(input, aC, aR);
		const to = centerOfCell(input, bC, bR);
		legs.push({
			from: { col: aC, row: aR },
			to: { col: bC, row: bR },
			points: [from, to],
			lengthM: dist(from, to),
			// The first leg buys the closing elbow it starts at; every leg buys
			// the joint it lands on, which is the other closing elbow at the far
			// end of the run and a tee everywhere in between.
			...(first ? { startFitting: 'elbow' as const } : {}),
			endFitting: last ? ('elbow' as const) : ('tee' as const)
		});
	};

	segments.forEach((seg, k) => {
		const entry = entryOf.get(k);
		if (entry === undefined || seg.strips < 2) return;
		const ec = entry % cols;
		const er = (entry / cols) | 0;
		if (seg.axis === 'col') {
			// Header along row `er`; the strips end on the opposite row.
			const far = er === seg.r0 ? seg.r1 : seg.r0;
			if (far === er) return; // strips of no length: no far end to close
			for (let c = seg.c0; c < seg.c1; c++) leg(c, far, c + 1, far, c === seg.c0, c + 1 === seg.c1);
		} else {
			// Header down column `ec`; the strips end on the opposite column.
			const far = ec === seg.c0 ? seg.c1 : seg.c0;
			if (far === ec) return;
			for (let r = seg.r0; r < seg.r1; r++) leg(far, r, far, r + 1, r === seg.r0, r + 1 === seg.r1);
		}
	});
	return legs.length > 0 ? legs : null;
}

// ---------------------------------------------------------------------------
// Curved mode: rows that follow the bed
// ---------------------------------------------------------------------------

/**
 * How much of a bed straight rows may miss before the bed is laid in contours.
 *
 * Straight mode cuts a zone's cells into maximal rectangles and hangs one
 * strip off every column (or row) of each. On a rectangle that is the whole
 * bed and the strips are the layout. On a bed that CURVES the rectangles come
 * back as slivers — a crescent cuts into fourteen of them, twelve carrying a
 * single strip each — and a rectangle carrying one strip is not a comb, it is
 * one tooth. So the rows straight mode really gives a bed are the strips of
 * the rectangles that carry more than one, and this is how much of the bed's
 * demand those rows are allowed to leave dry (further than one outlet wets)
 * before the curved layout is the honest answer: **15%**.
 *
 * Measured on the bed's own cells with no threshold in the middle of it, which
 * is why the fence bed, both raised beds and the L-shaped bed all read 0.000
 * and the crescent reads 0.796. Nothing near the line, in either direction.
 */
export const CURVED_MODE_UNCOVERED_FRACTION = 0.15;

/**
 * The directions a header may cross a bed in: **square to the grid**.
 *
 * The rows are continuous curves and the header is the one run that has to
 * cross them all, but the raster underneath is 4-connected: a header laid at
 * 38 degrees rasterizes to a staircase, and a staircase plugs the bed exactly
 * where every row needs to leave it — the corner cells a staircase takes are
 * the cells the rows would have started on. Laid along a grid line the header
 * is one line of cells, and every take-off has clear ground on both sides of
 * it. It costs the difference between the shortest crossing and the shortest
 * SQUARE crossing, which on a bed of any width is a fraction of a meter.
 */
export const HEADER_DIRECTIONS_DEG: readonly number[] = [0, 90] as const;

/** What a curved row is made of — the same ½″ lateral every drip run here is. */
export const CURVED_ROW_CLASS: PipeClass = 'lateral-13mm';

/** One row of a curved bed: a level set of depth from the bed's edge. */
export interface CurvedRow {
	/** Position in the order water reaches the rows, 0 first. */
	index: number;
	/** The offset from the bed's edge this row sits at, meters. */
	depthM: number;
	/** The offset asked for, before any bend-radius trim. */
	wantedM: number;
	/** Set when {@link depthM} is shallower than {@link wantedM} to keep the bend legal. */
	trimmed: boolean;
	/** The row itself, take-off end first. Every point sits at {@link depthM}. */
	points: Vec2[];
	/** Run length of the row, meters — the arc its outlets are spaced along. */
	lengthM: number;
	/** Outlets on this row, at `TAPE_SPEC.emitterSpacingM` along the ARC. */
	emitterCount: number;
	/** Where this row leaves the header. */
	takeOff: Vec2;
	/** How far along the header that take-off sits, meters. */
	alongHeaderM: number;
}

/** A curved bed laid out: one header across it, contour rows off it. */
export interface CurvedPlan {
	/** The bed's boundary the rows are offsets of. */
	ring: Ring;
	/** The header: into the bed at `from`, straight across, out at `to`. */
	header: { from: Vec2; to: Vec2; lengthM: number };
	/** The rows, in the order the header reaches them. */
	rows: CurvedRow[];
	notes: string[];
}

/** The center of a cell in plan meters. */
const centerOfCell = (input: DripInput, col: number, row: number): Vec2 => [
	input.grid.origin[0] + (col + 0.5) * input.grid.cellM,
	input.grid.origin[1] + (row + 0.5) * input.grid.cellM
];

/** The cell a plan-meters point falls in. */
const cellOfPoint = (input: DripInput, p: Vec2): { col: number; row: number } => ({
	col: Math.floor((p[0] - input.grid.origin[0]) / input.grid.cellM),
	row: Math.floor((p[1] - input.grid.origin[1]) / input.grid.cellM)
});

/** Distance from a point to a polyline, meters. */
function distToPolyline(p: Vec2, line: readonly Vec2[]): number {
	let best = Infinity;
	for (let i = 1; i < line.length; i++)
		best = Math.min(best, distToSegment(p, line[i - 1], line[i]));
	return best;
}

/** How far along a polyline a point projects, meters. */
function alongPolyline(p: Vec2, line: readonly Vec2[]): number {
	let walked = 0,
		best = Infinity,
		at = 0;
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1],
			b = line[i];
		const abx = b[0] - a[0],
			aby = b[1] - a[1];
		const l2 = abx * abx + aby * aby;
		const t =
			l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2));
		const d = dist(p, [a[0] + abx * t, a[1] + aby * t]);
		const leg = Math.sqrt(l2);
		if (d < best) {
			best = d;
			at = walked + leg * t;
		}
		walked += leg;
	}
	return at;
}

/** A polyline cut short at the point that projects nearest to `end`. */
function clipPolylineAt(line: readonly Vec2[], end: Vec2): Vec2[] {
	const want = alongPolyline(end, line);
	const out: Vec2[] = [line[0]];
	let walked = 0;
	for (let i = 1; i < line.length; i++) {
		const leg = dist(line[i - 1], line[i]);
		if (walked + leg >= want - 1e-9) {
			const t = leg < 1e-12 ? 0 : (want - walked) / leg;
			if (t > 1e-9)
				out.push([
					line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
					line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t
				]);
			break;
		}
		out.push(line[i]);
		walked += leg;
	}
	return out.length >= 2 ? out : [...line];
}

/** The rest of a polyline PAST the point that projects nearest to `start`. */
function polylineFrom(line: readonly Vec2[], start: Vec2): Vec2[] {
	const want = alongPolyline(start, line);
	const out: Vec2[] = [];
	let walked = 0;
	for (let i = 1; i < line.length; i++) {
		const leg = dist(line[i - 1], line[i]);
		if (walked + leg > want + 1e-9) {
			if (out.length === 0) {
				const t = leg < 1e-12 ? 0 : (want - walked) / leg;
				out.push([
					line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
					line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t
				]);
			}
			out.push(line[i]);
		}
		walked += leg;
	}
	return out;
}

/**
 * How much of a bed's demand straight rows would leave dry, as a fraction.
 *
 * The rows are the strips of the rectangles that carry more than one — see
 * {@link CURVED_MODE_UNCOVERED_FRACTION} for why a one-strip rectangle is not
 * a row — and a demand cell counts as dry when no such row passes within one
 * outlet's wetted radius of it. Zero for any bed straight mode really suits.
 */
export function straightModeMiss(input: DripInput): number {
	if (!input.bed || input.emitters.length === 0) return 0;
	const rows: Array<[Vec2, Vec2]> = [];
	for (const s of bedSegments(input)) {
		if (s.strips < 2) continue;
		if (s.axis === 'col')
			for (let c = s.c0; c <= s.c1; c++)
				rows.push([centerOfCell(input, c, s.r0), centerOfCell(input, c, s.r1)]);
		else
			for (let r = s.r0; r <= s.r1; r++)
				rows.push([centerOfCell(input, s.c0, r), centerOfCell(input, s.c1, r)]);
	}
	let dry = 0;
	for (const e of input.emitters) {
		const p = centerOfCell(input, e.col, e.row);
		let d = Infinity;
		for (const [a, b] of rows) d = Math.min(d, distToSegment(p, a, b));
		if (d > input.bed.wettedRadiusM) dry++;
	}
	return dry / input.emitters.length;
}

/**
 * Is this a bed whose curvature makes straight rows a poor fit?
 *
 * One bed with a boundary to read, and straight rows that would leave more
 * than {@link CURVED_MODE_UNCOVERED_FRACTION} of its demand dry. A zone whose
 * rings did not ride along on the input (`DripInput.bed`) is never curved:
 * without a boundary there is no depth field and no offset curve to lay.
 */
export function wantsCurvedRows(input: DripInput): boolean {
	if (!input.bed || input.bed.rings.length !== 1) return false;
	return straightModeMiss(input) > CURVED_MODE_UNCOVERED_FRACTION;
}

/**
 * Lay a curved bed out: one header straight across it, contour rows off it.
 *
 * The rows are level sets of `signedDepth` — depth from the boundary IS the
 * offset-curve field — at even offsets across the bed's thickness, extracted
 * with marching squares (contours.ts) and walked at {@link ROW_SAMPLE_M}. Each
 * level set of a bed like a crescent is one closed loop that runs out along
 * the outer edge and back along the inner one; the header cuts it in two, and
 * each half is a row fed at the cut. Two loops therefore give four rows, and
 * four take-offs, and nothing at all between them.
 *
 * The header runs into the bed at whichever end of that crossing is nearest
 * the supply — `preferEntry` where the caller has already worked out which end
 * the trench actually reaches more cheaply, the tap itself otherwise.
 *
 * Null where the shape is not one this lays: no interior deep enough to hold a
 * row, no way straight across the bed, or a level set the header does not cut
 * cleanly in two.
 */
export function curvedPlan(input: DripInput, preferEntry?: Vec2): CurvedPlan | null {
	if (!input.bed || input.bed.rings.length !== 1) return null;
	const ring = input.bed.rings[0];
	const { cellM } = input.grid;
	if (input.emitters.length === 0) return null;

	// The bed's thickness, read off its own cells: the deepest any of them sits
	// from the boundary is half the width of the band the rows have to fill.
	const src = centerOfCell(input, input.source.col, input.source.row);
	let maxDepthM = 0;
	for (const e of input.emitters)
		maxDepthM = Math.max(maxDepthM, signedDepth(centerOfCell(input, e.col, e.row), ring));
	if (!(maxDepthM > 0)) return null;

	// Where the header crosses: the middle of the bed's own spine — the deepest
	// ground it has, taken at the point nearest the middle of it.
	//
	// A header at one end would be the shorter trench, and it would leave every
	// row running the whole length of the bed off one take-off. A header across
	// the MIDDLE cuts each row in half, and the longest run in the zone with it
	// — which is the number that decides whether a bed fits in one drip run at
	// all (`maxBands`). Half the run for a couple of meters of header is the
	// trade every installer makes.
	const spine: Vec2[] = [];
	for (const e of input.emitters) {
		const p = centerOfCell(input, e.col, e.row);
		if (signedDepth(p, ring) >= maxDepthM - cellM / 2) spine.push(p);
	}
	if (spine.length === 0) return null;
	const middle: Vec2 = [
		spine.reduce((sum, p) => sum + p[0], 0) / spine.length,
		spine.reduce((sum, p) => sum + p[1], 0) / spine.length
	];
	let through: Vec2 | null = null;
	let nearest = Infinity;
	for (const p of spine) {
		const d = dist(p, middle);
		if (d < nearest - 1e-9) {
			nearest = d;
			through = p;
		}
	}
	if (!through) return null;
	const chord = shortestChordThrough(ring, through, undefined, HEADER_DIRECTIONS_DEG);
	if (!chord || chord.lengthM <= 0) return null;
	const toward = preferEntry ?? src;
	const from = dist(chord.from, toward) <= dist(chord.to, toward) ? chord.from : chord.to;
	const to = from === chord.from ? chord.to : chord.from;

	const nominal = input.bed.rowSpacingM;
	const loops = Math.max(1, Math.round(maxDepthM / nominal));
	const spacing = maxDepthM / loops;
	const minRadiusM = minBendRadiusM(CURVED_ROW_CLASS);
	const notes: string[] = [];
	const rows: CurvedRow[] = [];
	for (let k = 0; k < loops; k++) {
		const wantedM = (k + 0.5) * spacing;
		const legal = deepestLegalOffset(ring, wantedM, minRadiusM, ROW_SAMPLE_M, CONTOUR_SAMPLE_M);
		if (legal.contours.length === 0) return null;
		if (legal.trimmed)
			notes.push(
				`row offset ${wantedM.toFixed(2)} m bends tighter than ${CURVED_ROW_CLASS} may be ` +
					`bent (${minRadiusM.toFixed(2)} m), so it is trimmed back to the deepest legal ` +
					`offset, ${legal.depthM.toFixed(2)} m`
			);
		for (const loop of legal.contours) {
			const cuts = crossingsAlong(loop.points, from, to);
			if (cuts.length !== 2) return null; // not a loop the header cuts in two
			// The header cuts each level set in two, and each half is a row fed at
			// the cut: out along the bed's outer edge one way, back along its
			// inner edge the other. Two loops therefore give four rows, four
			// take-offs, and nothing at all between them.
			for (let side = 0; side < 2; side++) {
				const head = cuts[side];
				const tail = cuts[1 - side];
				const points = arcBetween(loop.points, head.t, tail.t);
				// The take-off is one point, not two a rounding apart: the row and
				// the header meet exactly where the header cut the loop.
				points[0] = head.at;
				const lengthM = polylineLength(points);
				rows.push({
					index: 0,
					depthM: legal.depthM,
					wantedM,
					trimmed: legal.trimmed,
					points,
					lengthM,
					emitterCount: Math.floor(lengthM / TAPE_SPEC.emitterSpacingM + 1e-9) + 1,
					takeOff: head.at,
					alongHeaderM: head.alongRun * chord.lengthM
				});
			}
		}
	}
	if (rows.length === 0) return null;

	// In the order the water reaches them, so the header reads as one run.
	rows.sort((a, b) => a.alongHeaderM - b.alongHeaderM || a.depthM - b.depthM);
	rows.forEach((row, i) => {
		row.index = i;
	});
	return { ring, header: { from, to, lengthM: chord.lengthM }, rows, notes };
}

/**
 * The 4-connected chain of cells from `a` to `b` that only ever steps on
 * ground nothing has claimed yet, shortest first.
 *
 * Breadth-first over the cells `allow` names — the bed's own, and nothing
 * outside it — that the tree has not taken, so a row walking
 * from one of its cells to the next never cuts through a row already laid —
 * which is what keeps every take-off on the header and nothing in the body of
 * a row. Null when no such chain exists. Ties settle by direction order (N, E,
 * S, W) and then by index, so one input gives one chain.
 */
function freeChain(
	cols: number,
	rows: number,
	allow: Uint8Array,
	inTree: Uint8Array,
	a: number,
	b: number
): number[] | null {
	if (a === b) return [a];
	const from = new Int32Array(cols * rows).fill(-1);
	const seen = new Uint8Array(cols * rows);
	seen[a] = 1;
	const queue = [a];
	for (let head = 0; head < queue.length; head++) {
		const i = queue[head];
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
			const j = nr * cols + nc;
			if (seen[j] || !allow[j]) continue;
			if (inTree[j] && j !== b) continue;
			seen[j] = 1;
			from[j] = i;
			if (j === b) {
				const path: number[] = [];
				for (let k = b; k >= 0; k = from[k]) {
					path.push(k);
					if (k === a) break;
				}
				path.reverse();
				return path;
			}
			queue.push(j);
		}
	}
	return null;
}

/**
 * Lay a curved bed: one header straight across it, contour rows off it.
 *
 * The layout is decided in continuous space — {@link curvedPlan} — and the
 * grid is asked afterwards, exactly the mechanism T-019-01 put in place for
 * supply runs: each leg is traced back onto the raster as the chain of
 * passable cells that hugs it, the cells carry the tree, the bands and the
 * diggability that `validateNetwork` checks, and the polylines ride along on
 * `DripNetwork.routes` as what actually gets laid.
 *
 * The rows are curves, and a curve costs no fittings in tape or 13 mm poly —
 * see the kink-chain rule in bends.ts, which counts corner after corner the
 * same way as one swept bend and only charges for a zigzag. That is the whole
 * economy of the curved layout: the same coverage, the same outlets, and the
 * fittings down to one tee per row.
 *
 * Null on every refusal straight mode makes, plus the ones this shape has of
 * its own: a bed with no boundary to read, a level set the header does not cut
 * cleanly in two, and a row the raster cannot carry.
 */
export function routeCurvedRows(input: DripInput, loop = false): DripNetwork | null {
	const { grid, passable, source, maxBands } = input;
	const { cols, rows: gridRows, cellM } = grid;
	const n = cols * gridRows;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < gridRows;

	if (input.emitters.length === 0) return null;
	if (!inGrid(source.col, source.row)) return null;
	const srcI = source.row * cols + source.col;
	if (!passable[srcI]) return null;

	const emitterFlag = new Uint8Array(n);
	const emitterLph = new Float64Array(n);
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row)) return null;
		const i = e.row * cols + e.col;
		if (!passable[i]) return null;
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}
	if (emitterFlag[srcI]) return null; // a tap standing inside the bed

	const first = curvedPlan(input);
	if (!first) return null;

	// -- The supply run: everything diggable except the inside of the bed, with
	//    the TWO ends of the header's crossing punched back open. The feed
	//    reaches the bed at one end of the header and nowhere else — and which
	//    end that is is the trench's call rather than the ruler's, so both are
	//    offered and the one the standing tree reaches most cheaply wins.
	const ends: number[] = [];
	for (const p of [first.header.from, first.header.to]) {
		const cell = cellOfPoint(input, p);
		if (!inGrid(cell.col, cell.row)) return null;
		const i = cell.row * cols + cell.col;
		if (!passable[i]) return null;
		ends.push(i);
	}
	const ground = new Uint8Array(passable);
	for (let i = 0; i < n; i++) if (emitterFlag[i]) ground[i] = 0;
	for (const i of ends) ground[i] = 1;
	const st = new StripTree(cols, gridRows, ground, input.openGround ?? EMPTY_OPEN);
	st.join(srcI, -1);
	let entryI = ends[0];
	if (!ends.includes(srcI)) {
		const target = st.dijkstra((i) => i === ends[0] || i === ends[1]);
		if (target < 0) return null; // a bed nothing can reach from the tap
		const path = st.pathTo(target);
		if (path.length === 0) return null;
		let prev = st.from[path[0]];
		if (prev < 0 || !st.inTree[prev]) return null;
		for (const i of path) {
			st.join(i, prev);
			prev = i;
		}
		entryI = target;
	}
	const plan =
		entryI === ends[0]
			? first
			: curvedPlan(input, centerOfCell(input, entryI % cols, (entryI / cols) | 0));
	if (!plan) return null;

	// -- The header across the bed, traced onto the raster the T-019-01 way.
	const headerLine: Vec2[] = [plan.header.from, plan.header.to];
	const headerChain = traceLegWidening(headerLine, grid, passable, null);
	if (!headerChain || headerChain[0] !== entryI) return null;
	for (let k = 1; k < headerChain.length; k++) {
		const i = headerChain[k];
		if (st.inTree[i]) return null; // the header would cross pipe already laid
		st.join(i, headerChain[k - 1]);
	}

	// -- Where each row leaves the header: the header cell its take-off sits in.
	const takeOffAt: number[] = [];
	for (const row of plan.rows) {
		let best = -1,
			bestD = Infinity;
		for (const i of headerChain) {
			const d = dist(centerOfCell(input, i % cols, (i / cols) | 0), row.takeOff);
			if (d < bestD - 1e-9) {
				bestD = d;
				best = i;
			}
		}
		if (best < 0) return null;
		if (takeOffAt.includes(best)) return null; // two rows on one cell is a cross
		takeOffAt.push(best);
	}
	// The header has to carry on past its last take-off, or that row hangs off
	// the end of it as an elbow rather than a tee. The outermost row sits less
	// than a cell in from the bed's edge, so on a coarse grid its take-off and
	// the header's own end land in the same cell — one more cell of header, laid
	// the way the header was already going, is what keeps every take-off a tee.
	if (takeOffAt.includes(headerChain[headerChain.length - 1])) {
		const end = headerChain[headerChain.length - 1];
		const ec = end % cols,
			er = (end / cols) | 0;
		const dirX = plan.header.to[0] - plan.header.from[0];
		const dirY = plan.header.to[1] - plan.header.from[1];
		let best = -1,
			bestScore = -Infinity;
		for (let d = 0; d < 4; d++) {
			const nc = ec + DC[d],
				nr = er + DR[d];
			if (!inGrid(nc, nr)) continue;
			const j = nr * cols + nc;
			if (!passable[j] || st.inTree[j]) continue;
			// Straight on first, then a cell of the bed over a cell outside it.
			const score = DC[d] * dirX + DR[d] * dirY + (emitterFlag[j] ? 1e-3 : 0);
			if (score > bestScore + 1e-12) {
				bestScore = score;
				best = j;
			}
		}
		if (best < 0) return null; // nowhere for the header to finish
		st.join(best, end);
		headerChain.push(best);
	}

	// -- Lay each row: from its take-off, step to step, always onto the cell of
	//    the bed that hugs the curve closest without walking back along it. A
	//    curve on a raster is a staircase, and a staircase needs its corner
	//    cells, so a row takes them as it goes rather than being handed a set of
	//    cells it then cannot join — which is what leaves the next row a lane of
	//    its own to run down.
	const routes: DripRoute[] = [];
	const cellOf = (i: number): { col: number; row: number } => ({
		col: i % cols,
		row: (i / cols) | 0
	});
	// Which row each cell of the bed belongs to: the one whose OFFSET is nearest
	// its own depth, and of two rows at the same offset the one whose curve runs
	// nearer. Depth first, because that is what decides which row waters a cell;
	// the deepest rows therefore own the bed's spine as well as their own lane,
	// and pick it up as they go rather than leaving it for a spur.
	const ownerOf = new Int32Array(n).fill(-1);
	for (const e of input.emitters) {
		const i = e.row * cols + e.col;
		const p = centerOfCell(input, e.col, e.row);
		const d = signedDepth(p, plan.ring);
		let best = -1,
			bestGap = Infinity,
			bestOff = Infinity;
		plan.rows.forEach((row, k) => {
			const gap = Math.abs(d - row.depthM);
			const off = distToPolyline(p, row.points);
			if (gap < bestGap - 1e-9 || (Math.abs(gap - bestGap) <= 1e-9 && off < bestOff - 1e-9)) {
				best = k;
				bestGap = gap;
				bestOff = off;
			}
		});
		ownerOf[i] = best;
	}

	const endAt = takeOffAt.slice();
	const paths = takeOffAt.map((i) => [i]);
	const along = plan.rows.map((row, k) =>
		alongPolyline(centerOfCell(input, endAt[k] % cols, (endAt[k] / cols) | 0), row.points)
	);
	// Round robin, one cell at a time, so the rows grow together and share the
	// bed between them. Laid one after another the first row would walk the
	// whole bed and the last would find no ground left; a step each in turn
	// gives every row its own lane, which is what a comb looks like on a raster.
	for (let moved = true; moved;) {
		moved = false;
		plan.rows.forEach((row, k) => {
			const at = endAt[k];
			const c = at % cols,
				r = (at / cols) | 0;
			let best = -1,
				bestRank = Infinity,
				bestAlong = -Infinity;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (!emitterFlag[j] || st.inTree[j]) continue;
				const p = centerOfCell(input, nc, nr);
				const u = alongPolyline(p, row.points);
				const off = distToPolyline(p, row.points);
				// Hug the curve, and of two cells the same distance off it take the
				// one further along — the row walks from its take-off to its far end
				// and only doubles back over ground the curve has already passed
				// once there is nothing ahead of it left bare.
				const rank = (ownerOf[j] === k ? 0 : 1e9) + (u > along[k] - 1e-9 ? 0 : 1e6) + off;
				if (rank < bestRank - 1e-12 || (Math.abs(rank - bestRank) <= 1e-12 && u > bestAlong)) {
					best = j;
					bestRank = rank;
					bestAlong = u;
				}
			}
			if (best < 0) return;
			st.join(best, at);
			endAt[k] = best;
			paths[k].push(best);
			along[k] = Math.max(along[k], bestAlong);
			moved = true;
		});
	}

	plan.rows.forEach((row, k) => {
		const at = endAt[k];
		const points = clipPolylineAt(row.points, centerOfCell(input, at % cols, (at / cols) | 0));
		if (at !== takeOffAt[k]) routes.push({ from: cellOf(takeOffAt[k]), to: cellOf(at), points });
	});

	// -- The bed's leftovers, folded back INTO the rows.
	//
	// Four contour lanes do not tile a raster four cells wide: a curve on a grid
	// is a staircase, a staircase needs its corner cells, and the corners come
	// out of the lane next door. What is left over is a cell here and there off
	// the rows — and hanging each one off the nearest pipe would put a spur in
	// the body of a row, which is the one thing this layout is for not doing.
	//
	// So a leftover is spliced INTO the row instead: where a row steps from one
	// cell to the next and the bare cells make a way round, the row takes the
	// way round. The run gets a little longer and keeps exactly one take-off.
	const spliceRound = (from: number, to: number): number[] | null => {
		const prev = new Int32Array(n).fill(-1);
		const seen = new Uint8Array(n);
		seen[from] = 1;
		seen[to] = 1;
		const queue = [from];
		for (let head = 0; head < queue.length; head++) {
			const i = queue[head];
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (seen[j] || !emitterFlag[j] || st.inTree[j]) continue;
				seen[j] = 1;
				prev[j] = i;
				// The detour has to come back out beside `to`, or it is a dead end
				// rather than a way round.
				const backC = j % cols,
					backR = (j / cols) | 0;
				if (Math.abs(backC - (to % cols)) + Math.abs(backR - ((to / cols) | 0)) === 1) {
					const detour: number[] = [];
					for (let k = j; k >= 0 && k !== from; k = prev[k]) detour.push(k);
					detour.reverse();
					return detour;
				}
				queue.push(j);
			}
		}
		return null;
	};
	for (let spliced = true; spliced;) {
		spliced = false;
		for (const path of paths) {
			for (let s = 0; s + 1 < path.length; s++) {
				const detour = spliceRound(path[s], path[s + 1]);
				if (!detour) continue;
				let prev = path[s];
				for (const i of detour) {
					st.join(i, prev);
					prev = i;
				}
				st.parent[path[s + 1]] = prev;
				path.splice(s + 1, 0, ...detour);
				s += detour.length;
				spliced = true;
			}
		}
	}

	// And a pocket the detour cannot get back out of is not a way round; it is
	// simply more row. A row that ends beside bare ground carries on into it.
	for (let grew = true; grew;) {
		grew = false;
		paths.forEach((path, k) => {
			const at = endAt[k];
			const c = at % cols,
				r = (at / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				if (!emitterFlag[j] || st.inTree[j]) continue;
				st.join(j, at);
				path.push(j);
				endAt[k] = j;
				grew = true;
				break;
			}
		});
	}

	// -- Anything the rows could not carry is joined from the nearest pipe. It
	//    is a branch off a row, so it is counted and named rather than hidden.
	let infill = 0;
	for (const e of input.emitters) {
		const i = e.row * cols + e.col;
		if (st.inTree[i]) continue;
		// Backwards: from the stranded cell out to the first pipe it can reach
		// without cutting a row, then in again, so the branch is as short as the
		// grid allows and lands on the nearest run.
		let joined = false;
		const from = new Int32Array(n).fill(-1);
		const seen = new Uint8Array(n);
		seen[i] = 1;
		const queue = [i];
		for (let head = 0; head < queue.length && !joined; head++) {
			const j = queue[head];
			const jc = j % cols,
				jr = (j / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = jc + DC[d],
					nr = jr + DR[d];
				if (!inGrid(nc, nr)) continue;
				const k = nr * cols + nc;
				if (seen[k] || !emitterFlag[k]) continue;
				seen[k] = 1;
				from[k] = j;
				if (st.inTree[k]) {
					for (let at = k; from[at] >= 0; at = from[at]) st.join(from[at], at);
					joined = true;
					infill++;
					break;
				}
				queue.push(k);
			}
		}
		if (!joined) return null; // a cell of the bed nothing can reach
	}

	// -- Closing the loop, where the caller asked for the looped variant.
	//
	//    A curved bed's rows are the two halves of a closed level set, cut in
	//    two by the header — so what closes them is not a second header running
	//    somewhere new, it is the REST OF THE CONTOUR: each row carried on from
	//    where the raster ran out, along its own offset curve, back to the
	//    header's other crossing. Following the boundary offset is the whole
	//    point; laid that way the level set is a ring again, fed at both cuts,
	//    and the row's worst path is half of what it was.
	//
	//    The curve itself costs nothing to bend (bends.ts: corner after corner
	//    the same way is a swept bend), so a leg buys exactly one fitting — the
	//    closing tee where it lands back on the header.
	const closure: ClosureSegment[] = [];
	if (loop) {
		plan.rows.forEach((row, k) => {
			const at = endAt[k];
			const tail = polylineFrom(row.points, centerOfCell(input, at % cols, (at / cols) | 0));
			const lengthM = polylineLength(tail);
			if (tail.length < 2 || !(lengthM > 1e-6)) return;
			const land = cellOfPoint(input, tail[tail.length - 1]);
			if (!inGrid(land.col, land.row)) return;
			closure.push({
				from: cellOf(at),
				to: land,
				points: tail,
				lengthM,
				endFitting: 'tee'
			});
		});
		if (closure.length === 0) return null; // every row already reaches its cut
	}

	// -- The header's own runs, cut at each take-off so a leg is one run.
	{
		const stops = [headerChain[0], ...takeOffAt, headerChain[headerChain.length - 1]];
		const pointsAt = [plan.header.from, ...plan.rows.map((r) => r.takeOff), plan.header.to];
		for (let k = 1; k < stops.length; k++) {
			if (stops[k] === stops[k - 1]) continue;
			routes.push({
				from: cellOf(stops[k - 1]),
				to: cellOf(stops[k]),
				points: [pointsAt[k - 1], pointsAt[k]]
			});
		}
	}

	// -- Bands, re-read off the parent links: splicing a detour into a row moves
	//    everything downstream of it a few cells deeper, and the band IS the
	//    tree depth the validator checks.
	{
		const kids = new Map<number, number[]>();
		for (let i = 0; i < n; i++) {
			if (!st.inTree[i]) continue;
			const p = st.parent[i];
			if (p < 0) continue;
			const had = kids.get(p);
			if (had) had.push(i);
			else kids.set(p, [i]);
		}
		st.band.fill(-1);
		st.band[srcI] = 0;
		const walk = [srcI];
		for (let head = 0; head < walk.length; head++) {
			for (const kid of kids.get(walk[head]) ?? []) {
				st.band[kid] = st.band[walk[head]] + 1;
				walk.push(kid);
			}
		}
		if (walk.length !== st.size) return null; // a parent link that is not a tree
	}

	// -- Masks from parent links, then the fittings recounted off the masks.
	const conn = new Uint8Array(n);
	let deepest = 0;
	for (let i = 0; i < n; i++) {
		if (!st.inTree[i]) continue;
		if (st.band[i] > deepest) deepest = st.band[i];
		const p = st.parent[i];
		if (p < 0) continue;
		const pc = p % cols,
			pr = (p / cols) | 0;
		let joined = false;
		for (let d = 0; d < 4; d++) {
			if ((pr + DR[d]) * cols + (pc + DC[d]) !== i) continue;
			conn[p] |= DIR_BITS[d];
			conn[i] |= DIR_BITS[OPP[d]];
			joined = true;
			break;
		}
		if (!joined) return null;
	}
	if (deepest > maxBands) return null;

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0;
	for (let i = 0; i < n; i++) {
		if (!st.inTree[i]) continue;
		const mask = conn[i];
		if (mask === 0) return null;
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
			emitter: emitterFlag[i] === 1,
			...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
		});
	}
	if (cells.length < 2) return null;

	const rowM = plan.rows.reduce((sum, r) => sum + r.lengthM, 0);
	const outlets = plan.rows.reduce((sum, r) => sum + r.emitterCount, 0);
	return withTautMeters({
		zoneId: input.zoneId,
		grid,
		source: { col: source.col, row: source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM: (bits / 2) * cellM,
		routes,
		...(closure.length > 0 ? { closureSegments: closure } : {}),
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: [
			`curved bed: ${plan.rows.length} contour rows`,
			`the bed's boundary curves, so the rows do: each is a level set of depth from the edge ` +
				`(${plan.rows.map((r) => r.depthM.toFixed(2)).join(', ')} m in), walked at ` +
				`${ROW_SAMPLE_M.toFixed(2)} m, ${rowM.toFixed(2)} m of dripline carrying ${outlets} ` +
				`outlets spaced along the arc`,
			`one header ${plan.header.lengthM.toFixed(2)} m straight across the bed from the supply ` +
				`end, crossing every row once: ${plan.rows.length} take-offs, one per row, and nothing ` +
				`cut in mid-row`,
			`flexible dripline takes a curve with no fitting at all (bends.ts: corner after corner ` +
				`the same way is a swept bend, only a zigzag costs elbows), so the curve is free`,
			...(infill > 0
				? [
						`${infill} cell${infill === 1 ? '' : 's'} of the bed sat off every row and was ` +
							`joined from the nearest pipe`
					]
				: []),
			...(closure.length > 0
				? [
						`looped: ${closure.length} row${closure.length === 1 ? '' : 's'} carried on along ` +
							`their own offset curve back to the header's other crossing, ` +
							`${closure.reduce((sum, leg) => sum + leg.lengthM, 0).toFixed(2)} m of return ` +
							`header closing every level set into the ring it already was`
					]
				: []),
			...plan.notes,
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]
	});
}
