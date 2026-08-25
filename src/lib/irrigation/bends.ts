/**
 * Bend rules: which direction changes in a materialized `DripSystem` really
 * need a fitting, and which the pipe just sweeps through.
 *
 * A solver cell with two connections that do not face each other is a turn.
 * materialize.ts places a fitting at every one of them, which is right for
 * rigid pipe and wrong for everything else — real materials disagree:
 *
 * - **`mainline`** is rigid. It turns ONLY at a fitting, so every turn keeps
 *   its elbow and a run between two fittings is straight by construction.
 * - **`lateral-19mm`** is the same poly a size up, and behaves the same way:
 *   ten diameters is ≈ 0.19 m, still well inside a solver cell, so a lone turn
 *   in a sprinkler lateral is swept and a staircase still needs its elbows.
 * - **`lateral-13mm`** poly sweeps a gentle corner with no fitting at all: its
 *   minimum bend radius is about ten diameters (≈ 0.14 m), which fits inside a
 *   0.4 m cell with room to spare. One isolated turn is therefore a **swept
 *   bend** — counted, not bought. What poly cannot do is zigzag: two turn
 *   cells back to back that turn OPPOSITE ways (a staircase kink) crush the
 *   tubing, so every turn in such a **kink chain** keeps its elbow and the
 *   system is noted, because the honest fix is a re-route, not a bag of elbows.
 *   Corner after corner the SAME way is not a kink — it is a curve, and a
 *   curve is free: flexible dripline laid round a bend takes no fittings at
 *   all, which is the whole reason a curved bed is worth laying in contour
 *   rows (strips.ts). {@link turnSign} is where that distinction lives.
 * - **`feeder-6mm`** micro tubing and **`drip-tape`** bend freely at this
 *   scale — no fitting, and nothing worth counting either.
 *
 * Tees and crosses are junctions, not direction changes: they are untouched in
 * every class, as are the hillside and end-of-run fittings.
 *
 * This is materialization-side semantics only. The solver still prices kinked
 * elbow pairs (wfc.ts `scoreNetwork`) so it avoids staircases in the first
 * place, and `validateNetwork` is not involved.
 *
 * Units follow types.ts: meters, y-down. Pure and framework-free.
 */
import type { DripEdge, DripPartRef, DripSystem, PipeClass, PipeSegment } from './components';
import { PIPE_CLASSES } from './components';
import { angleOfDeg, normDeg } from './geometry';
import type { TautCorridor } from './taut';
import { corridorAllows } from './taut';
import type { Vec2 } from './types';

/** How a pipe class behaves at a corner. */
export type BendPolicy =
	/** Turns only at a fitting. */
	| 'rigid'
	/** Sweeps an isolated turn on its own, but cannot zigzag. */
	| 'sweepable'
	/** Bends freely at cell scale — nothing to buy, nothing to count. */
	| 'flexible';

/** The bend policy of every pipe class. */
export const PIPE_BEND_POLICY: Readonly<Record<PipeClass, BendPolicy>> = {
	mainline: 'rigid',
	'lateral-19mm': 'sweepable',
	'lateral-13mm': 'sweepable',
	'feeder-6mm': 'flexible',
	'drip-tape': 'flexible'
} as const;

/**
 * Minimum bend radius as a multiple of inside diameter — the ten-diameters
 * rule of thumb poly tubing is specified by.
 */
export const MIN_BEND_DIAMETERS = 10;

/** Tightest corner a pipe class can be swept around without kinking, meters. */
export function minBendRadiusM(cls: PipeClass): number {
	return (MIN_BEND_DIAMETERS * PIPE_CLASSES[cls].innerDiameterMm) / 1000;
}

/** Float slack for the one-cell and radius comparisons, meters. */
const EPS_M = 1e-9;

/**
 * How far a corner has to turn before it counts as a corner at all, degrees.
 *
 * A polyline read off a raster, a contour or a taut pull wobbles by a fraction
 * of a degree from one point to the next, and two of those wobbles pointing
 * opposite ways are not a staircase — they are the same straight-enough run
 * measured twice. Five degrees is well under anything a person would call a
 * bend and well over the noise.
 */
export const KINK_MIN_TURN_DEG = 5;

/**
 * The turns rigid PVC is sold in: **22.5°, 45° and 90°**. There is no such
 * thing as a 31° PVC elbow, so a 31° turn is plumbed as the nearest one that
 * exists — or, when a pair lands closer, as two fittings back to back (the
 * 67.5° that 45 + 22.5 makes is a real thing an installer builds).
 */
