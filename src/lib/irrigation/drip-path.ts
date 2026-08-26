/**
 * Drawing geometry for laid drip tubing: a solved `DripNetwork` becomes a
 * handful of continuous polylines with the corners already resolved, so the
 * plan can draw poly the way poly behaves.
 *
 * What is drawn is what is LAID, not what the grid stepped out: a run planned
 * in the open is drawn as the continuous route it was planned as (open-tree.ts)
 * and a run the grid laid is pulled taut inside its own corridor (taut.ts)
 * first, so a solver staircase draws as the diagonal it always was and a run
 * following a garden path draws as sweeps that follow the curve.
 *
 * The corner rule is the one bends.ts already applies to the parts list, read
 * here for the picture instead of the invoice: a lateral sweeps a corner it
 * has the radius and the leg length for (`swept`), and one it does not keeps a
 * real elbow (`fitting`), drawn square with a dot where the part goes. Rigid
 * PVC sweeps nothing, so every corner in it is a dot.
 *
 * Nothing here decides hardware. It reads a network and hands back path data;
 * the counted, purchased truth stays with materialize.ts + bends.ts.
 *
 * Units follow types.ts: meters, plan-local, y down. Pure and framework-free.
 */
import { classifyTautCorners } from './bends';
import type { PipeClass } from './components';
import { networkRuns, runPolyline } from './taut';
import type { DripNetwork, Vec2, Yard } from './types';

/**
 * How far back from a swept corner the curve starts, meters. Sub-cell by a
 * wide margin (cells are 0.4 m), so a rounded turn never reaches into the
 * neighboring cell's geometry, and comfortably above 13 mm poly's own
 * minimum bend radius (≈ 0.14 m) so the drawn curve is one the pipe could
 * really take.
 */
export const SWEEP_RADIUS_M = 0.18;

/**
 * The pipe class a solved network's runs are laid in, unless the caller names
 * another. Drip is 13 mm poly; a sprinkler lateral (laterals.ts) is the same
 * solver's network laid in 19 mm poly, and the mainline (manifold.ts) is rigid
 * PVC that elbows every corner rather than sweeping it — which is exactly what
 * this constant decides, so it is a parameter rather than a fact.
 */
const RUN_CLASS: PipeClass = 'lateral-13mm';

/** What happens to the tubing where a run changes direction. */
export type TurnKind =
	/** The pipe sweeps it — drawn as a curve, no part to buy. */
	| 'swept'
	/** A real elbow — drawn square, with a fitting dot. */
	| 'fitting';

/** One continuous stretch of tubing, source-end first. */
export interface DripRun {
	/** Cell centers along the run, ordered source → leaf — the cells it covers. */
	points: Vec2[];
	/**
	 * The run as it is really laid: the same stretch pulled taut inside its own
	 * corridor (taut.ts), source end first. A staircase collapses to the
	 * diagonal it always was; a curve becomes the chord chain that follows it.
	 */
	taut: Vec2[];
	/** SVG path data for `taut`, corners already resolved. */
	d: string;
}

/** Everything the plan needs to draw one zone's tubing. */
export interface DripDrawing {
	/** Continuous runs; every piece of tubing appears in exactly one. */
	runs: DripRun[];
	/** Where a turn really needs an elbow — one dot each. */
	fittings: Vec2[];
}

const round3 = (n: number): number => Number(n.toFixed(3));

const pt = (p: Vec2): string => `${round3(p[0])} ${round3(p[1])}`;

/**
 * Resolve one zone's tubing into drawable runs.
 *
 * `radiusM` is how far back from a corner a sweep starts; it is clamped per
 * corner to half of the shorter leg, so a short run cannot round itself away.
 *
 * `cls` is what the run is made of — it decides which corners the pipe can
 * sweep and which have to buy an elbow. Poly sweeps, PVC does not.
 */
