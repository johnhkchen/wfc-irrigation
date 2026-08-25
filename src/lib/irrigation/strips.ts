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
import type { DripCell, DripNetwork } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';
import { OPEN_TRENCH } from './wfc';
import { ADJACENT_COST, OPEN_COST, SHARED_COST } from './steiner';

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
