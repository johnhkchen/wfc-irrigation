/**
 * Level sets of `signedDepth` — the curve a row of dripline follows when the
 * bed it is in curves.
 *
 * Depth from the boundary IS the offset-curve field: the set of points exactly
 * `d` meters inside a bed's edge is the bed's boundary walked inward by `d`,
 * which is the line a person lays dripline along in a curved border. So a row
 * at offset `d` is not a fitted arc or a spline — it is the `d` level set of
 * `signedDepth` (geometry.ts), and this module reads it off a sampled field
 * with marching squares.
 *
 * The field is sampled on a lattice over the ring's bounding box, padded so
 * the boundary of the lattice is always outside the shape and every contour
 * therefore closes on itself. Each lattice cell contributes 0, 1 or 2 segments
 * by the classic 16-case table; the two ambiguous cases are settled by the
 * value at the cell's center, which makes the answer depend on the field and
 * not on the order cells happened to be visited in. Segments are keyed by the
 * LATTICE EDGE they cross rather than by their coordinates, so joining them
 * into loops is exact integer bookkeeping with no float tolerance anywhere.
 *
 * Pure, framework-free, rng-free: one ring and one depth, one set of loops,
 * byte for byte. Meters and y-down like everything else here.
 */
import { bbox, dist, pointInRing, signedDepth } from './geometry';
import type { Ring, Vec2 } from './types';

/**
 * How finely the depth field is sampled, meters.
 *
 * Half of the coarsest cell the planner grids a bed at (`EMITTER_SPACING_M`
 * tops out at 0.5 m for clay), and well inside the 0.4 m the row geometry is
 * specified to. Finer costs a `distToRing` per sample and buys nothing a
 * 13 mm lateral can tell apart.
 */
export const CONTOUR_SAMPLE_M = 0.2;

/**
 * How far apart the points of a finished row sit, meters — the 0.4 m the row
 * geometry is specified to.
 *
 * Marching squares hands back a point per lattice edge, which jitters by a
 * fraction of a sample; a row walked at a fixed step is the smooth curve
 * underneath that, and it is what the curvature check and the emitter spacing
 * are both measured along.
 */
export const ROW_SAMPLE_M = 0.4;

/** One level set of the depth field: a closed loop, first vertex not repeated. */
export interface DepthContour {
	/** The offset from the bed's edge this loop sits at, meters. */
	depthM: number;
	/** The loop itself, in order, first vertex NOT repeated at the end. */
	points: Vec2[];
	/** Loop length, meters — the arc length emitters are spaced along. */
	lengthM: number;
}

/** The four lattice edges of a marching-squares cell, in case-table order. */
const EDGE_OF_CASE = [
	// [from, to] as edge slots: 0 = top, 1 = right, 2 = bottom, 3 = left
	[],
	[[3, 0]],
	[[0, 1]],
	[[3, 1]],
	[[1, 2]],
	[], // 5: ambiguous, settled by the cell center
	[[0, 2]],
	[[3, 2]],
	[[2, 3]],
	[[2, 0]],
	[], // 10: ambiguous
	[[2, 1]],
	[[1, 3]],
	[[1, 0]],
	[[0, 3]],
	[]
] as const;

/**
 * Every closed level set of `signedDepth(·, ring)` at `depthM`, deepest-first
 * lattice order.
 *
 * A depth deeper than the shape holds comes back as no loops at all, which is
 * the honest answer: there is no line that far in from the edge.
 */