export const PVC_FITTING_ANGLES: readonly number[] = [22.5, 45, 90] as const;

/** How a required turn is realized in a class that turns only at fittings. */
export interface SnappedTurn {
	/** The turn actually built, degrees — the fittings' angles added up. */
	deg: number;
	/** The fittings to buy for it, largest first. */
	fittings: number[];
}

/**
 * The nearest turn PVC can actually be plumbed to.
 *
 * One fitting where one is closest, two back to back where a pair is closer,
 * and nothing at all for a deflection under half the smallest fitting — that
 * is a straight run with a rounding error in it, not a corner. Ties go to the
 * FEWER fittings, then to the smaller total, so the answer never depends on
 * the order the candidates were listed in.
 */
export function snapTurnToFittings(turnDeg: number): SnappedTurn {
	const want = Math.abs(turnDeg);
	const candidates: SnappedTurn[] = [{ deg: 0, fittings: [] }];
	for (const a of PVC_FITTING_ANGLES) candidates.push({ deg: a, fittings: [a] });
	for (const a of PVC_FITTING_ANGLES)
		for (const b of PVC_FITTING_ANGLES)
			if (b <= a && a + b <= 180) candidates.push({ deg: a + b, fittings: [a, b] });
	let best = candidates[0];
	let bestGap = Math.abs(want - best.deg);
	for (const c of candidates) {
		const gap = Math.abs(want - c.deg);
		const better =
			gap < bestGap - 1e-9 ||
			(Math.abs(gap - bestGap) <= 1e-9 &&
				(c.fittings.length < best.fittings.length ||
					(c.fittings.length === best.fittings.length && c.deg < best.deg)));
		if (better) {
			best = c;
			bestGap = gap;
		}
	}
	return best;
}

/**
 * WHICH WAY a run turns between two legs: `1` clockwise on screen, `-1`
 * counter-clockwise, `0` for no turn at all (y is down, see types.ts).
 *
 * The sign is what separates a CURVE from a ZIGZAG, and flexible-enough pipe
 * cares about nothing else at cell scale. A staircase alternates — left,
 * right, left — and crushes the tubing between two corners that fight each
 * other. A curve turns the same way corner after corner, which is what poly
 * and tape do for free in a bed that bends; a contour row is nothing but that,
 * corner after corner after corner (see the curved mode in strips.ts).
 */
export function turnSign(inbound: Vec2, outbound: Vec2): number {
	const cross = inbound[0] * outbound[1] - inbound[1] * outbound[0];
	if (cross > EPS_M) return 1;
	if (cross < -EPS_M) return -1;
	return 0;
}

/** How far a direction turns between two legs, degrees in [0, 180]. */
export function turnBetweenDeg(inbound: Vec2, outbound: Vec2): number {
	const d = normDeg(angleOfDeg(outbound) - angleOfDeg(inbound));
	return d > 180 ? 360 - d : d;
}

/**
 * Tangent length a swept corner eats out of each of its legs, meters: the
 * pipe leaves the straight `r * tan(turn / 2)` before the corner and rejoins
 * it the same distance after. A U-turn cannot be swept at any radius, which
 * is what the tangent going to infinity at 180° says.
 */
export function sweepTangentM(cls: PipeClass, turnDeg: number): number {
	const t = Math.abs(turnDeg);
	if (t <= EPS_M) return 0;
	if (t >= 180 - EPS_M) return Infinity;
	return minBendRadiusM(cls) * Math.tan((t * Math.PI) / 360);
}

/**
 * Is there room to sweep this corner? The curve has to start and finish inside
 * the legs it joins, and each leg has its own other end to serve, so the sweep
 * may claim at most HALF of the shorter one.
 *
 * On the grid this is the same call the one-cell rule always made — a 90° turn
 * in 13 mm poly needs 0.14 m of tangent and a 0.4 m leg has 0.2 m to give. On
 * a taut polyline it is the call that generalizes: a 30° sweep costs almost no
 * tangent and a 150° hairpin costs more than any leg can spare.
 */
export function sweepFits(
	cls: PipeClass,
	turnDeg: number,
	legInM: number,
	legOutM: number
): boolean {
	return sweepTangentM(cls, turnDeg) <= Math.min(legInM, legOutM) / 2 + EPS_M;
}

