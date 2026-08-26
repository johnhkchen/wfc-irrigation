/**
 * How pipe is drawn, so the plan reads like the materials themselves instead of
 * an abstract graph: an installer glances at a line and knows what it is.
 *
 * Two rules hold the vocabulary together:
 * - **Width is data.** A class's stroke width is its nominal outside diameter
 *   times one legibility constant, `PIPE_RENDER_SCALE` — meters of viewBox per
 *   meter of pipe. Change the constant and every class rescales together, so a
 *   25 mm mainline never stops being twice a 13 mm lateral.
 * - **Shape carries the meaning, never hue.** Poly is a solid round-capped
 *   black line, PVC is an off-white core inside a thin ink casing, buried runs
 *   are dashed (the standard drafting mark), tape is a flat band with a tick at
 *   every outlet, a feeder is a thin warm-gray hair. All of it survives
 *   grayscale, which is what a printed page is. Zone identity lives on the
 *   emitters, head wedges and run tags — not on the pipe.
 *
 * Colors are b28-clay token references, so this module hands back strings a
 * `stroke=` attribute takes directly. Everything else here is geometry.
 *
 * Units follow types.ts: meters, plan-local, y down; angles in degrees,
 * clockwise on screen from +x. Pure and framework-free — no DOM, no
 * `Math.random`.
 */
import type { PipeClass } from './components';
import { PIPE_CLASS_ORDER, TAPE_EMITTER_SPACING_M } from './components';
import type { Vec2 } from './types';

// ---------------------------------------------------------------------------
// Width is data
// ---------------------------------------------------------------------------

/**
 * The one legibility constant: meters of viewBox per meter of pipe. Pipe drawn
 * at true size would be invisible at yard scale (a 13 mm lateral is 0.013 m
 * wide), so every class is drawn 5× its real width — and every class by the
 * *same* 5, which is what keeps the classes proportional to each other.
 */
export const PIPE_RENDER_SCALE = 5;

/**
 * Nominal outside diameter per class, millimeters — the number on the label at
 * the store, which is what the eye is being asked to compare. (The hydraulic
 * *inside* diameters live in `PIPE_CLASSES`; those are for flow math, not for
 * how thick a line looks.) Drip tape's 16 mm is its lay-flat width.
 */
export const PIPE_NOMINAL_OD_MM: Readonly<Record<PipeClass, number>> = {
	mainline: 25,
	'lateral-19mm': 19,
	'lateral-13mm': 13,
	'feeder-6mm': 6,
	'drip-tape': 16
} as const;

/** Rounded to the micrometer — enough for path data, free of float dust. */
const round6 = (n: number): number => Number(n.toFixed(6));

/**
 * Drawn width of a pipe class, in plan meters: nominal OD × the legibility
 * scale. `scale` is only ever passed by tests that check the classes rescale
 * together; drawing code takes the default.
 */
export function pipeWidthM(cls: PipeClass, scale: number = PIPE_RENDER_SCALE): number {
	const od = PIPE_NOMINAL_OD_MM[cls];
	if (od === undefined) throw new Error(`unknown pipe class: ${cls}`);
	return round6((od / 1000) * scale);
}

// ---------------------------------------------------------------------------
// Material linework
// ---------------------------------------------------------------------------

/** What the pipe is made of — it decides how the line is drawn. */
export type PipeMaterial = 'poly' | 'pvc' | 'tape';

/** Ink, off-white and warm gray: the three colors any pipe is ever drawn in. */
const INK = 'var(--clay-ink)';
const OFF_WHITE = 'var(--clay-surface-raised)';
const WARM_GRAY = 'var(--clay-ink-soft)';

/**
 * The dash a buried run wears, `[dash, gap]` in plan meters — the drafting
 * convention for "this is under the ground". Long enough to read as dashes at
 * yard scale, short enough that a 2 m run still shows two of them.
 */
export const BURIED_DASH_M: readonly [number, number] = [0.6, 0.3] as const;

/** How thick the ink casing around a PVC core is, per side, in plan meters. */
export const PIPE_CASING_M = 0.018;

/** How far a tape outlet's tick reaches past each side of the band, meters. */
export const TAPE_TICK_HALF_M = 0.075;

/** Everything needed to draw one pipe class, and the words to name it by. */
export interface PipeLinework {
	cls: PipeClass;
	material: PipeMaterial;
	/** True where the run is under the ground — and therefore drawn dashed. */
	buried: boolean;
	/** Overall drawn width, plan meters (`pipeWidthM`). */
	widthM: number;
	/** Color of the line itself. */
	stroke: string;
	/**
	 * Ink casing drawn under the core, for pipe whose body is not ink — the
	 * white PVC. Its width is the class's full width; the core sits inside it.
	 */
	casingStroke?: string;
	/** `stroke-dasharray` in plan meters, absent where the line is solid. */
	dashArray?: string;
	/** `stroke-linecap` — round poly, flat tape and PVC. */
	cap: 'round' | 'butt';
	/** Spacing of the outlet ticks along the band, meters. Tape only. */
	tickSpacingM?: number;
	/** The class in the words the parts list buys it by: "13 mm poly". */
	label: string;
	/** Where it lies, in plain words: "on the surface", "buried (dashed)". */
	where: string;
}

