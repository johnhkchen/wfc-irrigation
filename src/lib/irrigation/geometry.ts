/**
 * 2D geometry over plan-local meters (x right, y DOWN — see types.ts).
 * Everything here is dependency-free and pure.
 */
import type { Ring, Vec2 } from './types';

export const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
export const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
export const len = (a: Vec2): number => Math.hypot(a[0], a[1]);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t
];

export const degToRad = (d: number): number => (d * Math.PI) / 180;
export const radToDeg = (r: number): number => (r * 180) / Math.PI;

/** Normalize degrees into [0, 360). */
export const normDeg = (d: number): number => ((d % 360) + 360) % 360;

/** Angle of a vector, degrees in [0,360), clockwise-on-screen from +x (y-down convention). */
export const angleOfDeg = (v: Vec2): number => normDeg(radToDeg(Math.atan2(v[1], v[0])));

/** Unit vector for an angle in degrees (same convention). */
export const dirOfDeg = (d: number): Vec2 => [Math.cos(degToRad(d)), Math.sin(degToRad(d))];

export interface BBox {
	min: Vec2;
	max: Vec2;
	w: number;
	h: number;
}

export function bbox(ring: Ring): BBox {
	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	for (const [x, y] of ring) {
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	return { min: [minX, minY], max: [maxX, maxY], w: maxX - minX, h: maxY - minY };
}

/** Unsigned polygon area (shoelace), m^2. */
export function ringArea(ring: Ring): number {
	let s = 0;
	for (let i = 0; i < ring.length; i++) {
		const [x1, y1] = ring[i];
		const [x2, y2] = ring[(i + 1) % ring.length];
		s += x1 * y2 - x2 * y1;
	}
	return Math.abs(s) / 2;
}

export function ringCentroid(ring: Ring): Vec2 {
	let s = 0,
		cx = 0,
		cy = 0;
	for (let i = 0; i < ring.length; i++) {
		const [x1, y1] = ring[i];
		const [x2, y2] = ring[(i + 1) % ring.length];
		const cross = x1 * y2 - x2 * y1;
		s += cross;
		cx += (x1 + x2) * cross;
		cy += (y1 + y2) * cross;
	}
	if (Math.abs(s) < 1e-12) return ring[0] ?? [0, 0];
	return [cx / (3 * s), cy / (3 * s)];
}

/** Ray-cast point-in-polygon. Points on the boundary may land either way; callers needing edge tolerance combine with distToRing. */
export function pointInRing(p: Vec2, ring: Ring): boolean {
	const [px, py] = p;
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
	const ab = sub(b, a);
	const l2 = dot(ab, ab);
	if (l2 < 1e-12) return dist(p, a);
	const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
	return dist(p, add(a, mul(ab, t)));
}

/** Unsigned distance from a point to the polygon boundary. */
export function distToRing(p: Vec2, ring: Ring): number {
	let d = Infinity;
	for (let i = 0; i < ring.length; i++) {
		d = Math.min(d, distToSegment(p, ring[i], ring[(i + 1) % ring.length]));
	}
	return d;
}

/** Positive inside the ring, negative outside; magnitude = distance to boundary. */
export function signedDepth(p: Vec2, ring: Ring): number {
	const d = distToRing(p, ring);
	return pointInRing(p, ring) ? d : -d;
}

/** Direction (degrees) of the polygon's longest edge — the natural lattice orientation. */
export function longestEdgeAngleDeg(ring: Ring): number {
	let best = 0,
		bestLen = -1;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const l = dist(a, b);
		if (l > bestLen) {
			bestLen = l;
			best = angleOfDeg(sub(b, a));
		}
	}
	return normDeg(best) % 180; // orientation, not direction
}

export function rotateAround(p: Vec2, origin: Vec2, deg: number): Vec2 {
	const r = degToRad(deg);
	const c = Math.cos(r),
		s = Math.sin(r);
	const [x, y] = sub(p, origin);
	return add(origin, [x * c - y * s, x * s + y * c]);
}

