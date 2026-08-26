/**
 * Pulling a routed run taut.
 *
 * Routes are solved on a 4-connected grid, so a run that wants to go diagonally
 * comes out of the solver as a staircase and a run that follows a curve comes
 * out as a flight of 90° jogs. That is the grid's business and it stays exactly
 * as it is — cells, bands and `validateNetwork` are untouched. What is NOT the
 * grid's business is how long the pipe is, what fittings it needs and how it
 * draws: a diagonal billed as a staircase reads 41% long, and no renderer can
 * spline a corner the cells never said was one.
 *
 * So the fix lands here, at materialization: take the run's polyline, pull it
 * taut inside the corridor the run already occupies, and let the parts list,
 * the score and the picture all read THAT.
 *
 * The corridor is the run's OWN cells — the ground the solver already proved
 * is passable and already committed to this run. A taut leg is accepted when
 * every point along it, sampled at no more than half a cell, lands in one of
 * those cells (and, when a yard is handed over, in ground `isDiggable` still
 * agrees may be dug). Nothing wanders into a neighbor's corridor and nothing
 * crosses a keep-out.
 *
 * The polyline pulled is the run's CORNERS — the vertices materialization
 * already collapses its straight stretches down to. That is what makes the
 * pass honest about the two shapes it is here for and quiet everywhere else:
 * a staircase is a chain of corners and collapses to the diagonal it always
 * was, while a single corner between two straight legs has nothing to pull
 * against and stays exactly where it was laid.
 *
 * Deterministic: same run, same corridor, same answer, every time. Pure and
 * framework-free — no DOM, no `Math.random`. Units follow types.ts: meters,
 * y down.
 */
import { dist, distToSegment, polylineLength } from './geometry';
import { isDiggable } from './keep-out';
import type { DripCell, DripNetwork, GridSpec, Vec2, Yard } from './types';
import { E, N, S, W } from './types';

/**
 * How finely a candidate leg is sampled against the corridor, as a fraction of
 * a cell: **half a cell**, which is the coarsest sampling that cannot step
 * clean over a cell it should have seen.
 */
export const TAUT_SAMPLE_FRACTION = 0.5;

/** Float slack, meters — corners are touched exactly, so this has to forgive. */
const EPS_M = 1e-9;

/** The ground one run is allowed to lie on. */
export interface TautCorridor {
	/** The raster the cells are counted on. */
	grid: Pick<GridSpec, 'origin' | 'cellM'>;
	/** `col,row` of every cell the run occupies. */
	cells: ReadonlySet<string>;
	/**
	 * When present, every sample is re-asked of `isDiggable` as well, so a
	 * keep-out drawn finer than the raster still stops a leg crossing it.
	 */
	yard?: Yard;
}

/** How a cell is named in a corridor's set. */
export const tautCellKey = (col: number, row: number): string => `${col},${row}`;

/** The corridor a list of cells makes on a grid. */
export function corridorOf(
	grid: Pick<GridSpec, 'origin' | 'cellM'>,
	cells: Iterable<{ col: number; row: number }>,
	yard?: Yard
): TautCorridor {
	const set = new Set<string>();
	for (const c of cells) set.add(tautCellKey(c.col, c.row));
	return { grid, cells: set, yard };
}

/**
 * Is this point on the corridor?
 *
 * A taut leg touches cell CORNERS exactly — that is what a pulled diagonal
 * does — so membership is asked with a hair of tolerance in each direction and
 * answered yes if any cell the point sits on or touches belongs to the run.
 */
function onCorridor(corridor: TautCorridor, p: Vec2): boolean {
	const { origin, cellM } = corridor.grid;
	const tol = cellM * 1e-6;
	const c0 = Math.floor((p[0] - origin[0] - tol) / cellM);
	const c1 = Math.floor((p[0] - origin[0] + tol) / cellM);
	const r0 = Math.floor((p[1] - origin[1] - tol) / cellM);
	const r1 = Math.floor((p[1] - origin[1] + tol) / cellM);
	let on = false;
	for (let c = c0; c <= c1 && !on; c++)
		for (let r = r0; r <= r1 && !on; r++) if (corridor.cells.has(tautCellKey(c, r))) on = true;
	if (!on) return false;
	return corridor.yard ? isDiggable(p, corridor.yard) : true;
}

/**
 * May the pipe run straight from `a` to `b`? Sampled every
 * {@link TAUT_SAMPLE_FRACTION} of a cell, both ends included.
 */