export function dripDrawing(
	net: DripNetwork,
	radiusM: number = SWEEP_RADIUS_M,
	cls: PipeClass = RUN_CLASS,
	yard?: Yard
): DripDrawing {
	const { cellM, origin } = net.grid;
	const center = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];

	// One run per junction-to-junction stretch, turns interior to it — which is
	// exactly the shape the taut pass pulls against, and the same cut
	// materialize.ts makes, so the dots below land on the elbows the parts list
	// really buys. `runPolyline` is the one place that decides whether a run is
	// its planned route or its taut corridor pull, so the picture and the
	// invoice can never read a different pipe. Handing over the `yard` re-asks
	// every sampled point of `isDiggable`, so a keep-out drawn finer than the
	// raster still turns a shortcut back.
	const runs: DripRun[] = [];
	const fittings: Vec2[] = [];
	for (const run of networkRuns(net)) {
		const points = run.cells.map((c) => center(c.col, c.row));
		const taut = runPolyline(net, run, yard);
		const kinds = classifyTautCorners(cls, taut, cellM);
		for (let i = 1; i < taut.length - 1; i++) if (kinds[i] === 'fitting') fittings.push(taut[i]);
		runs.push({ points, taut, d: runPath(taut, kinds, radiusM) });
	}

	// The return header of a looped ladder (types.ts, `ClosureSegment`). It is
	// deliberately outside the cell tree, so `networkRuns` cannot find it — and
	// it is real pipe that has to appear on the drawing, laid exactly as it was
	// planned. Its corners are classified like any other run's, so a swept bend
	// draws swept and a fitting gets its dot.
	for (const leg of net.closureSegments ?? []) {
		const taut = [...leg.points];
		const kinds = classifyTautCorners(cls, taut, cellM);
		for (let i = 1; i < taut.length - 1; i++) if (kinds[i] === 'fitting') fittings.push(taut[i]);
		runs.push({ points: taut, taut, d: runPath(taut, kinds, radiusM) });
	}

	return { runs, fittings };
}

/**
 * How far a swing pipe bows off the straight line between the lateral and its
 * head, as a fraction of that line: **a quarter**.
 *
 * Flexible pipe is left slack on purpose — the whole reason for the assembly is
 * that the head can be squared up and set to grade afterwards, and that a mower
 * bends it instead of cracking the lateral. Drawing it as a taut straight line
 * would say the opposite. A quarter is enough bow to read as flex at yard scale
 * and never enough to reach into anything beside it.
 */
export const SWING_BOW_FRACTION = 0.25;

/**
 * Path data for one swing assembly: a single quadratic bowed off the line from
 * the lateral to the head (components.ts `SwingConnection`).
 *
 * The same one-curve grammar {@link dripDrawing} sweeps a corner with, which is
 * what keeps it reading as pipe rather than as an annotation — and bowed, so it
 * reads as the flexible tail it is rather than as another straight run.
 *
 * `bow` is which way it bends and how far, as a fraction of the gap; the sign
 * is fixed by the geometry, so the same swing draws the same way twice.
 */
export function swingPath(from: Vec2, to: Vec2, bow: number = SWING_BOW_FRACTION): string {
	const dx = to[0] - from[0];
	const dy = to[1] - from[1];
	const len = Math.hypot(dx, dy);
	if (len < 1e-9) return `M ${pt(from)} L ${pt(to)}`;
	// The control point: the middle of the gap, pushed sideways along the left
	// normal. Half the bow, because a quadratic only reaches halfway to its
	// control point.
	const mid: Vec2 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
	const off = len * bow * 2;
	const c: Vec2 = [mid[0] - (dy / len) * off, mid[1] + (dx / len) * off];
	return `M ${pt(from)} Q ${pt(c)} ${pt(to)}`;
}

/** Unit vector from `a` towards `b`; the zero vector if they coincide. */
function towards(a: Vec2, b: Vec2): Vec2 {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const len = Math.hypot(dx, dy);
	return len === 0 ? [0, 0] : [dx / len, dy / len];
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/**
 * Path data for one run: straight between cell centers, a quadratic sweep
 * through the corners the pipe bends around, square through the ones a fitting
 * turns. `kinds` runs alongside `points`. Drawn in `points` order, so the path
 * runs source → leaf.
 */
function runPath(points: Vec2[], kinds: Array<TurnKind | undefined>, radiusM: number): string {
	let d = `M ${pt(points[0])}`;
	for (let i = 1; i < points.length - 1; i++) {
		const corner = points[i];
		if (kinds[i] !== 'swept') {
			d += ` L ${pt(corner)}`;
			continue;
		}
		const back = towards(corner, points[i - 1]);
		const on = towards(corner, points[i + 1]);
		const r = Math.min(radiusM, dist(corner, points[i - 1]) / 2, dist(corner, points[i + 1]) / 2);
		const a: Vec2 = [corner[0] + back[0] * r, corner[1] + back[1] * r];
		const b: Vec2 = [corner[0] + on[0] * r, corner[1] + on[1] * r];
		d += ` L ${pt(a)} Q ${pt(corner)} ${pt(b)}`;
	}
	if (points.length > 1) d += ` L ${pt(points[points.length - 1])}`;
	return d;
}
