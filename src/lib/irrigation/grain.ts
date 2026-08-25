/**
 * The grain of a piece of ground (T-021-01).
 *
 * A good landscape plan reads as parallel families of pipe. What makes it read
 * that way is that the ground itself has a GRAIN: one or two principal
 * directions per region, taken from the shape of its boundary. A straight
 * edged plot has one pair of axes for the whole of it; a curved bed's grain
 * turns with the curve, following the boundary tangent near the edge and
 * blending smoothly across the middle.
 *
 * A grain is an AXIS PAIR, not a direction. Along a rectangle's long edge and
 * along its short edge are equally "with the grain" — a lateral runs one way
 * and its risers step the other, and both are clean. So every bearing in here
 * is folded into **[0, 90)**: 0 and 90 are the same grain, and the worst a
 * bearing can be off is 45 degrees, exactly halfway between the two families.
 * {@link offGrainCost} is the one definition of that penalty, exported so
 * routing and its tests can never disagree about what off-grain means.
 *
 * Conventions follow types.ts everywhere: meters, plan-local, y DOWN, angles in
 * degrees clockwise-on-screen from +x.
 *
 * Nothing in here reads a clock or an rng: the same ring and grid give the same
 * field, every run. Pure and framework-free TS.
 *
 * NOT YET READ BY ROUTING. This ticket computes the field and prices being off
 * it; T-021-02 is what makes a leg pay.
 */
import { distToSegment, radToDeg } from './geometry';
import type { GridSpec, Ring, Vec2 } from './types';

/**
 * How far from the boundary a cell still takes the boundary's own tangent
 * rather than a blend, in cells. Two is a trench either side of the line an
 * installer would actually chalk along the edge.
 */
export const GRAIN_EDGE_CELLS = 2;

/** How many 3x3 smoothing passes the field takes. Fixed, so it is reproducible. */
export const GRAIN_SMOOTH_PASSES = 2;

/** Float slack — meters where it is a distance, plain units where it is a sum. */
const EPS = 1e-12;

/** Fold an angle into [0, 90): the grain's two families are one answer. */
export function fold90(deg: number): number {
	const d = ((deg % 90) + 90) % 90;
	// -0 and a hair under 90 both belong at 0.
	return d >= 90 - EPS || d < EPS ? 0 : d;
}

/**
 * The dominant axis of a ring's boundary, degrees in [0, 90).
 *
 * **The doubled-angle trick.** An edge from a to b and the same edge walked
 * from b to a are the same line, so a plain average of edge directions would
 * cancel a ring to nothing — every ring closes, and its edges come in opposing
 * pairs. Doubling the angle folds that away: theta and theta+180 both land on
 * 2*theta, so opposite walks of one line agree.
 *
 * The second fold is what the COVARIANCE does rather than a mean. Doubling
 * sends theta and theta+90 to vectors pointing OPPOSITE ways, which a mean
 * would cancel — and a rectangle's long and short edges are exactly that pair.
 * The 2x2 second moment `sum w * u u^T` reads a vector and its negative as the
 * same axis, so the two families reinforce instead of cancelling, which is the
 * right answer for a quantity that only lives mod 90. The leading eigenvector's
 * angle, halved back, is the grain.
 *
 * Each edge is weighted by its length, so a densely sampled curve does not
 * outvote a long straight wall by sheer vertex count.
 *
 * A degenerate ring — nothing but zero-length edges, or fewer than two points —
 * has no grain to find and answers 0.
 */
export function principalBearingDeg(ring: Ring): number {
	let mxx = 0,
		mxy = 0,
		myy = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const l = Math.hypot(dx, dy);
		if (l < EPS) continue;
		// The unit edge direction at DOUBLE its angle: (cos 2t, sin 2t), written
		// from the components so no atan2 is needed.
		const ux = (dx * dx - dy * dy) / (l * l);
		const uy = (2 * dx * dy) / (l * l);
		mxx += l * ux * ux;
		mxy += l * ux * uy;
		myy += l * uy * uy;
	}
	if (mxx + myy < EPS) return 0;
	// Leading eigenvector of [[mxx, mxy], [mxy, myy]], as an angle in the
	// doubled space; halving it brings the answer back to a real bearing.
	const doubled = radToDeg(Math.atan2(2 * mxy, mxx - myy)) / 2;
	return fold90(doubled / 2);
}