export function corridorAllows(corridor: TautCorridor, a: Vec2, b: Vec2): boolean {
	const step = corridor.grid.cellM * TAUT_SAMPLE_FRACTION;
	const steps = Math.max(1, Math.ceil(dist(a, b) / step));
	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		if (!onCorridor(corridor, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
	}
	return true;
}

/**
 * Pull one run's corner polyline taut.
 *
 * Walks forward from the source end and, at each vertex, reaches for the
 * FARTHEST vertex it can still see across the corridor — the classic string
 * pull. Endpoints are kept, the surviving vertices keep their order, and the
 * result is never longer than what went in (every accepted leg replaces a
 * sub-polyline by its own chord).
 */
export function pullTaut(points: readonly Vec2[], corridor: TautCorridor): Vec2[] {
	return pullTautIndices(points, corridor).map((i) => points[i]);
}

/** {@link pullTaut}, answered as indices into `points` — which corners survived. */
export function pullTautIndices(points: readonly Vec2[], corridor: TautCorridor): number[] {
	if (points.length < 3) return points.map((_, i) => i);
	const kept: number[] = [0];
	let i = 0;
	while (i < points.length - 1) {
		let j = points.length - 1;
		for (; j > i + 1; j--) if (corridorAllows(corridor, points[i], points[j])) break;
		kept.push(j);
		i = j;
	}
	return kept;
}

/** Two connections facing each other — the pipe runs straight through. */
const isStraightMask = (mask: number): boolean => mask === (N | S) || mask === (E | W);

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

// Direction indices, N E S W — same order and deltas as wfc.ts (y is down).
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;

/** One junction-to-junction stretch of a solved network, source end first. */
export interface NetworkRun {
	/** Every cell the run lies on, source end first. */
	cells: DripCell[];
	/**
	 * The run's corners: its two ends plus every cell where it changes
	 * direction. This is the polyline {@link pullTaut} works on.
	 */
	corners: Vec2[];
}

/**
 * Cut a solved network into its junction-to-junction runs.
 *
 * A run starts wherever pipe leaves the source or a tee/cross and follows the
 * band downstream until it reaches the next tee/cross or a dead end, so turns
 * stay INSIDE a run — which is exactly what gives the taut pass something to
 * pull against. Every piece of tubing lands in exactly one run.
 */
export function networkRuns(net: DripNetwork): NetworkRun[] {
	const { cellM, origin } = net.grid;
	const center = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];
	const byCell = new Map<string, DripCell>();
	for (const c of net.cells) byCell.set(tautCellKey(c.col, c.row), c);
	const root = byCell.get(tautCellKey(net.source.col, net.source.row));
	if (!root) return [];
	const neighbor = (cell: DripCell, d: number): DripCell | undefined =>
		cell.connections & DIR_BITS[d]
			? byCell.get(tautCellKey(cell.col + DC[d], cell.row + DR[d]))
			: undefined;

	const runs: NetworkRun[] = [];
	const anchors: DripCell[] = [root];
	for (let i = 0; i < anchors.length; i++) {
		const anchor = anchors[i];
		for (let d = 0; d < 4; d++) {
			const first = neighbor(anchor, d);
			if (!first || first.band !== anchor.band + 1) continue;
			const cells: DripCell[] = [anchor];
			const corners: Vec2[] = [center(anchor.col, anchor.row)];
			let cur = first;
			for (;;) {
				cells.push(cur);
				const deg = popc4(cur.connections);
				if (deg >= 3) {
					corners.push(center(cur.col, cur.row));
					anchors.push(cur);
					break;
				}
				let next: DripCell | undefined;
				for (let nd = 0; nd < 4 && !next; nd++) {
					const n = neighbor(cur, nd);
					if (n && n.band === cur.band + 1) next = n;
				}
				if (!next) {
					corners.push(center(cur.col, cur.row));
					break; // a dead end: the run simply stops here
				}
				if (deg === 2 && !isStraightMask(cur.connections)) corners.push(center(cur.col, cur.row));
				cur = next;
			}
			runs.push({ cells, corners });
		}
	}
	return runs;
}

/** One run, pulled taut on its own cells. */
export function tautRun(run: NetworkRun, grid: GridSpec, yard?: Yard): Vec2[] {
	return pullTaut(run.corners, corridorOf(grid, run.cells, yard));
}

/** How a route is found by the two cells its ends fall in. */
const routeKey = (from: { col: number; row: number }, to: { col: number; row: number }): string =>
	`${from.col},${from.row}>${to.col},${to.row}`;