export function depthContours(
	ring: Ring,
	depthM: number,
	sampleM: number = CONTOUR_SAMPLE_M
): DepthContour[] {
	if (ring.length < 3 || !(sampleM > 0)) return [];
	const box = bbox(ring);
	const pad = sampleM * 2;
	const x0 = box.min[0] - pad;
	const y0 = box.min[1] - pad;
	const nx = Math.max(2, Math.ceil((box.w + 2 * pad) / sampleM) + 1);
	const ny = Math.max(2, Math.ceil((box.h + 2 * pad) / sampleM) + 1);
	const at = (i: number, j: number): Vec2 => [x0 + i * sampleM, y0 + j * sampleM];

	const field = new Float64Array(nx * ny);
	for (let j = 0; j < ny; j++)
		for (let i = 0; i < nx; i++) field[j * nx + i] = signedDepth(at(i, j), ring);

	// A crossing point lives on a lattice edge, and an edge has an exact id:
	// horizontal edges are even, vertical edges odd, both keyed by their lower
	// (i, j) corner. Two cells that share an edge therefore agree on the point
	// bit for bit, which is what lets the loops be joined without a tolerance.
	const hEdge = (i: number, j: number): number => 2 * (j * nx + i);
	const vEdge = (i: number, j: number): number => 2 * (j * nx + i) + 1;
	const crossing = new Map<number, Vec2>();
	const cut = (a: Vec2, fa: number, b: Vec2, fb: number): Vec2 => {
		const span = fb - fa;
		const t = Math.abs(span) < 1e-12 ? 0.5 : (depthM - fa) / span;
		const k = t < 0 ? 0 : t > 1 ? 1 : t;
		return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
	};
	const point = (edge: number, a: Vec2, fa: number, b: Vec2, fb: number): Vec2 => {
		const had = crossing.get(edge);
		if (had) return had;
		const p = cut(a, fa, b, fb);
		crossing.set(edge, p);
		return p;
	};

	/** Directed segments, `from` edge id to `to` edge id. */
	const next = new Map<number, number>();
	const order: number[] = [];
	for (let j = 0; j < ny - 1; j++) {
		for (let i = 0; i < nx - 1; i++) {
			const f0 = field[j * nx + i];
			const f1 = field[j * nx + i + 1];
			const f2 = field[(j + 1) * nx + i + 1];
			const f3 = field[(j + 1) * nx + i];
			const code =
				(f0 >= depthM ? 1 : 0) |
				(f1 >= depthM ? 2 : 0) |
				(f2 >= depthM ? 4 : 0) |
				(f3 >= depthM ? 8 : 0);
			if (code === 0 || code === 15) continue;

			const slots: number[] = [hEdge(i, j), vEdge(i + 1, j), hEdge(i, j + 1), vEdge(i, j)];
			const ends: Array<[Vec2, number, Vec2, number]> = [
				[at(i, j), f0, at(i + 1, j), f1],
				[at(i + 1, j), f1, at(i + 1, j + 1), f2],
				[at(i + 1, j + 1), f2, at(i, j + 1), f3],
				[at(i, j + 1), f3, at(i, j), f0]
			];
			const emit = (from: number, to: number): void => {
				point(slots[from], ...ends[from]);
				point(slots[to], ...ends[to]);
				if (next.has(slots[from])) return; // a lattice this fine never needs two
				next.set(slots[from], slots[to]);
				order.push(slots[from]);
			};

			if (code === 5 || code === 10) {
				// The saddle: two opposite corners inside, two out. Which pair of
				// segments is right depends on the field in the MIDDLE of the cell,
				// so ask it rather than picking a side by convention.
				const center = signedDepth([x0 + (i + 0.5) * sampleM, y0 + (j + 0.5) * sampleM], ring);
				const joined = center >= depthM;
				if (code === 5) {
					if (joined) {
						emit(3, 2);
						emit(1, 0);
					} else {
						emit(3, 0);
						emit(1, 2);
					}
				} else if (joined) {
					emit(0, 3);
					emit(2, 1);
				} else {
					emit(0, 1);
					emit(2, 3);
				}
				continue;
			}
			for (const [from, to] of EDGE_OF_CASE[code]) emit(from, to);
		}
	}

	const used = new Set<number>();
	const loops: DepthContour[] = [];
	for (const start of order) {
		if (used.has(start)) continue;
		const points: Vec2[] = [];
		let edge = start;
		for (;;) {
			if (used.has(edge)) break;
			used.add(edge);
			const p = crossing.get(edge);
			if (p) points.push(p);
			const to = next.get(edge);
			if (to === undefined) break;
			edge = to;
		}
		if (points.length < 3) continue;
		let lengthM = 0;
		for (let k = 1; k < points.length; k++) lengthM += dist(points[k - 1], points[k]);
		lengthM += dist(points[points.length - 1], points[0]);
		loops.push({ depthM, points, lengthM });
	}
	return loops;
}

/**
 * The tightest corner in a sampled curve, meters of radius.
 *
 * Read off the circle through each three consecutive points, which is the
 * curvature a run of tubing actually has to take. `Infinity` for a curve with
 * no corner in it at all — a straight line bends at no radius.
 */
