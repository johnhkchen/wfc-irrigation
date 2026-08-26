/**
 * Head-to-head sprinkler placement for lawn zones.
 *
 * For each lawn plot in a zone: rotate the plot into its longest-edge frame,
 * lay perimeter heads along the boundary (gaps <= throw radius), fill the
 * interior with an evenly stretched lattice, merge near-duplicates, then aim
 * each head's arc at the grass by probing 72 directions. Part-circle heads
 * scale flow by arc/360 (matched precipitation).
 *
 * A head is a riser dug into the ground, so where it may STAND is not the
 * same question as what it has to WATER. Two regions answer them:
 *
 * - the **placement region**, the lawn intersected with `isDiggable`
 *   (keep-out.ts, the only authority on digging). Every candidate position —
 *   lattice tick and perimeter walk alike — comes from here.
 * - the **demand region**, the lawn itself. A deck or a patio is a plot of
 *   its own and was never in a lawn zone; a bare keep-out ring or a `keepOut`
 *   flag drawn over grass says "don't DIG here", not "don't water here", so
 *   that grass stays in demand and has to be reached by throws from heads
 *   standing outside it.
 *
 * When the two regions agree the layout is exactly what it always was. When
 * they don't, the lawn is RE-PLANNED rather than patched: the placement
 * region is split into its connected pieces, the lattice interval fitting is
 * re-run per piece, candidates that still land in a keep-out slide along
 * their row or edge, and whatever demand is left uncovered is filled by
 * heads chosen for the coverage they add. Only demand that no diggable
 * ground can reach is refused, and it is refused out loud in `notes`.
 *
 * Deterministic — no randomness at all.
 */
import type {
	Hydrozone,
	HeadModel,
	HeadRow,
	Plot,
	Ring,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	Yard
} from './types';
import type { BBox } from './geometry';
import { NOZZLE_REDUCTION, pickHeadModel } from './catalog';
import { SWING_PIPE_MAX_M } from './components';
import { isDiggable } from './keep-out';
import {
	add,
	angleOfDeg,
	bbox,
	dirOfDeg,
	dist,
	len,
	lerp,
	longestEdgeAngleDeg,
	mul,
	normDeg,
	ringRotated,
	rotateAround,
	signedDepth,
	sub
} from './geometry';

/** An axis shorter than this gets a single centered row/column. */
const DEGENERATE_AXIS_M = 0.5;
/** Interior lattice candidates must sit strictly inside by this much. */
const MIN_INTERIOR_DEPTH_M = 0.3;
/** Candidates within this fraction of the throw radius of an accepted head are merged away. */
const MERGE_FRACTION = 0.55;
/** Arc probing: 72 directions at 5 degree steps. */
const ARC_STEP_DEG = 5;
const ARC_SAMPLES = 360 / ARC_STEP_DEG;
/** How far from the head we probe for grass, capped for skinny plots. */
const MAX_PROBE_M = 0.35;
const PROBE_FRACTION = 0.45;
/** Arc width clamp. */
const MIN_ARC_DEG = 45;
/** On a curve, aim is checked this far out as well as close in (fraction of throw). */
const ARC_FAR_PROBE_FRACTION = 0.5;

/** How finely the placement and demand regions are sampled, meters. */
const REGION_RES_M = 0.15;
/** How far a displaced candidate moves per try, meters. */
const SLIDE_STEP_M = 0.05;
/** Coverage-fill candidates are taken every this many meters of placeable ground. */
const FILL_STRIDE_M = 0.3;
/** A perimeter point sits exactly on the ring; allow for the rounding. */
const EDGE_TOL_M = 1e-6;

/** Corners this close to square (or straight) still count as square, degrees. */
const RECTILINEAR_TOL_DEG = 1;
/** A boundary vertex that swings at least this much over its window is an apex. */
const APEX_TURN_DEG = 35;
/** How far either side of a vertex the apex test looks along the curve, meters. */
const APEX_WINDOW_M = 0.5;
/**
 * Head-to-head means throws that OVERLAP, not throws that merely touch. Each
 * head reaching a point contributes `1 - d/R` there (analysis.ts rains the
 * same triangle); a square lattice at spacing = throw sums to 1.0 halfway
 * between two heads and 1.17 at a cell center, so 0.85 is the mark for
 * "inside the lattice" and anything under it is a thin patch worth a head.
 */
const SERVED_OVERLAP = 0.85;

/** A plot rotated into its longest-edge (axis-aligned) frame. */
interface PlotFrame {
	thetaDeg: number;
	center: Vec2;
	rotRing: Ring;
	bb: BBox;
	shortDimM: number;
}

function frameOf(ring: Ring): PlotFrame {
	const thetaDeg = longestEdgeAngleDeg(ring);
	const b = bbox(ring);
	const center: Vec2 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
	const rotRing = ringRotated(ring, center, -thetaDeg);
	const bb = bbox(rotRing);
	return { thetaDeg, center, rotRing, bb, shortDimM: Math.min(bb.w, bb.h) };
}

/** The same frame over a smaller box — one connected piece of the placement region. */
function subFrame(frame: PlotFrame, bb: BBox): PlotFrame {
	return { ...frame, bb, shortDimM: Math.min(bb.w, bb.h) };
}

/** Frame coordinates back to the yard's own. */
const toWorld = (frame: PlotFrame, p: Vec2): Vec2 => rotateAround(p, frame.center, frame.thetaDeg);

/** Spacings farther apart than this ratio get the stretched axis densified toward square. */
const MAX_SPACING_RATIO = 1.3;