const dash = ([on, off]: readonly [number, number]): string => `${on} ${off}`;

/**
 * The vocabulary, one entry per class:
 * - `mainline` — 25 mm PVC, white pipe: off-white core in a thin ink casing,
 *   dashed because a mainline is buried by definition.
 * - `lateral-19mm` — 19 mm poly, the pipe from a valve out to its sprinklers:
 *   the same round-capped ink line as the drip lateral, drawn thicker because
 *   it is thicker, and dashed because a sprinkler lateral is trenched in.
 * - `lateral-13mm` — 13 mm poly, black pipe on the surface: a solid,
 *   round-capped ink line (round because poly sweeps its corners).
 * - `feeder-6mm` — the ¼″ stub out to a dripper: a thin warm-gray hair, too
 *   slight to compete with the run it hangs off.
 * - `drip-tape` — 16 mm lay-flat tape: a flat band, butt-capped, with a tick
 *   at every outlet so the 0.3 m spacing is visible rather than asserted.
 */
export const PIPE_LINEWORK: Readonly<Record<PipeClass, PipeLinework>> = {
	mainline: {
		cls: 'mainline',
		material: 'pvc',
		buried: true,
		widthM: pipeWidthM('mainline'),
		stroke: OFF_WHITE,
		casingStroke: INK,
		dashArray: dash(BURIED_DASH_M),
		cap: 'butt',
		label: '25 mm PVC',
		where: 'buried (dashed)'
	},
	'lateral-19mm': {
		cls: 'lateral-19mm',
		material: 'poly',
		buried: true,
		widthM: pipeWidthM('lateral-19mm'),
		stroke: INK,
		dashArray: dash(BURIED_DASH_M),
		cap: 'round',
		label: '19 mm poly',
		where: 'buried (dashed)'
	},
	'lateral-13mm': {
		cls: 'lateral-13mm',
		material: 'poly',
		buried: false,
		widthM: pipeWidthM('lateral-13mm'),
		stroke: INK,
		cap: 'round',
		label: '13 mm poly',
		where: 'on the surface'
	},
	'feeder-6mm': {
		cls: 'feeder-6mm',
		material: 'poly',
		buried: false,
		widthM: pipeWidthM('feeder-6mm'),
		stroke: WARM_GRAY,
		cap: 'round',
		label: '6 mm feeder',
		where: 'on the surface'
	},
	'drip-tape': {
		cls: 'drip-tape',
		material: 'tape',
		buried: false,
		widthM: pipeWidthM('drip-tape'),
		stroke: INK,
		cap: 'butt',
		tickSpacingM: TAPE_EMITTER_SPACING_M,
		label: '16 mm drip tape',
		where: 'on the surface'
	}
} as const;

/** Look up a class's linework, loudly. */
export function pipeLinework(cls: PipeClass): PipeLinework {
	const line = PIPE_LINEWORK[cls];
	if (!line) throw new Error(`unknown pipe class: ${cls}`);
	return line;
}