export function tightestRadiusM(points: readonly Vec2[], closed = true): number {
	const n = points.length;
	if (n < 3) return Infinity;
	let tightest = Infinity;
	const last = closed ? n : n - 2;
	for (let k = 0; k < last; k++) {
		const a = points[(k + n - 1) % n];
		const b = points[k % n];
		const c = points[(k + 1) % n];
		if (!closed && (k === 0 || k + 1 >= n)) continue;
		const ab = dist(a, b),
			bc = dist(b, c),
			ca = dist(c, a);
		const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
		if (cross < 1e-12) continue; // three points on a line: no corner here
		tightest = Math.min(tightest, (ab * bc * ca) / (2 * cross));
	}
	return tightest;
}

/** A row's offset, and whether it is the one that was asked for. */
export interface LegalOffset {
	/** The offset actually used, meters. */
	depthM: number;
	/** The offset that was asked for, meters. */
	wantedM: number;
	/** The loops at {@link depthM}. */
	contours: DepthContour[];
	/** Set when the wanted offset bent tighter than the tubing may be bent. */
	trimmed: boolean;
}

/**
 * The deepest offset at or under `wantedM` whose every loop is a curve this
 * tubing can actually be bent to.
 *
 * An offset curve gets TIGHTER the further in it goes — run it far enough into
 * a corner and it closes to a point — so where the wanted offset kinks, the
 * answer is the same row laid shallower, not a row with elbows cut into it.
 * The search steps back by half a sample at a time and stops at the first
 * legal offset, which makes it deterministic and monotone.
 */
export function deepestLegalOffset(
	ring: Ring,
	wantedM: number,
	minRadiusM: number,
	rowStepM: number = ROW_SAMPLE_M,
	sampleM: number = CONTOUR_SAMPLE_M
): LegalOffset {
	const step = sampleM / 2;
	for (let depthM = wantedM; depthM > step / 2; depthM -= step) {
		const contours = depthContours(ring, depthM, sampleM).map((c) => {
			const points = resampleLoop(c.points, rowStepM);
			let lengthM = 0;
			for (let k = 0; k < points.length; k++)
				lengthM += dist(points[k], points[(k + 1) % points.length]);
			return { depthM: c.depthM, points, lengthM };
		});
		if (contours.length === 0) continue;
		const tightest = Math.min(...contours.map((c) => tightestRadiusM(c.points)));
		if (tightest >= minRadiusM)
			return { depthM, wantedM, contours, trimmed: depthM < wantedM - 1e-9 };
	}
	return { depthM: wantedM, wantedM, contours: [], trimmed: true };
}

/**
 * Where a straight run crosses one closed loop, as positions along the loop.
 *
 * A position is "vertex index plus how far past it", so a crossing can be cut
 * into the loop exactly. Sorted along the run, nearest its start first, so the
 * caller reads the crossings in the order the water reaches them.
 */
export function crossingsAlong(
	loop: readonly Vec2[],
	from: Vec2,
	to: Vec2
): Array<{ at: Vec2; t: number; alongRun: number }> {
	const found: Array<{ at: Vec2; t: number; alongRun: number }> = [];
	const rx = to[0] - from[0],
		ry = to[1] - from[1];
	for (let k = 0; k < loop.length; k++) {
		const a = loop[k];
		const b = loop[(k + 1) % loop.length];
		const sx = b[0] - a[0],
			sy = b[1] - a[1];
		const den = rx * sy - ry * sx;
		if (Math.abs(den) < 1e-12) continue; // parallel: no single crossing
		const u = ((a[0] - from[0]) * sy - (a[1] - from[1]) * sx) / den;
		const v = ((a[0] - from[0]) * ry - (a[1] - from[1]) * rx) / den;
		if (u < 0 || u > 1 || v < 0 || v >= 1) continue;
		found.push({ at: [from[0] + rx * u, from[1] + ry * u], t: k + v, alongRun: u });
	}
	found.sort((p, q) => p.alongRun - q.alongRun || p.t - q.t);
	return found;
}

/**
 * The piece of a closed loop from one position round to another, walking the
 * loop's own direction — the arc a header take-off feeds.
 *
 * Both ends land exactly on the crossing points, so a row and the header that
 * feeds it meet at ONE point rather than at two points a rounding apart.
 */