/** Evenly spaced ticks with k intervals across the axis. */
function axisTicksK(min: number, extent: number, k: number): number[] {
	const ticks: number[] = [];
	for (let i = 0; i <= k; i++) ticks.push(min + (i * extent) / k);
	return ticks;
}

/**
 * Choose lattice interval counts for the frame: start at the widest spacing
 * the largest nozzle allows, then densify the stretched axis until the grid
 * is near-square. Head-to-head only works when spacing ≈ throw in BOTH
 * directions, so a 13.4 × 5.4 m lawn becomes a ~3.3 × 2.7 m grid of small
 * nozzles, not a 4.5 × 2.7 m grid of big ones.
 */
function latticeIntervals(
	frame: PlotFrame,
	maxSpacingM: number
): { kx: number | null; ky: number | null } {
	const { w, h } = frame.bb;
	let kx: number | null = w < DEGENERATE_AXIS_M ? null : Math.max(1, Math.ceil(w / maxSpacingM));
	let ky: number | null = h < DEGENERATE_AXIS_M ? null : Math.max(1, Math.ceil(h / maxSpacingM));
	if (kx !== null && ky !== null) {
		for (let guard = 0; guard < 8; guard++) {
			const sx = w / kx;
			const sy = h / ky;
			if (Math.max(sx, sy) <= MAX_SPACING_RATIO * Math.min(sx, sy)) break;
			if (sx > sy) kx++;
			else ky++;
		}
	}
	return { kx, ky };
}

/** The spacings a frame's lattice asks for, and the throw that reaches them. */
function frameThrow(
	frame: PlotFrame,
	maxSpacingM: number
): { kx: number | null; ky: number | null; spacings: number[]; throwM: number } {
	const { kx, ky } = latticeIntervals(frame, maxSpacingM);
	const spacings: number[] = [];
	if (kx !== null) spacings.push(frame.bb.w / kx);
	if (ky !== null) spacings.push(frame.bb.h / ky);
	// The throw each head needs to just reach its farthest lattice neighbor.
	// A lone head on a tiny plot gets enough throw to cover it from center.
	const throwM =
		spacings.length > 0
			? Math.max(...spacings)
			: Math.max(0.6 * Math.hypot(frame.bb.w, frame.bb.h), 0.5);
	return { kx, ky, spacings, throwM };
}

/**
 * The smallest nozzle that reaches the spacing, dialed down to it — so every
 * head's stream ends at its neighbor heads, never past them.
 */
function snapNozzle(model: HeadModel, throwM: number): { nozzleM: number; radiusM: number } {
	const maxNozzleM = Math.max(...model.nozzleRadiiM);
	const nozzleM =
		model.nozzleRadiiM.find((r) => r >= throwM && throwM >= NOZZLE_REDUCTION * r) ??
		model.nozzleRadiiM.find((r) => r >= throwM) ??
		maxNozzleM;
	return { nozzleM, radiusM: Math.min(throwM, nozzleM) };
}

/** Perimeter-first placement in the rotated frame; returns accepted points and the throw radius the spacing demands. */
function placeInFrame(
	frame: PlotFrame,
	maxSpacingM: number
): { pts: Vec2[]; spacings: number[]; throwM: number } {
	const { kx, ky, spacings, throwM } = frameThrow(frame, maxSpacingM);

	const mergeM = MERGE_FRACTION * throwM;
	const accepted: Vec2[] = [];
	const offer = (p: Vec2): void => {
		for (const q of accepted) if (dist(p, q) < mergeM) return;
		accepted.push(p);
	};

	// Perimeter heads first: each edge's vertices plus even subdivisions so
	// gaps <= the throw (on a rectangle this reproduces the lattice ticks
	// exactly, keeping edge spacing consistent with the interior).
	const ring = frame.rotRing;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const segs = Math.max(1, Math.ceil(dist(a, b) / throwM - 1e-9));
		for (let t = 0; t <= segs; t++) offer(lerp(a, b, t / segs));
	}

	// Interior lattice, strictly inside only.
	const xs =
		kx !== null ? axisTicksK(frame.bb.min[0], frame.bb.w, kx) : [frame.bb.min[0] + frame.bb.w / 2];
	const ys =
		ky !== null ? axisTicksK(frame.bb.min[1], frame.bb.h, ky) : [frame.bb.min[1] + frame.bb.h / 2];
	for (const y of ys) {
		for (const x of xs) {
			const p: Vec2 = [x, y];
			if (signedDepth(p, ring) > MIN_INTERIOR_DEPTH_M) offer(p);
		}
	}

	return { pts: accepted, spacings, throwM };
}

/**
 * Aim a head: longest contiguous circular run of directions that point at
 * grass.
 *
 * `probesM` is where along each direction the ground is asked about. A square
 * lawn only needs the near probe — the boundary it is aimed at runs straight
 * on for the whole throw. A curve does not: a head on the outside of a bend
 * sees grass a hand's breadth away in a direction whose stream lands well past
 * the edge three meters out. So a curve is asked twice, near AND at half the
 * throw, and only a direction that is grass at both counts.
 */