/** Width of the off-white core inside a casing — never below a hairline. */
export function pipeCoreWidthM(cls: PipeClass): number {
	return round6(Math.max(0.01, pipeWidthM(cls) - 2 * PIPE_CASING_M));
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/**
 * What a run is, named the way the parts list prints it:
 * `"13 mm poly — 6.2 m run"`. This is the string the plan puts under the
 * pointer, so hovering a line answers the same question the invoice does.
 */
export function pipeRunLabel(cls: PipeClass, lengthM: number): string {
	return `${pipeLinework(cls).label} — ${lengthM.toFixed(1)} m run`;
}

/** One legend row: a line sample, and the plain words for what it is. */
export interface PipeLegendRow {
	cls: PipeClass;
	/** "13 mm poly, on the surface" — label and where, in one breath. */
	words: string;
}

/**
 * The "what the lines are" row, in the same coarsest-to-finest order the pipe
 * classes are declared in.
 */
export const PIPE_LEGEND_ROWS: readonly PipeLegendRow[] = PIPE_CLASS_ORDER.map((cls) => ({
	cls,
	words: `${PIPE_LINEWORK[cls].label}, ${PIPE_LINEWORK[cls].where}`
}));

// ---------------------------------------------------------------------------
// The hose
// ---------------------------------------------------------------------------

/**
 * How wide a garden hose is drawn, plan meters: a ¾″ hose is about 25 mm
 * across the outside — the same as the mainline — but it is drawn at HALF the
 * legibility scale every pipe class shares.
 *
 * That is the whole point of the mark. A hose is not pipe: it lies on top of
 * the ground, it is coiled up again after the watering, and nothing about the
 * plan depends on where it happens to lie today. A line as heavy as the
 * mainline would read as infrastructure. This one reads as something somebody
 * unrolled.
 */
export const HOSE_WIDTH_M = round6((25 / 1000) * (PIPE_RENDER_SCALE / 2));

/**
 * The dots a hose run wears, `[dot, gap]` in plan meters.
 *
 * Buried pipe is DASHED — the drafting convention this plan already uses
 * ({@link BURIED_DASH_M}) — so the hose must not be, or the two read as the
 * same kind of thing seen at different scales. Dots at a round cap are the
 * ordinary drafting mark for a line that is there but not built in, and at
 * 0.12 m on 0.24 m a 3 m run shows a dozen of them.
 */
export const HOSE_DOT_M: readonly [number, number] = [0.12, 0.24] as const;

/**
 * How a hose run is drawn: a light, warm-gray, round-capped dotted line, half
 * the weight of the mainline it is emphatically not.
 *
 * Warm gray rather than ink for the same reason it is thin — it must not
 * compete with a single meter of the pipe that IS being built. Shape carries
 * the meaning here as everywhere: this survives grayscale, because it never
 * used color to say anything.
 */
export const HOSE_LINEWORK = Object.freeze({
	widthM: HOSE_WIDTH_M,
	stroke: WARM_GRAY,
	dashArray: `${HOSE_DOT_M[0]} ${HOSE_DOT_M[1]}`,
	cap: 'round' as const,
	label: 'hose run',
	where: 'not buried'
});

/** What the legend calls a hose run — the one string the plan and the key share. */
export const HOSE_LEGEND_WORDS = `${HOSE_LINEWORK.label} — ${HOSE_LINEWORK.where}`;

/**
 * What the legend calls a permanent overland drip supply line (hose.ts
 * `'no-tap-overland'`). Same dotted mark as the hose — both lie on top of the
 * ground — but the words must not promise a hose that is not there.
 */
export const OVERLAND_DRIP_LEGEND_WORDS = 'drip line on grade — not buried';

/** Path data for a hose run: the polyline it walks, corner to corner. */
export function hosePath(points: readonly Vec2[]): string {
	if (points.length === 0) return '';
	const [first, ...rest] = points;
	return [
		`M ${round6(first[0])} ${round6(first[1])}`,
		...rest.map((p) => `L ${round6(p[0])} ${round6(p[1])}`)
	].join(' ');
}

// ---------------------------------------------------------------------------
// Geometry the linework needs
// ---------------------------------------------------------------------------

/** Path data for one straight segment. */
export function segmentPath(from: Vec2, to: Vec2): string {
	return `M ${round6(from[0])} ${round6(from[1])} L ${round6(to[0])} ${round6(to[1])}`;
}

/** How long a run is, meters: the polyline through its points, corners and all. */
export function polylineLengthM(points: readonly Vec2[]): number {
	let total = 0;
	for (let i = 1; i < points.length; i++) {
		total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
	}
	return total;
}

/** Slack on the floor-divide that counts ticks, so 3 / 0.3 is 10 and not 9. */
const COUNT_EPS = 1e-9;

/**
 * Tick marks across a run of tape, one per outlet: starting at `from` and
 * stepping `spacingM` along the run, each tick a short segment square across
 * the band. Matches tape.ts's own outlet placement, so the drawn ticks land
 * where the emitters really are.
 */
export function tapeTicks(
	from: Vec2,
	to: Vec2,
	spacingM: number = TAPE_EMITTER_SPACING_M,
	halfM: number = TAPE_TICK_HALF_M
): Array<[Vec2, Vec2]> {
	const dx = to[0] - from[0];
	const dy = to[1] - from[1];
	const len = Math.hypot(dx, dy);
	if (len === 0 || spacingM <= 0) return [];
	const ux = dx / len;
	const uy = dy / len;
	// Square across the run: the perpendicular of (ux, uy) with y down.
	const px = -uy * halfM;
	const py = ux * halfM;
	const count = Math.floor(len / spacingM + COUNT_EPS) + 1;
	const ticks: Array<[Vec2, Vec2]> = [];
	for (let i = 0; i < count; i++) {
		const cx = from[0] + ux * spacingM * i;
		const cy = from[1] + uy * spacingM * i;
		ticks.push([
			[round6(cx - px), round6(cy - py)],
			[round6(cx + px), round6(cy + py)]
		]);
	}
	return ticks;
}

// ---------------------------------------------------------------------------
// Sprinkler heads
// ---------------------------------------------------------------------------

/** Radius of a head's pop-up body on the plan, meters. */
export const HEAD_BODY_R_M = 0.16;

/** How far the nozzle tick reaches out of that body, meters. */
export const HEAD_NOZZLE_M = 0.3;

/**
 * Where a head's nozzle tick ends: out of the body along the middle of the arc
 * it throws (`arcStartDeg + arcDeg / 2`), so the glyph points the way the water
 * goes. A full circle has no middle worth pointing at — the caller draws the
 * body alone.
 */
export function headNozzleEnd(
	at: Vec2,
	arcStartDeg: number,
	arcDeg: number,
	reachM: number = HEAD_NOZZLE_M
): Vec2 {
	const rad = ((arcStartDeg + arcDeg / 2) * Math.PI) / 180;
	return [round6(at[0] + Math.cos(rad) * reachM), round6(at[1] + Math.sin(rad) * reachM)];
}