/** One point on the boundary, with the grain the boundary has there. */
interface BoundarySample {
	at: Vec2;
	/** The local tangent, folded to [0, 90). */
	bearingDeg: number;
	/** Meters of boundary this sample stands for. */
	weightM: number;
}

/**
 * The ring walked at a fixed spacing, one sample per step, each carrying the
 * direction of the edge it sits on.
 *
 * Sampling by ARC LENGTH rather than by vertex is what keeps a densified curve
 * and a bare rectangle on the same footing: the fixtures chop every ring to
 * 0.35 m edges, and without this a circle would speak a hundred times for every
 * once a wall spoke.
 */
function boundarySamples(ring: Ring, spacingM: number): BoundarySample[] {
	const samples: BoundarySample[] = [];
	const step = Math.max(spacingM, EPS);
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const l = Math.hypot(dx, dy);
		if (l < EPS) continue;
		const bearingDeg = fold90(radToDeg(Math.atan2(dy, dx)));
		const count = Math.max(1, Math.ceil(l / step));
		const weightM = l / count;
		for (let k = 0; k < count; k++) {
			const t = (k + 0.5) / count;
			samples.push({ at: [a[0] + dx * t, a[1] + dy * t], bearingDeg, weightM });
		}
	}
	return samples;
}

/**
 * The grain over a grid, one bearing in [0, 90) per cell, row-major
 * (`row * cols + col`) — the same order every other field in this planner uses.
 *
 * How a cell gets its answer:
 * - **Near the boundary** ({@link GRAIN_EDGE_CELLS} cells or closer) it simply
 *   takes the tangent of the nearest piece of boundary. Beside an edge, the
 *   grain IS that edge.
 * - **Inside** it is an inverse-square-distance blend of every boundary sample,
 *   so the nearest stretch of edge dominates and the far side of the plot still
 *   has its say. Two arms of an L meet in a smooth seam rather than a cliff.
 * - Then {@link GRAIN_SMOOTH_PASSES} passes of a 3x3 box blur, so the field a
 *   route samples along its length never steps.
 *
 * Angles are blended as VECTORS at four times their angle, never as numbers.
 * A quantity that lives mod 90 wraps at 90, so averaging 1 deg and 89 deg
 * arithmetically gives 45 — the worst possible answer — where the circular mean
 * of (cos 4t, sin 4t) gives 0, which is what a person looking at the two edges
 * would say. Four times, because mod 90 is a full turn for a grain.
 *
 * Cells outside the ring are computed by the same rule rather than left blank:
 * a grid is a rectangle and the ground it covers usually is not, and a route
 * leaving a bed should not fall off the edge of the field.
 */
export function grainField(ring: Ring, grid: GridSpec): Float32Array {
	return grainFieldFor([ring], grid);
}

/**
 * The grain of SEVERAL rings blended into one field — a yard read as the whole
 * of what its boundaries say, rather than one plot at a time.
 *
 * {@link grainField} is this with a single ring. Every ring's samples go into
 * the same pool weighted by their own meters, so a long wall counts for more
 * than a small bed's rim, and near any one boundary that boundary still wins
 * outright.
 */