/**
 * Adjust a taut polyline so every turn in it is one rigid pipe can actually be
 * plumbed to, and say which fittings that costs.
 *
 * PVC does not bend, so a 31° deflection is not a 31° corner — it is a 22.5°
 * fitting and the run walked to suit, or two fittings where a pair lands
 * closer. The corner therefore MOVES: the two legs' far ends are fixed (they
 * are the run's junctions, and junctions do not shift), so the vertex slides
 * along its own offset from the chord between them until the deflection is the
 * one the fitting makes. A vertex that would have to leave the corridor to get
 * there stays where it is and keeps the turn it had.
 *
 * A deflection that snaps to nothing at all is a rounding artifact rather than
 * a corner, and the vertex is dropped.
 */
export function snapRigidPolyline(
	points: readonly Vec2[],
	corridor: TautCorridor
): { points: Vec2[]; turns: SnappedTurn[]; keep: number[] } {
	if (points.length < 3) return { points: [...points], turns: [], keep: points.map((_, i) => i) };
	const out: Vec2[] = [points[0]];
	const turns: SnappedTurn[] = [];
	const keep: number[] = [0];
	for (let i = 1; i < points.length - 1; i++) {
		const a = out[out.length - 1];
		const v = points[i];
		const b = points[i + 1];
		const want = snapTurnToFittings(deflectionAt(a, v, b));
		if (want.fittings.length === 0) continue; // straight enough to be straight
		const moved = vertexAtDeflection(a, v, b, want.deg);
		const at =
			moved && corridorAllows(corridor, a, moved) && corridorAllows(corridor, moved, b) ? moved : v;
		out.push(at);
		keep.push(i);
		turns.push(
			at === v
				? snapTurnToFittings(deflectionAt(a, v, b))
				: { deg: want.deg, fittings: want.fittings }
		);
	}
	out.push(points[points.length - 1]);
	keep.push(points.length - 1);
	return { points: out, turns, keep };
}

/** How far the run turns at `v`, degrees in [0, 180]. */
function deflectionAt(a: Vec2, v: Vec2, b: Vec2): number {
	return turnBetweenDeg([v[0] - a[0], v[1] - a[1]], [b[0] - v[0], b[1] - v[1]]);
}

/**
 * Slide `v` along its own offset from the chord `a`–`b` until the run deflects
 * `deg` there. The deflection grows monotonically with the offset — zero on
 * the chord, 180° infinitely far off it — so a bisection lands it exactly, and
 * deterministically. `null` when `v` is already ON the chord and there is no
 * offset direction to slide along.
 */
function vertexAtDeflection(a: Vec2, v: Vec2, b: Vec2, deg: number): Vec2 | null {
	const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	const chord: Vec2 = [b[0] - a[0], b[1] - a[1]];
	const chordLen = Math.hypot(chord[0], chord[1]);
	if (chordLen < EPS_M) return null;
	const unit: Vec2 = [chord[0] / chordLen, chord[1] / chordLen];
	const off: Vec2 = [v[0] - mid[0], v[1] - mid[1]];
	const along = off[0] * unit[0] + off[1] * unit[1];
	const perp: Vec2 = [off[0] - unit[0] * along, off[1] - unit[1] * along];
	const perpLen = Math.hypot(perp[0], perp[1]);
	if (perpLen < EPS_M) return null;
	const dir: Vec2 = [perp[0] / perpLen, perp[1] / perpLen];
	const at = (s: number): Vec2 => [mid[0] + dir[0] * s, mid[1] + dir[1] * s];
	let lo = 0;
	let hi = Math.max(perpLen, chordLen) * 4 + 1;
	while (deflectionAt(a, at(hi), b) < deg && hi < 1e6) hi *= 2;
	for (let step = 0; step < 60; step++) {
		const midS = (lo + hi) / 2;
		if (deflectionAt(a, at(midS), b) < deg) lo = midS;
		else hi = midS;
	}
	return at((lo + hi) / 2);
}

/**
 * Which corners of one taut run the pipe sweeps and which keep a fitting —
 * the same call {@link applyBendRules} makes on the parts list, read off the
 * polyline instead, so a drawing and an invoice can never disagree.
 *
 * Answers one entry per point: `undefined` at the two ends (they are not
 * corners), `'swept'` or `'fitting'` at everything between.
 */