/**
 * The continuous run this network was PLANNED as, where it was planned in the
 * open (open-tree.ts) — matched to a solved run by the cells its two ends fall
 * in, either way round. Null on a network the grid router laid, which is every
 * network that carries no `routes` at all.
 */
export function plannedRun(net: DripNetwork, run: NetworkRun): Vec2[] | null {
	if (!net.routes || net.routes.length === 0) return null;
	const first = run.cells[0];
	const last = run.cells[run.cells.length - 1];
	for (const route of net.routes) {
		if (routeKey(route.from, route.to) === routeKey(first, last)) return route.points;
		if (routeKey(route.to, route.from) === routeKey(first, last))
			return [...route.points].reverse();
	}
	// A run can span SEVERAL planned legs: `networkRuns` only breaks at
	// junction cells, while the open plan also breaks a leg at every terminal
	// the pipe passes straight through — a head mid-run is a leg end to the
	// planner and nothing at all to the cell chain. So walk the planned legs
	// end to end along the run: from the run's first cell, take the leg that
	// steps to a LATER cell of this same run, and keep stepping until the far
	// end. Any gap and the answer is honestly null — the corridor takes over.
	const orderOf = new Map<string, number>();
	for (let i = 0; i < run.cells.length; i++)
		orderOf.set(`${run.cells[i].col},${run.cells[i].row}`, i);
	const points: Vec2[] = [];
	const used = new Set<number>();
	let at: { col: number; row: number } = first;
	let atOrder = 0;
	while (atOrder < run.cells.length - 1) {
		let stepped = false;
		for (let r = 0; r < net.routes.length; r++) {
			if (used.has(r)) continue;
			const route = net.routes[r];
			const fromHere = route.from.col === at.col && route.from.row === at.row;
			const toHere = route.to.col === at.col && route.to.row === at.row;
			if (!fromHere && !toHere) continue;
			const far = fromHere ? route.to : route.from;
			const farOrder = orderOf.get(`${far.col},${far.row}`);
			if (farOrder === undefined || farOrder <= atOrder) continue;
			const legPts = fromHere ? route.points : [...route.points].reverse();
			for (const p of legPts) {
				if (points.length > 0 && dist(points[points.length - 1], p) < 1e-9) continue;
				// A hairpin — out to a point and straight back — is a leg end meeting
				// the next leg's start (a head the pipe serves in passing): the pipe
				// carries on, the stub is the swing pipe's business, not the run's.
				if (points.length > 1 && dist(points[points.length - 2], p) < 1e-9) {
					points.pop();
					continue;
				}
				points.push([p[0], p[1]]);
			}
			used.add(r);
			at = far;
			atOrder = farOrder;
			stepped = true;
			break;
		}
		if (!stepped) return null;
	}
	return points.length >= 2 ? points : null;
}

/**
 * The polyline one run really lays: the continuous route it was planned as
 * where there is one, and otherwise the run pulled taut inside its own
 * corridor. This is the ONE place that choice is made — the meters, the
 * side-by-side measure, the parts list and the picture all come through here,
 * so none of them can read a different pipe from the others.
 */
export function runPolyline(net: DripNetwork, run: NetworkRun, yard?: Yard): Vec2[] {
	return plannedRun(net, run) ?? tautRun(run, net.grid, yard);
}

/** Every run of a network as the polyline it really lays, in `networkRuns` order. */
export function networkPolylines(net: DripNetwork, yard?: Yard): Vec2[][] {
	return networkRuns(net).map((run) => runPolyline(net, run, yard));
}

/**
 * Which cell of a network serves a point standing off its pipe — the cell a
 * relaxed terminal is tapped in (T-023-01).
 *
 * The polyline a run really lays is continuous; the chain of cells carrying it
 * is not. A leg run diagonally passes through corners the 4-connected chain
 * steps around, so the cell a take-off point falls in is not always a cell of
 * the run. The cell that IS is the nearest one the network has, and it is never
 * more than a cell away.
 *
 * One rule, in one place, because three readers need the same answer: the
 * router deciding which cell to flag, the validator checking it did, and the
 * parts list measuring the swing pipe from it. Ties go to the earlier cell, so
 * the answer is the same answer twice.
 */