export const ringRotated = (ring: Ring, origin: Vec2, deg: number): Ring =>
	ring.map((p) => rotateAround(p, origin, deg));

/** Axis-aligned rectangle ring. */
export const rectRing = (x: number, y: number, w: number, h: number): Ring => [
	[x, y],
	[x + w, y],
	[x + w, y + h],
	[x, y + h]
];

/** Regular-polygon approximation of a circle. */
export function circleRing(center: Vec2, r: number, segments = 16): Ring {
	const ring: Ring = [];
	for (let i = 0; i < segments; i++) {
		const a = (i / segments) * 2 * Math.PI;
		ring.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)]);
	}
	return ring;
}

/**
 * Points along a circular arc: `segments` edges from `startDeg`, sweeping
 * `arcDeg` (positive = clockwise on screen, the y-down convention).
 *
 * A partial sweep comes back with `segments + 1` points — BOTH ends included,
 * which is what lets two of these be joined nose to tail into a crescent (an
 * outer arc, then an inner one walked back). A full 360 deg sweep closes on
 * itself and drops the repeat, matching `circleRing`.
 *
 * Deterministic: the same arguments give the same points, every time.
 */
export function arcRing(
	center: Vec2,
	r: number,
	startDeg: number,
	arcDeg: number,
	segments = 16
): Ring {
	const whole = Math.abs(arcDeg) >= 360;
	const n = Math.max(1, Math.round(segments));
	const sweep = whole ? 360 * (arcDeg < 0 ? -1 : 1) : arcDeg;
	const step = sweep / n;
	const ring: Ring = [];
	for (let i = 0; i < (whole ? n : n + 1); i++) {
		const a = degToRad(startDeg + step * i);
		ring.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)]);
	}
	return ring;
}

/**
 * A polyline given width: the polygon a path, a hedge or a mown strip covers.
 *
 * A path is measured the way it is walked — down the middle — so this offsets
 * each centerline point half a width to either side and joins the two sides
 * into one ring (left side out, right side back). Both ends are SQUARED: the
 * cap is perpendicular to the end segment, no rounding, so the ring ends
 * exactly where the centerline does.
 *
 * The offset direction at a point comes from the chord through its NEIGHBORS,
 * not from either segment alone — a corner then rounds off instead of spiking
 * out, which is what keeps the ring free of self-intersections. Good for the
 * gentle bends of a garden path; a hairpin tighter than half the width will
 * still fold the inside of the ring over itself.
 */
export function ribbonRing(centerline: Vec2[], widthM: number): Ring {
	if (centerline.length < 2) return [];
	const half = widthM / 2;
	const normals = centerline.map((_, i) => {
		const before = centerline[Math.max(i - 1, 0)];
		const after = centerline[Math.min(i + 1, centerline.length - 1)];
		const chord = sub(after, before);
		// Left of travel with y down: rotate the tangent a quarter turn.
		const left: Vec2 = [-chord[1], chord[0]];
		const l = len(left);
		return l < 1e-12 ? ([0, 0] as Vec2) : mul(left, 1 / l);
	});
	const left = centerline.map((p, i) => add(p, mul(normals[i], half)));
	const right = centerline.map((p, i) => sub(p, mul(normals[i], half)));
	return [...left, ...right.reverse()];
}

export function polylineLength(pts: Vec2[]): number {
	let l = 0;
	for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
	return l;
}

/** Is `deg` inside the arc starting at `startDeg` sweeping `arcDeg` clockwise-on-screen? */
export function angleInArc(deg: number, startDeg: number, arcDeg: number): boolean {
	if (arcDeg >= 360) return true;
	return normDeg(deg - startDeg) <= arcDeg;
}

/** Deterministic RNG (mulberry32) so layouts are reproducible per seed. */
export function makeRng(seed: number): () => number {
	let t = seed >>> 0;
	return () => {
		t += 0x6d2b79f5;
		let r = Math.imul(t ^ (t >>> 15), 1 | t);
		r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
		return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
	};
}