export function grainFieldFor(rings: readonly Ring[], grid: GridSpec): Float32Array {
	const { cols, rows, cellM, origin } = grid;
	const samples: BoundarySample[] = [];
	for (const ring of rings) samples.push(...boundarySamples(ring, cellM));

	const n = cols * rows;
	const out = new Float32Array(n);
	if (samples.length === 0) return out;

	// The field as (cos 4t, sin 4t), which is what may be averaged and blurred.
	let vx = new Float32Array(n);
	let vy = new Float32Array(n);
	const nearM = GRAIN_EDGE_CELLS * cellM;

	// Every sample's own (cos 4t, sin 4t), turned once here rather than once per
	// cell: the inner loop below runs samples times cells times, and a sample's
	// bearing does not change between two cells.
	const sampleX = new Float64Array(samples.length);
	const sampleY = new Float64Array(samples.length);
	for (let i = 0; i < samples.length; i++) {
		const t = (4 * samples[i].bearingDeg * Math.PI) / 180;
		sampleX[i] = Math.cos(t);
		sampleY[i] = Math.sin(t);
	}

	for (let r = 0; r < rows; r++) {
		const y = origin[1] + (r + 0.5) * cellM;
		for (let c = 0; c < cols; c++) {
			const x = origin[0] + (c + 0.5) * cellM;
			let sx = 0,
				sy = 0;
			let nearest = Infinity;
			let nearestBearing = 0;
			for (let k = 0; k < samples.length; k++) {
				const s = samples[k];
				const dx = x - s.at[0];
				const dy = y - s.at[1];
				const d2 = dx * dx + dy * dy;
				if (d2 < nearest) {
					nearest = d2;
					nearestBearing = s.bearingDeg;
				}
				const w = s.weightM / (d2 + EPS);
				sx += w * sampleX[k];
				sy += w * sampleY[k];
			}
			const bearing =
				Math.sqrt(nearest) <= nearM || sx * sx + sy * sy < EPS
					? nearestBearing
					: fold90(radToDeg(Math.atan2(sy, sx)) / 4);
			const t = (4 * bearing * Math.PI) / 180;
			const i = r * cols + c;
			vx[i] = Math.cos(t);
			vy[i] = Math.sin(t);
		}
	}

	for (let pass = 0; pass < GRAIN_SMOOTH_PASSES; pass++) {
		const bx = new Float32Array(n);
		const by = new Float32Array(n);
		for (let r = 0; r < rows; r++) {
			for (let c = 0; c < cols; c++) {
				let sx = 0,
					sy = 0,
					count = 0;
				for (let dr = -1; dr <= 1; dr++) {
					const rr = r + dr;
					if (rr < 0 || rr >= rows) continue;
					for (let dc = -1; dc <= 1; dc++) {
						const cc = c + dc;
						if (cc < 0 || cc >= cols) continue;
						const j = rr * cols + cc;
						sx += vx[j];
						sy += vy[j];
						count++;
					}
				}
				const i = r * cols + c;
				bx[i] = sx / count;
				by[i] = sy / count;
			}
		}
		vx = bx;
		vy = by;
	}

	for (let i = 0; i < n; i++) {
		out[i] =
			vx[i] * vx[i] + vy[i] * vy[i] < EPS ? 0 : fold90(radToDeg(Math.atan2(vy[i], vx[i])) / 4);
	}
	return out;
}

/** The bearing a field holds at a cell, degrees in [0, 90). */
export function grainAt(field: Float32Array, grid: GridSpec, col: number, row: number): number {
	const c = Math.min(Math.max(col, 0), grid.cols - 1);
	const r = Math.min(Math.max(row, 0), grid.rows - 1);
	return field[r * grid.cols + c];
}

/** The bearing a field holds at a point, degrees in [0, 90). */
export function grainAtPoint(field: Float32Array, grid: GridSpec, p: Vec2): number {
	const col = Math.floor((p[0] - grid.origin[0]) / grid.cellM);
	const row = Math.floor((p[1] - grid.origin[1]) / grid.cellM);
	return grainAt(field, grid, col, row);
}

/**
 * What pointing across the grain costs: `sin^2(2 * delta)`, where delta is the
 * acute angle between the bearing and the local grain.
 *
 * **0** along either of the grain's two directions, **1** at 45 degrees — dead
 * between the two families, the bearing nothing in the plan agrees with. The
 * curve is smooth at both ends, so a router nudging a leg by a degree sees a
 * gradient rather than a step.
 *
 * One definition, exported, so routing and the tests that hold routing to it
 * are reading the same number.
 */
export function offGrainCost(bearingDeg: number, fieldDeg: number): number {
	// mod 180 first: a bearing and its reverse are one line. What is left in
	// (90, 180) is the same acute angle measured the long way round.
	let delta = Math.abs(((bearingDeg - fieldDeg) % 180) + 180) % 180;
	if (delta > 90) delta = 180 - delta;
	const s = Math.sin((2 * delta * Math.PI) / 180);
	return s * s;
}

/**
 * How far a point stands from a ring's boundary, and the tangent there, folded
 * to [0, 90) — the exact answer {@link grainField} approximates on its grid.
 *
 * Handy for a test that wants to ask "what is the grain really, here" without
 * caring where the cell edges fell.
 */
export function boundaryTangentDeg(p: Vec2, ring: Ring): number {
	let best = Infinity;
	let bearing = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const d = distToSegment(p, a, b);
		if (d < best) {
			best = d;
			bearing = fold90(radToDeg(Math.atan2(b[1] - a[1], b[0] - a[0])));
		}
	}
	return bearing;
}