export function classifyTautCorners(
	cls: PipeClass,
	points: readonly Vec2[],
	cellM: number
): Array<'swept' | 'fitting' | undefined> {
	const kinds: Array<'swept' | 'fitting' | undefined> = points.map(() => undefined);
	const policy = PIPE_BEND_POLICY[cls];
	if (points.length < 3) return kinds;
	const legM = (i: number): number =>
		Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);

	const legOf = (i: number): Vec2 => [
		points[i + 1][0] - points[i][0],
		points[i + 1][1] - points[i][1]
	];
	const signAt = (i: number): number => turnSign(legOf(i - 1), legOf(i));

	// A corner sitting a cell or less from the corner before it and turning the
	// OTHER WAY is the staircase kink the parts list keeps elbows for; the chain
	// is named by its most upstream corner so one run reads one way. Two close
	// corners turning the SAME way are a curve, which is the one thing poly and
	// tape do for nothing — see `turnSign`.
	const chainRoot: number[] = [];
	for (let i = 1; i < points.length - 1; i++) {
		const real = (k: number): boolean =>
			deflectionAt(points[k - 1], points[k], points[k + 1]) >= KINK_MIN_TURN_DEG;
		const kinked =
			i > 1 &&
			legM(i - 1) <= cellM + EPS_M &&
			real(i) &&
			real(i - 1) &&
			signAt(i) !== 0 &&
			signAt(i) === -signAt(i - 1);
		chainRoot[i] = kinked ? chainRoot[i - 1] : i;
	}
	const chainSize = new Map<number, number>();
	for (let i = 1; i < points.length - 1; i++)
		chainSize.set(chainRoot[i], (chainSize.get(chainRoot[i]) ?? 0) + 1);

	for (let i = 1; i < points.length - 1; i++) {
		if (policy === 'flexible') {
			kinds[i] = 'swept';
			continue;
		}
		if (policy === 'rigid') {
			kinds[i] = 'fitting';
			continue;
		}
		const turn = deflectionAt(points[i - 1], points[i], points[i + 1]);
		const swept =
			(chainSize.get(chainRoot[i]) ?? 1) === 1 &&
			cellM + EPS_M >= minBendRadiusM(cls) &&
			sweepFits(cls, turn, legM(i - 1), legM(i));
		kinds[i] = swept ? 'swept' : 'fitting';
	}
	return kinds;
}

/** The note a kink chain leaves on the system. */
export function kinkNote(at: Vec2, elbows: number): string {
	return `kinked run near (${at[0].toFixed(2)}, ${at[1].toFixed(2)}) — ${elbows} elbows; consider re-routing`;
}

const refKey = (ref: DripPartRef): string => `${ref.kind}:${ref.id}`;

/**
 * Re-classify a materialized system's turns by the bend rules above.
 *
 * The input is left untouched; the result is a new system where fittings that
 * the pipe can sweep through are gone, their children re-parented onto
 * whatever fed the fitting, `bends` carries the swept count, and every kink
 * chain has added a note.
 *
 * `cellM` is the solver grid's cell size — the distance between two turn cells
 * that sit next to each other, and the room a sweep has to happen in.
 */