function assignArc(
	at: Vec2,
	ring: Ring,
	probesM: number[]
): { arcStartDeg: number; arcDeg: number } {
	const watered: boolean[] = [];
	for (let i = 0; i < ARC_SAMPLES; i++) {
		const dir = dirOfDeg(i * ARC_STEP_DEG);
		watered.push(probesM.every((m) => signedDepth(add(at, mul(dir, m)), ring) > 0));
	}
	if (watered.every((w) => w)) return { arcStartDeg: 0, arcDeg: 360 };

	let bestStart = 0;
	let bestCount = 0;
	for (let i = 0; i < ARC_SAMPLES; i++) {
		// Only run starts: watered here, dry just before (circularly).
		if (!watered[i] || watered[(i + ARC_SAMPLES - 1) % ARC_SAMPLES]) continue;
		let count = 1;
		while (count < ARC_SAMPLES && watered[(i + count) % ARC_SAMPLES]) count++;
		if (count > bestCount) {
			bestCount = count;
			bestStart = i * ARC_STEP_DEG;
		}
	}
	// Nothing watered (a head pinched into a sliver): minimum arc, aimed at +x.
	if (bestCount === 0) return { arcStartDeg: 0, arcDeg: MIN_ARC_DEG };

	const arcStartDeg = normDeg(Math.round(bestStart / ARC_STEP_DEG) * ARC_STEP_DEG);
	const runDeg = Math.ceil((bestCount * ARC_STEP_DEG) / ARC_STEP_DEG) * ARC_STEP_DEG;
	return { arcStartDeg, arcDeg: Math.min(360, Math.max(MIN_ARC_DEG, runDeg)) };
}

// ---------------------------------------------------------------------------
// Reading a boundary: square corners, curves, and walking one by arc length
// ---------------------------------------------------------------------------

/** How far a walk turns going a -> b -> c, degrees in [0, 180]. */
function turnDeg(a: Vec2, b: Vec2, c: Vec2): number {
	const u = sub(b, a);
	const v = sub(c, b);
	if (len(u) < 1e-12 || len(v) < 1e-12) return 0;
	const t = normDeg(angleOfDeg(v) - angleOfDeg(u));
	return t > 180 ? 360 - t : t;
}

/**
 * A ring every corner of which is square (or straight on). These are the
 * shapes the lattice was fitted to — a rectangle, the U of a lawn notched
 * round a patio — and they keep exactly the placement they have always had.
 * Anything that turns by degrees instead of right angles is a curve, and a
 * curve is walked instead of latticed.
 */
function isRectilinear(ring: Ring): boolean {
	for (let i = 0; i < ring.length; i++) {
		const t = turnDeg(ring[i], ring[(i + 1) % ring.length], ring[(i + 2) % ring.length]);
		if (Math.min(t, Math.abs(t - 90), Math.abs(t - 180)) > RECTILINEAR_TOL_DEG) return false;
	}
	return true;
}

/** A ring measured the way it is walked: arc length at each vertex, and the total. */
interface ArcWalk {
	ring: Ring;
	cum: number[];
	total: number;
}

function arcWalk(ring: Ring): ArcWalk {
	const cum: number[] = [0];
	for (let i = 0; i < ring.length; i++) {
		cum.push(cum[i] + dist(ring[i], ring[(i + 1) % ring.length]));
	}
	return { ring, cum, total: cum[ring.length] };
}

/** The point `s` meters along the walk, wrapping both ways. */
function atArc(w: ArcWalk, s: number): Vec2 {
	const u = ((s % w.total) + w.total) % w.total;
	let lo = 0;
	let hi = w.ring.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (w.cum[mid] <= u) lo = mid;
		else hi = mid - 1;
	}
	const seg = w.cum[lo + 1] - w.cum[lo];
	return lerp(
		w.ring[lo],
		w.ring[(lo + 1) % w.ring.length],
		seg > 1e-12 ? (u - w.cum[lo]) / seg : 0
	);
}

/**
 * Where the boundary really turns a corner: vertices whose walk swings at
 * least `APEX_TURN_DEG` over half a meter either side, strongest first and no
 * two within a window of each other.
 *
 * A head goes on each of these and the even walk is measured BETWEEN them,
 * which is what puts a sprinkler on the tip of a tapered lawn instead of half
 * a step past it — the corner is where the dry triangle would otherwise be.
 */
function apexArcs(w: ArcWalk): number[] {
	const found: { s: number; turn: number }[] = [];
	for (let i = 0; i < w.ring.length; i++) {
		const t = turnDeg(
			atArc(w, w.cum[i] - APEX_WINDOW_M),
			w.ring[i],
			atArc(w, w.cum[i] + APEX_WINDOW_M)
		);
		if (t >= APEX_TURN_DEG) found.push({ s: w.cum[i], turn: t });
	}
	// Sharpest first, ties by position, so the pick never depends on order.
	found.sort((a, b) => b.turn - a.turn || a.s - b.s);
	const kept: number[] = [];
	for (const f of found) {
		const near = kept.some((s) => {
			const d = Math.abs(s - f.s);
			return Math.min(d, w.total - d) < APEX_WINDOW_M;
		});
		if (!near) kept.push(f.s);
	}
	return kept.sort((a, b) => a - b);
}

/**
 * Arc-length positions for a curved boundary: a head on every corner apex,
 * and each span between apexes divided into equal steps no longer than
 * `stepM` — head-to-head measured ALONG the curve, the way a fitter paces it
 * out with a tape, not across the chord.
 */
