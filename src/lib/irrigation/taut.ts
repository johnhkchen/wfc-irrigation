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
import { dist, polylineLength } from './geometry';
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

/**
 * What a whole network really lays, in taut Euclidean meters.
 *
 * This is the number the bill of materials and {@link installerScore} price —
 * `tubingM` counts cell-to-cell steps, which is the grid's answer, not the
 * installer's.
 */
export function tautNetworkM(net: DripNetwork, yard?: Yard): number {
	let total = 0;
	for (const run of networkRuns(net)) total += polylineLength(tautRun(run, net.grid, yard));
	return total;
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