export function arcBetween(loop: readonly Vec2[], fromT: number, toT: number): Vec2[] {
	const n = loop.length;
	const pointAt = (t: number): Vec2 => {
		const k = Math.floor(t) % n;
		const f = t - Math.floor(t);
		const a = loop[k];
		const b = loop[(k + 1) % n];
		return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
	};
	const out: Vec2[] = [pointAt(fromT)];
	// A span that comes back to where it started is the WHOLE loop, not nothing:
	// a row cut once and run the way round finishes where it began.
	let span = (((toT - fromT) % n) + n) % n;
	if (span <= 1e-12) span = n;
	let k = Math.floor(fromT) + 1;
	for (let walked = k - fromT; walked < span; walked = k - fromT) {
		out.push(loop[k % n]);
		k++;
	}
	out.push(pointAt(toT));
	return out;
}

/**
 * A closed loop walked at a fixed step, meters.
 *
 * Marching squares hands back a point per lattice edge, which is finer than a
 * dripline needs and jitters by a fraction of a sample from one point to the
 * next. Walking it at a fixed step smooths that jitter out and gives the row
 * the even sampling its arc length and its curvature are both measured at.
 */
export function resampleLoop(points: readonly Vec2[], stepM: number): Vec2[] {
	const n = points.length;
	if (n < 3 || !(stepM > 0)) return points.map((p) => [p[0], p[1]] as Vec2);
	let total = 0;
	for (let k = 0; k < n; k++) total += dist(points[k], points[(k + 1) % n]);
	// Ceil, not round: the step a row is walked at is a CEILING, so a row is
	// never sampled coarser than it was asked for.
	const count = Math.max(3, Math.ceil(total / stepM - 1e-9));
	const step = total / count;
	const out: Vec2[] = [];
	let seg = 0;
	let walked = 0; // distance from `points[0]` to the start of segment `seg`
	for (let k = 0; k < count; k++) {
		const want = k * step;
		for (;;) {
			const a = points[seg % n];
			const b = points[(seg + 1) % n];
			const l = dist(a, b);
			if (walked + l >= want - 1e-12 || seg + 1 >= n) {
				const t = l < 1e-12 ? 0 : (want - walked) / l;
				out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
				break;
			}
			walked += l;
			seg++;
		}
	}
	return out;
}

/**
 * The shortest way straight across a shape through one interior point.
 *
 * A header crosses the rows "roughly perpendicular", and the direction that
 * does that is not something to name in advance on a curved bed — it is
 * whichever direction gets across in the fewest meters, because a chord is
 * shortest where it runs square to the boundary it is crossing. Directions are
 * swept at a fixed step, so the answer is the same every time; `directionsDeg`
 * narrows that sweep where the caller has a reason to (the grid's own two
 * axes, say, so the header lands on one line of cells rather than a staircase
 * that plugs the bed where every row has to leave it).
 */
export function shortestChordThrough(
	ring: Ring,
	through: Vec2,
	stepM: number = CONTOUR_SAMPLE_M / 4,
	directionsDeg?: readonly number[]
): { from: Vec2; to: Vec2; lengthM: number } | null {
	const reach = (dx: number, dy: number): number => {
		let s = 0;
		for (let k = 1; k < 10000; k++) {
			const t = k * stepM;
			if (!pointInRing([through[0] + dx * t, through[1] + dy * t], ring)) break;
			s = t;
		}
		return s;
	};
	const sweep = directionsDeg ?? Array.from({ length: 90 }, (_, k) => k * 2);
	let best: { from: Vec2; to: Vec2; lengthM: number } | null = null;
	for (const deg of sweep) {
		const rad = (deg * Math.PI) / 180;
		const dx = Math.cos(rad),
			dy = Math.sin(rad);
		const ahead = reach(dx, dy);
		const behind = reach(-dx, -dy);
		const lengthM = ahead + behind;
		if (lengthM <= 0) continue;
		if (!best || lengthM < best.lengthM - 1e-9)
			best = {
				from: [through[0] - dx * behind, through[1] - dy * behind],
				to: [through[0] + dx * ahead, through[1] + dy * ahead],
				lengthM
			};
	}
	return best;
}