function walkArcs(w: ArcWalk, stepM: number): number[] {
	const apexes = apexArcs(w);
	const out: number[] = [];
	const divide = (from: number, span: number): void => {
		const segs = Math.max(1, Math.ceil(span / stepM - 1e-9));
		for (let j = 0; j < segs; j++) out.push(from + (j * span) / segs);
	};
	if (apexes.length === 0) divide(0, w.total);
	else {
		for (let i = 0; i < apexes.length; i++) {
			const from = apexes[i];
			const to = i + 1 < apexes.length ? apexes[i + 1] : apexes[0] + w.total;
			divide(from, to - from);
		}
	}
	return out.map((s) => ((s % w.total) + w.total) % w.total).sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// The placement and demand regions
// ---------------------------------------------------------------------------

/**
 * One lawn, sampled: which cells of it need water, which of those may be dug,
 * and which connected piece of diggable ground each one belongs to.
 *
 * Everything is in the plot's own frame; the world only comes back into it to
 * ask `isDiggable`, which is the only thing that knows about the rest of the
 * yard.
 */
interface Region {
	frame: PlotFrame;
	cols: number;
	rows: number;
	stepX: number;
	stepY: number;
	/** Inside the lawn: this cell wants water, keep-out or not. */
	demand: Uint8Array;
	/** Inside the lawn AND diggable: a head may stand here. */
	placeable: Uint8Array;
	/** Which connected piece of placeable ground, or -1. */
	label: Int32Array;
	/** Frame-coordinate box of each piece, cell edges (not centers). */
	pieces: BBox[];
}

const cellCenter = (reg: Region, c: number, r: number): Vec2 => [
	reg.frame.bb.min[0] + (c + 0.5) * reg.stepX,
	reg.frame.bb.min[1] + (r + 0.5) * reg.stepY
];

/** The cell a frame point falls in, clamped to the raster. */
function cellOf(reg: Region, p: Vec2): number {
	const c = Math.min(
		reg.cols - 1,
		Math.max(0, Math.floor((p[0] - reg.frame.bb.min[0]) / reg.stepX))
	);
	const r = Math.min(
		reg.rows - 1,
		Math.max(0, Math.floor((p[1] - reg.frame.bb.min[1]) / reg.stepY))
	);
	return r * reg.cols + c;
}

/**
 * Which piece of placeable ground a point belongs to — its own cell's, or the
 * nearest labelled cell within a couple of cells of it. Perimeter points sit
 * exactly on the lawn's edge, where the cell centers are already outside, so
 * the search matters.
 */
function pieceAt(reg: Region, p: Vec2, radiusCells = 2): number {
	const i = cellOf(reg, p);
	if (reg.label[i] >= 0) return reg.label[i];
	const c0 = i % reg.cols;
	const r0 = (i / reg.cols) | 0;
	let best = -1;
	let bestD = Infinity;
	for (let dr = -radiusCells; dr <= radiusCells; dr++) {
		for (let dc = -radiusCells; dc <= radiusCells; dc++) {
			const c = c0 + dc;
			const r = r0 + dr;
			if (c < 0 || r < 0 || c >= reg.cols || r >= reg.rows) continue;
			const j = r * reg.cols + c;
			if (reg.label[j] < 0) continue;
			const d = dist(p, cellCenter(reg, c, r));
			if (d < bestD - 1e-12) {
				bestD = d;
				best = reg.label[j];
			}
		}
	}
	return best;
}

/** Sample one lawn into its demand and placement regions. */
function buildRegion(frame: PlotFrame, yard: Yard): Region {
	const cols = Math.max(1, Math.ceil(frame.bb.w / REGION_RES_M));
	const rows = Math.max(1, Math.ceil(frame.bb.h / REGION_RES_M));
	const reg: Region = {
		frame,
		cols,
		rows,
		stepX: frame.bb.w / cols,
		stepY: frame.bb.h / rows,
		demand: new Uint8Array(cols * rows),
		placeable: new Uint8Array(cols * rows),
		label: new Int32Array(cols * rows).fill(-1),
		pieces: []
	};
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const p = cellCenter(reg, c, r);
			if (signedDepth(p, frame.rotRing) <= 0) continue;
			const i = r * cols + c;
			reg.demand[i] = 1;
			if (isDiggable(toWorld(frame, p), yard)) reg.placeable[i] = 1;
		}
	}

	// Connected pieces of placeable ground, row-major so the numbering — and
	// everything downstream of it — is the same on every run.
	const queue = new Int32Array(cols * rows);
	for (let i = 0; i < reg.placeable.length; i++) {
		if (!reg.placeable[i] || reg.label[i] >= 0) continue;
		const id = reg.pieces.length;
		let head = 0;
		let tail = 0;
		queue[tail++] = i;
		reg.label[i] = id;
		let minC = cols;
		let maxC = -1;
		let minR = rows;
		let maxR = -1;
		while (head < tail) {
			const j = queue[head++];
			const c = j % cols;
			const r = (j / cols) | 0;
			if (c < minC) minC = c;
			if (c > maxC) maxC = c;
			if (r < minR) minR = r;
			if (r > maxR) maxR = r;
			const neighbors = [
				c > 0 ? j - 1 : -1,
				c < cols - 1 ? j + 1 : -1,
				r > 0 ? j - cols : -1,
				r < rows - 1 ? j + cols : -1
			];
			for (const k of neighbors) {
				if (k < 0 || !reg.placeable[k] || reg.label[k] >= 0) continue;
				reg.label[k] = id;
				queue[tail++] = k;
			}
		}
		const min: Vec2 = [frame.bb.min[0] + minC * reg.stepX, frame.bb.min[1] + minR * reg.stepY];
		const max: Vec2 = [
			frame.bb.min[0] + (maxC + 1) * reg.stepX,
			frame.bb.min[1] + (maxR + 1) * reg.stepY
		];
		reg.pieces.push({ min, max, w: max[0] - min[0], h: max[1] - min[1] });
	}
	return reg;
}

// ---------------------------------------------------------------------------
// Re-planning a lawn that keep-outs cut into
// ---------------------------------------------------------------------------

/** A head as placed, in frame coordinates, with the throw its piece asks for. */
interface Placed {
	at: Vec2;
	radiusM: number;
	nozzleM: number;
}