export function servingCell(net: DripNetwork, at: Vec2): DripCell | null {
	const { cellM, origin } = net.grid;
	const reach = 1.5 * cellM;
	let best: DripCell | null = null;
	let bestD = Infinity;
	for (const cell of net.cells) {
		const cx = origin[0] + (cell.col + 0.5) * cellM;
		const cy = origin[1] + (cell.row + 0.5) * cellM;
		if (Math.abs(cx - at[0]) > reach || Math.abs(cy - at[1]) > reach) continue;
		const d = Math.hypot(cx - at[0], cy - at[1]);
		if (d < bestD - 1e-12) {
			bestD = d;
			best = cell;
		}
	}
	return best;
}

/** The point of a laid run nearest `p`, and how far off it is — the swing pipe. */
export function nearestOnLines(
	lines: readonly Vec2[][],
	p: Vec2
): { at: Vec2; distM: number } | null {
	let best: { at: Vec2; distM: number } | null = null;
	for (const line of lines) {
		for (let i = 1; i < line.length; i++) {
			const a = line[i - 1];
			const b = line[i];
			const abx = b[0] - a[0];
			const aby = b[1] - a[1];
			const l2 = abx * abx + aby * aby;
			const t =
				l2 < 1e-18 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2));
			const at: Vec2 = [a[0] + abx * t, a[1] + aby * t];
			const distM = dist(at, p);
			if (!best || distM < best.distM - 1e-12) best = { at, distM };
		}
	}
	return best;
}

/**
 * What a whole network really lays, in taut Euclidean meters.
 *
 * This is the number the bill of materials and {@link installerScore} price —
 * `tubingM` counts cell-to-cell steps, which is the grid's answer, not the
 * installer's.
 */
export function tautNetworkM(net: DripNetwork, yard?: Yard): number {
	let total = 0;
	for (const line of networkPolylines(net, yard)) total += polylineLength(line);
	return total;
}

// ---------------------------------------------------------------------------
// Runs measured against each other: one network's own parallel pipe
// ---------------------------------------------------------------------------

/**
 * How finely a pair of runs is compared, as a fraction of a cell — a quarter,
 * so a three-meter stretch is resolved to about a tenth of a meter.
 */
export const PARALLEL_SAMPLE_FRACTION = 0.25;

/**
 * How close to a shared junction a sample is ignored, in cells: **one**.
 *
 * Two runs leaving the same tee are touching at the tee — that is what a tee
 * is — and the pipe takes a cell or so to get clear of it. What the measure is
 * looking for is the pair that is STILL side by side well past the fitting, so
 * the fitting's own neighbourhood is not counted against them.
 */
export const TEE_CLEARANCE_CELLS = 1;

/** Two runs of one network found lying side by side. */
export interface ParallelStretch {
	/** Indices into {@link networkRuns}' answer, lower first. */
	a: number;
	b: number;
	/** The longest unbroken stretch of run `a` that lies close to run `b`, meters. */
	meters: number;
	/** Where that stretch begins and ends on run `a`. */
	from: Vec2;
	to: Vec2;
}

/** Distance from `p` to the nearest point of any of `lines`. */
function distToPolyline(p: Vec2, lines: readonly (readonly Vec2[])[]): number {
	let best = Infinity;
	for (const line of lines) {
		if (line.length === 1) {
			const d = dist(p, line[0]);
			if (d < best) best = d;
			continue;
		}
		for (let i = 1; i < line.length; i++) {
			const d = distToSegment(p, line[i - 1], line[i]);
			if (d < best) best = d;
		}
	}
	return best;
}

/**
 * A run cut down to the stretches the caller is asking about: every unbroken
 * piece of it whose points `keep` accepts.
 *
 * Both sides of a pair go through this, and that is the point. `keep` says
 * which pipe the question is about — "the supply, not the bed's own lattice" —
 * and a filter applied to one run of a pair and not the other answers a
 * different question: it finds the supply lying beside the very lattice it was
 * told to ignore. Whole line back when there is no filter, so a caller that
 * asks about the whole network measures exactly what it always did.
 */
function keptPieces(line: readonly Vec2[], keep?: (p: Vec2) => boolean): Vec2[][] {
	if (!keep) return [line.map((p) => [p[0], p[1]] as Vec2)];
	const pieces: Vec2[][] = [];
	let run: Vec2[] = [];
	for (const p of line) {
		if (keep(p)) run.push([p[0], p[1]]);
		else {
			if (run.length > 0) pieces.push(run);
			run = [];
		}
	}
	if (run.length > 0) pieces.push(run);
	return pieces;
}