export function applyBendRules(system: DripSystem, cellM: number): DripSystem {
	const parentOf = new Map<string, DripPartRef>();
	for (const e of system.edges) parentOf.set(refKey(e.child), e.parent);
	const segmentById = new Map(system.segments.map((s) => [s.id, s]));
	const fittingById = new Map(system.fittings.map((f) => [f.id, f]));
	const elbows = system.fittings.filter((f) => f.kind === 'elbow');

	// The segment feeding an elbow is what decides its class: a fitting is made
	// of the pipe that arrives at it.
	const feedOf = new Map<string, PipeSegment>();
	for (const f of elbows) {
		const up = parentOf.get(refKey({ kind: 'fitting', id: f.id }));
		const seg = up?.kind === 'segment' ? segmentById.get(up.id) : undefined;
		if (seg) feedOf.set(f.id, seg);
	}

	// ...and the pipe leaving it is the other half of the corner. With both in
	// hand the turn is a real angle with real legs rather than an assumed 90°
	// between two cells, which is what lets the same rule read a taut polyline.
	const leaveOf = new Map<string, PipeSegment>();
	for (const e of system.edges) {
		if (e.parent.kind !== 'fitting' || e.child.kind !== 'segment') continue;
		const seg = segmentById.get(e.child.id);
		if (seg && !leaveOf.has(e.parent.id)) leaveOf.set(e.parent.id, seg);
	}

	/** Room to sweep this corner, read off the two legs that meet at it. */
	const hasRoomToSweep = (f: (typeof elbows)[number], feed: PipeSegment): boolean => {
		const out = leaveOf.get(f.id);
		if (!out) return true; // nothing leaves it — fall back to the cell-scale rule alone
		const inbound: Vec2 = [feed.to[0] - feed.from[0], feed.to[1] - feed.from[1]];
		const outbound: Vec2 = [out.to[0] - out.from[0], out.to[1] - out.from[1]];
		return sweepFits(feed.class, turnBetweenDeg(inbound, outbound), feed.lengthM, out.lengthM);
	};

	// -- Kink chains. Two turn cells are connected when the run between them is
	//    a single cell long, so an elbow fed by a one-cell segment that leaves
	//    another elbow of the same class continues that elbow's chain.
	/** Which way a fitting turns, read off the pipe that arrives and leaves. */
	const signOf = (id: string): number => {
		const feed = feedOf.get(id);
		const out = leaveOf.get(id);
		if (!feed || !out) return 0;
		return turnSign(
			[feed.to[0] - feed.from[0], feed.to[1] - feed.from[1]],
			[out.to[0] - out.from[0], out.to[1] - out.from[1]]
		);
	};
	const upstreamElbow = new Map<string, string>();
	for (const f of elbows) {
		const seg = feedOf.get(f.id);
		if (!seg || PIPE_BEND_POLICY[seg.class] !== 'sweepable') continue;
		if (seg.lengthM > cellM + EPS_M) continue;
		const up = parentOf.get(refKey({ kind: 'segment', id: seg.id }));
		if (up?.kind !== 'fitting') continue;
		const parent = fittingById.get(up.id);
		if (parent?.kind !== 'elbow') continue;
		if (feedOf.get(parent.id)?.class !== seg.class) continue;
		// Two corners a cell apart turning the same way are a CURVE, not a
		// staircase — poly and tape sweep that for nothing, which is exactly what
		// a contour row in a curved bed is made of (strips.ts, curved mode).
		const sign = signOf(f.id);
		if (sign === 0 || sign !== -signOf(parent.id)) continue;
		upstreamElbow.set(f.id, parent.id);
	}

	// Each chain is named by its most upstream elbow. Ids are followed with a
	// visited set so a malformed cycle cannot spin here.
	const chainOf = new Map<string, string>();
	for (const f of elbows) {
		let root = f.id;
		const seen = new Set<string>([root]);
		for (
			let up = upstreamElbow.get(root);
			up !== undefined && !seen.has(up);
			up = upstreamElbow.get(root)
		) {
			root = up;
			seen.add(root);
		}
		chainOf.set(f.id, root);
	}
	const chainSize = new Map<string, number>();
	for (const root of chainOf.values()) chainSize.set(root, (chainSize.get(root) ?? 0) + 1);

	// -- Classify. `swept` are the fittings that stop existing.
	const swept = new Set<string>();
	let bends = 0;
	for (const f of elbows) {
		const seg = feedOf.get(f.id);
		if (!seg) continue; // nothing feeds it — leave the fitting alone rather than guess
		const policy = PIPE_BEND_POLICY[seg.class];
		if (policy === 'rigid') continue;
		if (policy === 'flexible') {
			swept.add(f.id);
			continue;
		}
		if ((chainSize.get(chainOf.get(f.id)!) ?? 1) > 1) continue; // a staircase needs real elbows
		if (cellM + EPS_M < minBendRadiusM(seg.class)) continue; // no room to sweep it
		if (!hasRoomToSweep(f, seg)) continue; // the corner is tighter than the legs allow
		swept.add(f.id);
		bends++;
	}

	// -- Notes, in the fittings' own order so two runs read the same.
	const notes = [...system.notes];
	for (const f of system.fittings) {
		const size = chainSize.get(f.id) ?? 0;
		if (f.kind === 'elbow' && chainOf.get(f.id) === f.id && size > 1)
			notes.push(kinkNote(f.at, size));
	}

	// -- Re-parent whatever hung off a swept fitting onto what fed it, so every
	//    device still walks back to the kit.
	const resolve = (ref: DripPartRef): DripPartRef => {
		let at = ref;
		for (let hops = 0; hops <= system.edges.length; hops++) {
			if (at.kind !== 'fitting' || !swept.has(at.id)) return at;
			const up = parentOf.get(refKey(at));
			if (!up) return at;
			at = up;
		}
		return at;
	};
	const edges: DripEdge[] = [];
	for (const e of system.edges) {
		if (e.child.kind === 'fitting' && swept.has(e.child.id)) continue;
		edges.push(
			e.parent.kind === 'fitting' && swept.has(e.parent.id)
				? { child: e.child, parent: resolve(e.parent) }
				: e
		);
	}

	return {
		...system,
		fittings: system.fittings.filter((f) => !swept.has(f.id)),
		edges,
		bends: system.bends + bends,
		notes
	};
}