/** One way a candidate may move: along a line, without leaving its neighbors behind. */
interface SlideAxis {
	dir: Vec2;
	/**
	 * Where `u` meters along this axis actually lands. A lattice row is a
	 * straight line and needs nothing here; a curved boundary is followed
	 * round instead, so sliding a head off a keep-out keeps it on the edge.
	 */
	pointAt?: (u: number) => Vec2;
	/** Positions the moved point must stay within one throw of. */
	neighbors: Vec2[];
	lo: number;
	hi: number;
}

interface Candidate {
	at: Vec2;
	axes: SlideAxis[];
	/** Lattice points must stay strictly inside; perimeter points ride the edge. */
	interior: boolean;
}

/**
 * Slide a candidate to the nearest point on its own row or edge that may be
 * dug and still sits within one throw of the neighbors it was spaced against.
 * Null when there is no such point — the head is dropped and said so.
 */
function slide(cand: Candidate, throwM: number, ok: (p: Vec2) => boolean, ring: Ring): Vec2 | null {
	let reach = 0;
	for (const axis of cand.axes) reach = Math.max(reach, axis.hi, -axis.lo);
	const steps = Math.ceil(reach / SLIDE_STEP_M);
	for (let k = 1; k <= steps; k++) {
		for (const axis of cand.axes) {
			for (const sign of [1, -1]) {
				const u = sign * k * SLIDE_STEP_M;
				if (u < axis.lo - 1e-9 || u > axis.hi + 1e-9) continue;
				const q = axis.pointAt ? axis.pointAt(u) : add(cand.at, mul(axis.dir, u));
				if (cand.interior && signedDepth(q, ring) <= MIN_INTERIOR_DEPTH_M) continue;
				let fits = true;
				for (const n of axis.neighbors) {
					if (dist(q, n) > throwM + 1e-9) {
						fits = false;
						break;
					}
				}
				if (!fits || !ok(q)) continue;
				return q;
			}
		}
	}
	return null;
}

/**
 * Perimeter walk of a SQUARE-CORNERED boundary: each edge subdivided so gaps
 * <= throw. On a rectangle this reproduces the lattice ticks exactly.
 */
function edgePerimeterCandidates(ring: Ring, throwM: number): Candidate[] {
	const out: Candidate[] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const edgeLen = dist(a, b);
		const segs = Math.max(1, Math.ceil(edgeLen / throwM - 1e-9));
		const dir: Vec2 = [(b[0] - a[0]) / edgeLen, (b[1] - a[1]) / edgeLen];
		for (let t = 0; t <= segs; t++) {
			const at = lerp(a, b, t / segs);
			const s = (t * edgeLen) / segs;
			const neighbors: Vec2[] = [];
			if (t > 0) neighbors.push(lerp(a, b, (t - 1) / segs));
			if (t < segs) neighbors.push(lerp(a, b, (t + 1) / segs));
			out.push({ at, axes: [{ dir, neighbors, lo: -s, hi: edgeLen - s }], interior: false });
		}
	}
	return out;
}

/**
 * Perimeter walk of a CURVED boundary: heads on the corner apexes and equal
 * arc-length steps between them, each one free to slide along the curve if a
 * keep-out is in the way.
 */
function curvedPerimeterCandidates(ring: Ring, stepM: number): Candidate[] {
	const w = arcWalk(ring);
	const ss = walkArcs(w, stepM);
	const wrap = (d: number): number => ((d % w.total) + w.total) % w.total;
	return ss.map((s, i) => {
		const prev = ss[(i - 1 + ss.length) % ss.length];
		const next = ss[(i + 1) % ss.length];
		const back = ss.length > 1 ? wrap(s - prev) : w.total / 2;
		const on = ss.length > 1 ? wrap(next - s) : w.total / 2;
		const tangent = sub(atArc(w, s + 1e-3), atArc(w, s - 1e-3));
		const l = len(tangent);
		return {
			at: atArc(w, s),
			axes: [
				{
					dir: (l > 1e-12 ? mul(tangent, 1 / l) : [1, 0]) as Vec2,
					pointAt: (u: number) => atArc(w, s + u),
					neighbors: ss.length > 1 ? [atArc(w, prev), atArc(w, next)] : [],
					lo: -back,
					hi: on
				}
			],
			interior: false
		};
	});
}

/** The candidate positions one piece of placeable ground asks for. */
function pieceCandidates(
	frame: PlotFrame,
	piece: PlotFrame,
	kx: number | null,
	ky: number | null,
	throwM: number,
	curved: boolean
): Candidate[] {
	const ring = frame.rotRing;
	const out: Candidate[] = curved
		? curvedPerimeterCandidates(ring, throwM)
		: edgePerimeterCandidates(ring, throwM);

	// Interior lattice of THIS piece, strictly inside the lawn.
	const xs =
		kx !== null ? axisTicksK(piece.bb.min[0], piece.bb.w, kx) : [piece.bb.min[0] + piece.bb.w / 2];
	const ys =
		ky !== null ? axisTicksK(piece.bb.min[1], piece.bb.h, ky) : [piece.bb.min[1] + piece.bb.h / 2];
	for (let yi = 0; yi < ys.length; yi++) {
		for (let xi = 0; xi < xs.length; xi++) {
			const at: Vec2 = [xs[xi], ys[yi]];
			if (signedDepth(at, ring) <= MIN_INTERIOR_DEPTH_M) continue;
			const axes: SlideAxis[] = [];
			// Along its row, then along its column: the two lines the head can
			// travel without changing the lattice everyone else was fitted to.
			const rowN: Vec2[] = [];
			if (xi > 0) rowN.push([xs[xi - 1], ys[yi]]);
			if (xi < xs.length - 1) rowN.push([xs[xi + 1], ys[yi]]);
			if (rowN.length)
				axes.push({
					dir: [1, 0],
					neighbors: rowN,
					lo: piece.bb.min[0] - at[0],
					hi: piece.bb.max[0] - at[0]
				});
			const colN: Vec2[] = [];
			if (yi > 0) colN.push([xs[xi], ys[yi - 1]]);
			if (yi < ys.length - 1) colN.push([xs[xi], ys[yi + 1]]);
			if (colN.length)
				axes.push({
					dir: [0, 1],
					neighbors: colN,
					lo: piece.bb.min[1] - at[1],
					hi: piece.bb.max[1] - at[1]
				});
			out.push({ at, axes, interior: true });
		}
	}
	return out;
}