/**
 * Where one network runs beside ITSELF: pairs of taut runs lying within
 * `withinM` of each other, longest stretch first.
 *
 * A network is allowed to fork — that is what a tee is for — and it is allowed
 * to run two pipes into the same corner of the yard when they are going to
 * different places. What it is not allowed to do is lay two runs a cell apart
 * down the same corridor for meters on end: that is one trench dug twice, and
 * it is what a second way into a lawn looks like from the ground (portals.ts).
 *
 * Runs are measured taut, because taut is how they are laid. Samples within
 * {@link TEE_CLEARANCE_CELLS} of a junction the two runs SHARE are skipped —
 * the two sides of one tee are touching by construction — and `keep` skips
 * whatever else the caller is not asking about, which is how a bed's own
 * emitter lattice is left out of a question about its supply.
 *
 * `keep` filters BOTH sides of every pair ({@link keptPieces}). Filtering only
 * the run being walked would leave the lattice standing as something to be
 * found beside, and "the supply never doubles back" would quietly become "the
 * supply never runs near the bed line" — a different and much stricter claim
 * about pipe that is not even in a trench.
 */
export function selfParallelStretches(
	net: DripNetwork,
	opts: { yard?: Yard; withinM?: number; keep?: (p: Vec2) => boolean } = {}
): ParallelStretch[] {
	const { cellM } = net.grid;
	const withinM = opts.withinM ?? cellM;
	const clearM = cellM * TEE_CLEARANCE_CELLS;
	const step = cellM * PARALLEL_SAMPLE_FRACTION;
	const taut = networkPolylines(net, opts.yard);
	const ends = taut.map((line) => [line[0], line[line.length - 1]] as const);
	const walks = taut.map((line) => sampleAlong(line, step));
	const kept = taut.map((line) => keptPieces(line, opts.keep));

	const found: ParallelStretch[] = [];
	for (let a = 0; a < taut.length; a++) {
		for (let b = a + 1; b < taut.length; b++) {
			// Junctions the two runs SHARE: the tee one hangs off that the other
			// hangs off too, or the cell one ends on and the other leaves from.
			const shared: Vec2[] = [];
			for (const p of ends[a]) for (const q of ends[b]) if (dist(p, q) <= EPS_M) shared.push(p);

			let best: ParallelStretch | null = null;
			let openAt = -1; // arc length where the stretch standing open began
			let openFrom: Vec2 = taut[a][0];
			for (const { at, p } of walks[a]) {
				const beside =
					distToPolyline(p, kept[b]) <= withinM &&
					!shared.some((j) => dist(p, j) <= clearM) &&
					(!opts.keep || opts.keep(p));
				if (!beside) {
					openAt = -1;
					continue;
				}
				if (openAt < 0) {
					openAt = at;
					openFrom = p;
					continue;
				}
				const meters = at - openAt;
				if (!best || meters > best.meters) best = { a, b, meters, from: openFrom, to: p };
			}
			if (best) found.push(best);
		}
	}
	return found.sort((x, y) => y.meters - x.meters || x.a - y.a || x.b - y.b);
}

/** A polyline walked at `step`, each sample with the arc length it stands at. */
function sampleAlong(line: readonly Vec2[], step: number): Array<{ at: number; p: Vec2 }> {
	const out: Array<{ at: number; p: Vec2 }> = [];
	if (line.length === 0) return out;
	out.push({ at: 0, p: line[0] });
	let walked = 0;
	for (let i = 1; i < line.length; i++) {
		const from = line[i - 1];
		const to = line[i];
		const legM = dist(from, to);
		const steps = Math.max(1, Math.ceil(legM / step));
		for (let k = 1; k <= steps; k++) {
			const t = k / steps;
			out.push({
				at: walked + legM * t,
				p: [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]
			});
		}
		walked += legM;
	}
	return out;
}

/** How the saving reads in a network's notes. */
export function tautNote(tautM: number, rectilinearM: number): string {
	return `laid ${tautM.toFixed(1)} m taut vs ${rectilinearM.toFixed(1)} m rectilinear`;
}

/**
 * Measure a solved network taut, record it on the network, and say what it
 * saved. Returns the same object, so an emitter can hand it straight on.
 */
export function withTautMeters<T extends DripNetwork>(net: T, yard?: Yard): T {
	const tautM = tautNetworkM(net, yard);
	net.tautM = tautM;
	if (tautM < net.tubingM - EPS_M) net.notes = [...net.notes, tautNote(tautM, net.tubingM)];
	return net;
}