/**
 * Re-plan one lawn against the ground that may actually be dug.
 *
 * Each connected piece of placeable ground gets its own interval fitting, its
 * own perimeter walk and its own nozzle. What the lattice cannot reach is
 * filled in afterwards by whichever diggable spot covers the most thirsty
 * ground still left, and what nothing can reach is refused in words.
 */
function replanPlot(
	plot: Plot,
	frame: PlotFrame,
	model: HeadModel,
	yard: Yard,
	curved: boolean
): { placed: Placed[]; spacings: number[]; notes: string[]; tooNarrow: boolean } {
	const maxNozzleM = Math.max(...model.nozzleRadiiM);
	const notes: string[] = [];
	const reg = buildRegion(frame, yard);
	const ring = frame.rotRing;

	// Narrow ground refuses spray. A strip thinner than two of the smallest
	// throws cannot hold a head that waters grass and only grass: whichever way
	// it is aimed, most of the circle lands on the neighbours' side of the
	// line. Say so rather than laying a row of oversprayers.
	const minNozzleM = Math.min(...model.nozzleRadiiM);
	if (curved) {
		let inscribedM = 0;
		for (let i = 0; i < reg.demand.length; i++) {
			if (!reg.demand[i]) continue;
			const d = signedDepth(cellCenter(reg, i % reg.cols, (i / reg.cols) | 0), ring);
			if (d > inscribedM) inscribedM = d;
		}
		if (2 * inscribedM < 2 * minNozzleM) {
			notes.push(
				`${plot.id}: only ${(2 * inscribedM).toFixed(1)} m across at its widest, and the ` +
					`smallest nozzle throws ${minNozzleM.toFixed(1)} m — spray here would water the ` +
					`neighbours, not the grass. Give this one drip.`
			);
			return { placed: [], spacings: [], notes, tooNarrow: true };
		}
	}

	if (reg.pieces.length === 0) {
		notes.push(
			`${plot.id}: none of it may be dug, so no sprinkler can stand on it — either the ` +
				`keep-outs have to move, or this lawn needs another way to water.`
		);
		return { placed: [], spacings: [], notes, tooNarrow: false };
	}

	const placeableAt = (p: Vec2): boolean =>
		signedDepth(p, ring) > -EDGE_TOL_M && isDiggable(toWorld(frame, p), yard);

	const placed: Placed[] = [];
	const spacings: number[] = [];
	const throwOf: number[] = [];
	const radiusOf: number[] = [];
	const nozzleOf: number[] = [];
	const dropped: Array<{ at: Vec2; mergeM: number }> = [];

	for (let id = 0; id < reg.pieces.length; id++) {
		const piece = subFrame(frame, reg.pieces[id]);
		const fit = frameThrow(piece, maxNozzleM);
		const throwM = Math.min(fit.throwM, maxNozzleM);
		const { nozzleM, radiusM } = snapNozzle(model, throwM);
		throwOf.push(throwM);
		radiusOf.push(radiusM);
		nozzleOf.push(nozzleM);
		for (const s of fit.spacings) spacings.push(s);
		spacings.push(throwM);

		const mergeM = MERGE_FRACTION * throwM;
		for (const cand of pieceCandidates(frame, piece, fit.kx, fit.ky, throwM, curved)) {
			if (pieceAt(reg, cand.at) !== id) continue;
			let at: Vec2 | null = cand.at;
			if (!placeableAt(at)) at = slide(cand, throwM, placeableAt, ring);
			if (at === null) {
				dropped.push({ at: cand.at, mergeM });
				continue;
			}
			let merged = false;
			for (const q of placed) if (dist(at, q.at) < mergeM) merged = true;
			if (!merged) placed.push({ at, radiusM, nozzleM });
		}
	}

	// Every drop is one head's worth of ground gone; say so before the fill
	// gets a chance to make it good, so the plan reads honestly either way.
	// A vertex belongs to two edges and is offered twice, so a spot another
	// piece's walk already filled is not a drop — only an empty one is.
	const said = new Set<string>();
	for (const d of dropped) {
		if (placed.some((h) => dist(d.at, h.at) < d.mergeM)) continue;
		const w = toWorld(frame, d.at);
		const key = `${w[0].toFixed(2)},${w[1].toFixed(2)}`;
		if (said.has(key)) continue;
		said.add(key);
		notes.push(`1 head dropped: keep-out at (${w[0].toFixed(2)}, ${w[1].toFixed(2)})`);
	}

	// Coverage fill: the demand region is the lawn, keep-outs and all, so
	// grass nobody may dig under still has to be reached from outside it.
	//
	// What counts as reached differs by shape, and deliberately. A square lawn
	// asks the question it always asked — is any head's circle over this cell?
	// A curved one asks the harder, truer one: do enough throws OVERLAP here
	// to rain like the lattice does (`SERVED_OVERLAP`)? On a bean with a
	// firepit in the middle those are not the same question — the middle sits
	// exactly one throw from the ring of heads round it, "covered" by a stream
	// that has already died to nothing by the time it arrives.
	const need = curved ? SERVED_OVERLAP : 1;
	const overlap = new Float64Array(reg.demand.length);
	const share = (at: Vec2, radiusM: number, i: number): number => {
		const d = dist(at, cellCenter(reg, i % reg.cols, (i / reg.cols) | 0));
		if (d > radiusM) return 0;
		return curved ? 1 - d / radiusM : 1;
	};
	const markCovered = (at: Vec2, radiusM: number): void => {
		for (let i = 0; i < reg.demand.length; i++) {
			if (!reg.demand[i] || overlap[i] >= need) continue;
			overlap[i] += share(at, radiusM, i);
		}
	};
	for (const h of placed) markCovered(h.at, h.radiusM);

	const strideX = Math.max(1, Math.round(FILL_STRIDE_M / reg.stepX));
	const strideY = Math.max(1, Math.round(FILL_STRIDE_M / reg.stepY));
	for (let guard = 0; guard < 64; guard++) {
		const thirsty: number[] = [];
		for (let i = 0; i < reg.demand.length; i++) {
			if (reg.demand[i] && overlap[i] < need - 1e-9) thirsty.push(i);
		}
		if (thirsty.length === 0) break;

		let bestAt: Vec2 | null = null;
		let bestId = 0;
		let bestGain = 0;
		for (let r = 0; r < reg.rows; r += strideY) {
			for (let c = 0; c < reg.cols; c += strideX) {
				const i = r * reg.cols + c;
				if (!reg.placeable[i]) continue;
				const at = cellCenter(reg, c, r);
				const id = reg.label[i];
				const radiusM = radiusOf[id];
				let tooClose = false;
				for (const h of placed) {
					if (dist(at, h.at) < MERGE_FRACTION * throwOf[id]) {
						tooClose = true;
						break;
					}
				}
				if (tooClose) continue;
				let gain = 0;
				for (const j of thirsty) gain += Math.min(need - overlap[j], share(at, radiusM, j));
				if (gain > bestGain + 1e-9) {
					bestGain = gain;
					bestAt = at;
					bestId = id;
				}
			}
		}
		if (bestAt === null || bestGain === 0) break;
		placed.push({ at: bestAt, radiusM: radiusOf[bestId], nozzleM: nozzleOf[bestId] });
		markCovered(bestAt, radiusOf[bestId]);
	}

	// Stranded is the hard failure — nothing reaches at all — not merely thin.
	let stranded = 0;
	for (let i = 0; i < reg.demand.length; i++) {
		if (reg.demand[i] && overlap[i] < (curved ? 1e-9 : need)) stranded++;
	}
	if (stranded > 0) {
		const areaM2 = stranded * reg.stepX * reg.stepY;
		notes.push(
			`${plot.id}: ${areaM2.toFixed(1)} m² of it is farther than any sprinkler can throw ` +
				`from ground that may be dug, so nothing waters it.`
		);
	}

	const nozzles = [...new Set(nozzleOf.map((n) => n.toFixed(1)))].sort();
	const pieces = `${reg.pieces.length} diggable piece${reg.pieces.length === 1 ? '' : 's'}`;
	notes.push(
		curved
			? `${plot.id}: ${placed.length} heads — the boundary paced out at ` +
					`${Math.max(...radiusOf).toFixed(2)} m steps along the curve and the inside ` +
					`filled to match, across ${pieces}, ${nozzles.join('/')} m nozzles`
			: `${plot.id}: ${placed.length} heads re-fitted around keep-outs across ` +
					`${pieces}, ${nozzles.join('/')} m nozzles`
	);
	return { placed, spacings, notes, tooNarrow: false };
}

// ---------------------------------------------------------------------------
// The rows the lattice stands in
// ---------------------------------------------------------------------------

/**
 * How far off a row's own line a head may stand and still be called part of
 * it, meters: half a swing's reach (components.ts `SWING_PIPE_MAX_M`).
 *
 * A row is one straight pull with risers off it, so the heads on it have to
 * sit inside the flexible tail that closes the last few centimeters — half the
 * swing either side of the line is exactly that, and it is far under any real
 * lattice spacing, so two rows of a lawn are never folded into one. The same
 * number, for the same reason, as trident.ts `BRANCH_COLUMN_TOLERANCE_M`.
 */
export const HEAD_ROW_TOLERANCE_M = SWING_PIPE_MAX_M / 2;

/**
 * The rows a lawn's heads stand in, in order across the lawn — indices into
 * `placed`, each row's own heads in order along it.
 *
 * A lattice is laid in the plot's OWN frame (`frameOf`), so a row is simply a
 * line of constant frame-y and its bearing is the frame's: nothing here
 * clusters positions or fits a line, it reads back the structure the placement
 * pass already worked in. Heads that slid off a keep-out along their row stay
 * on it; one that had to slide across lands in a row of its own, which is the
 * honest answer — a head a stride off the line is not on that pull.
 *
 * A CURVED lawn has none. Its heads are paced out along the boundary's own arc
 * and the inside filled for coverage, and grouping that by frame-y would invent
 * rows nobody laid. Empty, and said so.
 */
function rowsOf(placed: readonly Placed[], curved: boolean): number[][] {
	if (curved || placed.length === 0) return [];
	const order = placed.map((_, i) => i);
	order.sort(
		(a, b) => placed[a].at[1] - placed[b].at[1] || placed[a].at[0] - placed[b].at[0] || a - b
	);
	const rows: number[][] = [];
	let cur: number[] = [];
	for (const i of order) {
		if (
			cur.length > 0 &&
			placed[i].at[1] - placed[cur[cur.length - 1]].at[1] > HEAD_ROW_TOLERANCE_M
		) {
			rows.push(cur);
			cur = [];
		}
		cur.push(i);
	}
	if (cur.length > 0) rows.push(cur);
	// Along the row, so a router reading it walks the heads the way somebody
	// pulling one line down the lawn would.
	for (const row of rows) row.sort((a, b) => placed[a].at[0] - placed[b].at[0] || a - b);
	return rows;
}

/**
 * Where this lawn's heads go: the plain lattice when every one of its points
 * stands on ground that may be dug, and a re-plan against the placement
 * region when it doesn't.
 */
function placeForPlot(
	plot: Plot,
	frame: PlotFrame,
	model: HeadModel,
	yard: Yard
): { placed: Placed[]; spacings: number[]; notes: string[]; tooNarrow: boolean } {
	// A curve is never latticed from its bounding box: walk it.
	if (!isRectilinear(plot.ring)) return replanPlot(plot, frame, model, yard, true);

	const maxNozzleM = Math.max(...model.nozzleRadiiM);
	const { pts, spacings, throwM } = placeInFrame(frame, maxNozzleM);
	const clear = pts.every((p) => isDiggable(toWorld(frame, p), yard));
	if (clear) {
		const { nozzleM, radiusM } = snapNozzle(model, throwM);
		return {
			placed: pts.map((at) => ({ at, radiusM, nozzleM })),
			spacings,
			notes: [
				`${plot.id}: ${pts.length} heads, ${nozzleM.toFixed(1)} m nozzles dialed to ${radiusM.toFixed(2)} m`
			],
			tooNarrow: false
		};
	}
	return replanPlot(plot, frame, model, yard, false);
}

/** Lay out head-to-head sprinklers for every lawn plot in the zone. */
export function layoutSprinklerZone(zone: Hydrozone, yard: Yard): SprinklerLayout {
	const notes: string[] = [];
	const plotById = new Map(yard.plots.map((p) => [p.id, p]));

	const lawns: Plot[] = [];
	for (const id of zone.plotIds) {
		const plot = plotById.get(id);
		if (!plot) {
			notes.push(`skipped ${id}: no such plot in yard`);
			continue;
		}
		if (plot.kind !== 'lawn') {
			notes.push(`skipped ${plot.id}: sprinklers only water lawns (kind: ${plot.kind})`);
			continue;
		}
		lawns.push(plot);
	}

	const frames = new Map(lawns.map((p) => [p.id, frameOf(p.ring)]));
	const zoneShortDimM = lawns.length
		? Math.min(...lawns.map((p) => frames.get(p.id)!.shortDimM))
		: 0;
	const model = pickHeadModel(zoneShortDimM);
	notes.push(
		`model ${model.id} (${model.name}): zone short dimension ${zoneShortDimM.toFixed(2)} m`
	);

	const heads: SprinklerHead[] = [];
	const rows: HeadRow[] = [];
	let spacingM = 0;
	let n = 0;
	let tooNarrowForSpray = false;
	for (const plot of lawns) {
		const frame = frames.get(plot.id)!;
		const {
			placed,
			spacings,
			notes: plotNotes,
			tooNarrow
		} = placeForPlot(plot, frame, model, yard);
		if (tooNarrow) tooNarrowForSpray = true;
		for (const s of spacings) spacingM = Math.max(spacingM, s);
		const probeM = Math.min(MAX_PROBE_M, PROBE_FRACTION * frame.shortDimM);
		const curved = !isRectilinear(plot.ring);
		// The rows, read off the frame the lattice was laid in and carried out
		// on the layout — indices into the ZONE's head list, which is the list
		// every consumer has in hand.
		const base = heads.length;
		for (const row of rowsOf(placed, curved))
			rows.push({ heads: row.map((i) => base + i), bearingDeg: normDeg(frame.thetaDeg) });
		for (const spot of placed) {
			const at = toWorld(frame, spot.at);
			const probesM = curved ? [probeM, ARC_FAR_PROBE_FRACTION * spot.radiusM] : [probeM];
			const { arcStartDeg, arcDeg } = assignArc(at, plot.ring, probesM);
			n++;
			heads.push({
				id: `${zone.id}-h${n}`,
				zoneId: zone.id,
				plotId: plot.id,
				at,
				modelId: model.id,
				radiusM: spot.radiusM,
				arcStartDeg,
				arcDeg,
				flowLpm: (model.fullCircleFlowLpm * (spot.radiusM / model.radiusM) ** 2 * arcDeg) / 360
			});
		}
		for (const note of plotNotes) notes.push(note);
	}

	if (lawns.length > 0 && heads.length === 0) {
		notes.push(
			`No sprinkler in "${zone.id}" can stand on ground that may be dug — either the ` +
				`keep-outs have to move, or this zone needs another way to water.`
		);
	}

	if (rows.length > 0)
		notes.push(
			`${rows.length} head ${rows.length === 1 ? 'row' : 'rows'} carried out on the layout, ` +
				`${rows.map((r) => r.heads.length).join('/')} heads on them — one line through each ` +
				`row is what a hand-drawn plan pulls, and nothing downstream has to guess at them`
		);

	return { zoneId: zone.id, modelId: model.id, heads, rows, spacingM, notes, tooNarrowForSpray };
}
