/**
 * Drip tape for beds: straight rows off one header, the way a farm lays it.
 *
 * The banded WFC solver is the right tool for a shape nobody planted in rows —
 * it wanders a bed cell by cell and finds a tree. A raised bed is the opposite
 * problem: the rows are already decided by the bed's own long axis, and what
 * you want from the solver is only the supply line that reaches the header.
 * So this module owns the inside of the bed and `buildDripInput` (wfc.ts) hands
 * it exactly one required cell to deliver water to.
 *
 * The layout is pure geometry — no sampling, no restarts, no `Math.random`:
 * - rows run parallel to the bed's long axis, evenly spread across its width,
 *   inset half a pitch from each long edge so the outer rows are not on the
 *   very lip of the bed;
 * - every row is inset half an emitter spacing from each short edge, so the
 *   first and last outlet sit inside the soil rather than over the end board;
 * - one header runs across the rows at the short edge nearest the tap, and
 *   every row closes with a flush end at its far end (NRCS CPS 441 requires a
 *   flush end or flush manifold on every drip lateral);
 * - where the bed says where its plants are (T-020-01), an outlet within half
 *   an emitter spacing of a plant slides onto it — the dripper goes at the
 *   plant, and the outlets in open mulch between plants stay evenly spread.
 *   The rows themselves do not move: a row is laid down the bed's axis, and
 *   the plants only decide where along it the water comes out.
 *
 * Units follow types.ts: meters, y-down, degrees clockwise-on-screen from +x,
 * device flow in liters/hour. Pure and framework-free — no DOM, no Svelte.
 */
import type {
	ControlZoneKit,
	DripEdge,
	DripPartRef,
	DripSystem,
	Fitting,
	PipeSegment,
	PlacedDevice
} from './components';
import { TAPE_SPEC, controlZoneKit } from './components';
import type { Hydrozone, Plant, Plot, Ring, SoilTexture, Vec2, Yard } from './types';
import { add, dist, longestEdgeAngleDeg, mul, sub, dirOfDeg } from './geometry';
import { plantsOf, snapRowToPlants } from './plants';
import { KIT_NODE_ID } from './materialize';

/**
 * Nominal spacing between tape rows across a bed, meters, by soil.
 *
 * Tighter in sand because water there moves DOWN, not sideways: a sandy bed
 * wetted from 0.6 m apart is watered in stripes with dry soil between them.
 * Clay spreads laterally and can carry the wider pitch. Same reasoning (and
 * the same ordering) as `EMITTER_SPACING_M` in catalog.ts and the soil spread
 * figures in docs/knowledge/irrigation-numbers.md ("Soil buckets": basic
 * intake fine sand 0.50–0.75 in/hr against clay 0.10–0.20 in/hr).
 */
export const TAPE_ROW_SPACING_M: Readonly<Record<SoilTexture, number>> = Object.freeze({
	sand: 0.3,
	loam: 0.45,
	clay: 0.6
});

/**
 * How far a row's first and last outlet sit in from the bed's short edges,
 * meters — half an emitter spacing, so outlets are spread evenly end to end.
 */
export const TAPE_END_INSET_M = TAPE_SPEC.emitterSpacingM / 2;

/** Slack on the floor-divide that counts outlets, so 17.7 / 0.3 is 59 and not 58. */
const COUNT_EPS = 1e-9;

/** One run of tape: from its header take-off to its flush end. */
export interface TapeRow {
	/** Position across the bed, 0 = the row nearest the first long edge. */
	index: number;
	/** Header end — where this row takes water off the header. */
	start: Vec2;
	/** Far end — where this row's flush-end fitting sits. */
	end: Vec2;
	/** Run length of this row, meters. */
	lengthM: number;
	/** Outlets on this row, at `TAPE_SPEC.emitterSpacingM` starting at `start`. */
	emitterCount: number;
}

/** The header the rows hang off: one run across the short edge nearest the tap. */
export interface TapeHeader {
	/** The end at the first row (index 0). */
	from: Vec2;
	/** The end at the last row. */
	to: Vec2;
	lengthM: number;
}

/** A bed laid out in tape: the rows, the header, and the parts to buy. */
export interface TapeLayout {
	zoneId: string;
	plotId: string;
	rows: TapeRow[];
	header: TapeHeader;
	/** Actual cross pitch between rows, meters (`widthM / rows.length`). */
	rowSpacingM: number;
	/** Run length of one row, meters — every row is the same length. */
	rowLengthM: number;
	/** Every row's run added up, meters (header not included). */
	totalRunM: number;
	/** Outlets across the whole bed. */
	emitterCount: number;
	/** The control zone this bed hangs off: tape regulator + tape-grade filter. */
	kit: ControlZoneKit;
	/** The same layout as parts and a feed tree — what BOM and flow code read. */
	system: DripSystem;
	notes: string[];
}

/**
 * The bed's long axis and the box around it, in that axis's frame.
 * `u` runs along the bed, `v` across it; both are unit vectors.
 */
interface BedFrame {
	u: Vec2;
	v: Vec2;
	origin: Vec2;
	lengthM: number;
	widthM: number;
}

const project = (p: Vec2, axis: Vec2): number => p[0] * axis[0] + p[1] * axis[1];

/** Oriented box of a bed ring, long axis first. */
function bedFrame(ring: Ring): BedFrame {
	const deg = longestEdgeAngleDeg(ring);
	let u = dirOfDeg(deg);
	let v: Vec2 = [-u[1], u[0]];

	const span = (axis: Vec2): { min: number; max: number } => {
		let min = Infinity,
			max = -Infinity;
		for (const p of ring) {
			const t = project(p, axis);
			if (t < min) min = t;
			if (t > max) max = t;
		}
		return { min, max };
	};

	let alongSpan = span(u);
	let acrossSpan = span(v);
	// `longestEdgeAngleDeg` follows the longest EDGE, which on a ragged ring is
	// not always the longest DIMENSION. Rows go the long way either way.
	if (acrossSpan.max - acrossSpan.min > alongSpan.max - alongSpan.min) {
		[u, v] = [v, [-v[1], v[0]] as Vec2];
		[alongSpan, acrossSpan] = [span(u), span(v)];
	}

	return {
		u,
		v,
		origin: add(mul(u, alongSpan.min), mul(v, acrossSpan.min)),
		lengthM: alongSpan.max - alongSpan.min,
		widthM: acrossSpan.max - acrossSpan.min
	};
}

/** A point of the bed's frame back in plan coordinates. */
const atUV = (f: BedFrame, alongM: number, acrossM: number): Vec2 =>
	add(f.origin, add(mul(f.u, alongM), mul(f.v, acrossM)));

/**
 * Where the header meets the bed: the midpoint of whichever short edge is
 * nearest the tap. This is the one point the WFC solver has to reach, so
 * `buildDripInput` reads it too — keep them agreeing by calling this.
 */
export function tapeHeaderAnchor(plot: Plot, yard: Yard): Vec2 {
	const f = bedFrame(plot.ring);
	const near = atUV(f, 0, f.widthM / 2);
	const far = atUV(f, f.lengthM, f.widthM / 2);
	return dist(near, yard.poc) <= dist(far, yard.poc) ? near : far;
}

/**
 * Lay tape in a bed plot: rows down its long axis off a header at the tap end.
 *
 * Works on any bed-shaped plot; callers gate on `raisedCm` — a bed at grade
 * still goes through the WFC solver, which is what the whole prototype is for.
 *
 * A row longer than `TAPE_SPEC.maxRunM` **throws**. Splitting it silently would
 * put a second feed point somewhere in the middle of a bed nobody plumbed for,
 * and the real fix — a mid-bed header, or two zones — is a decision above a
 * layout engine's pay grade. Better to say so than to invent plumbing.
 */
export function layoutTape(plot: Plot, zone: Hydrozone, yard: Yard): TapeLayout {
	if (plot.kind !== 'bed') throw new Error(`layoutTape: ${plot.id} is a ${plot.kind}, not a bed`);

	const f = bedFrame(plot.ring);
	const nominal = TAPE_ROW_SPACING_M[yard.soil];
	const rowCount = Math.max(1, Math.round(f.widthM / nominal));
	const rowSpacingM = f.widthM / rowCount;

	const rowLengthM = f.lengthM - 2 * TAPE_END_INSET_M;
	if (rowLengthM <= 0) {
		throw new Error(
			`layoutTape: ${plot.id} is ${f.lengthM.toFixed(2)} m long — too short to hold a row`
		);
	}
	if (rowLengthM > TAPE_SPEC.maxRunM) {
		throw new Error(
			`layoutTape: ${plot.id} needs a ${rowLengthM.toFixed(1)} m row, past tape's ` +
				`${TAPE_SPEC.maxRunM} m limit — feed it from a mid-bed header or split the bed into two zones`
		);
	}

	// Which short edge the header sits on: the one whose midpoint is nearest
	// the tap. `headStart`/`headEnd` are that edge's inset row ends.
	const anchor = tapeHeaderAnchor(plot, yard);
	const nearIsHeader = dist(atUV(f, 0, f.widthM / 2), anchor) < 1e-9;
	const startAlong = nearIsHeader ? TAPE_END_INSET_M : f.lengthM - TAPE_END_INSET_M;
	const endAlong = nearIsHeader ? f.lengthM - TAPE_END_INSET_M : TAPE_END_INSET_M;

	const emittersPerRow = Math.floor(rowLengthM / TAPE_SPEC.emitterSpacingM + COUNT_EPS) + 1;

	const rows: TapeRow[] = [];
	for (let i = 0; i < rowCount; i++) {
		const across = (i + 0.5) * rowSpacingM;
		rows.push({
			index: i,
			start: atUV(f, startAlong, across),
			end: atUV(f, endAlong, across),
			lengthM: rowLengthM,
			emitterCount: emittersPerRow
		});
	}

	const header: TapeHeader = {
		from: rows[0].start,
		to: rows[rows.length - 1].start,
		lengthM: dist(rows[0].start, rows[rows.length - 1].start)
	};

	const kit = controlZoneKit('tape');
	const emitterCount = emittersPerRow * rowCount;
	const notes = [
		`${rowCount} rows at ${rowSpacingM.toFixed(2)} m across ${plot.name} ` +
			`(${yard.soil} wants about ${nominal} m)`
	];

	const plants = plantsOf(plot);
	if (plants.length > 0) {
		notes.push(
			`${plants.length} plants in ${plot.name}: an outlet within ` +
				`${(TAPE_SPEC.emitterSpacingM / 2).toFixed(2)} m of one is laid at the plant`
		);
	}

	return {
		zoneId: zone.id,
		plotId: plot.id,
		rows,
		header,
		rowSpacingM,
		rowLengthM,
		totalRunM: rowLengthM * rowCount,
		emitterCount,
		kit,
		system: tapeSystem(zone.id, kit, rows, header, notes, plants),
		notes
	};
}

/**
 * The layout as a `DripSystem`: kit → header → (tee/elbow per row) → row tape →
 * flush end, with every outlet hung off the row that feeds it. Ids follow
 * materialize.ts's shape (`seg-N`, `fit-N`, `dev-N`) so the two kinds of zone
 * read the same downstream.
 */
function tapeSystem(
	zoneId: string,
	kit: ControlZoneKit,
	rows: TapeRow[],
	header: TapeHeader,
	notes: string[],
	plants: readonly Plant[] = []
): DripSystem {
	const segments: PipeSegment[] = [];
	const fittings: Fitting[] = [];
	const devices: PlacedDevice[] = [];
	const edges: DripEdge[] = [];

	const kitRef: DripPartRef = { kind: 'kit', id: KIT_NODE_ID };
	const addSegment = (
		cls: PipeSegment['class'],
		from: Vec2,
		to: Vec2,
		lengthM: number,
		parent: DripPartRef
	): DripPartRef => {
		const ref: DripPartRef = { kind: 'segment', id: `seg-${segments.length + 1}` };
		segments.push({ id: ref.id, class: cls, from, to, lengthM });
		edges.push({ child: ref, parent });
		return ref;
	};
	const addFitting = (kind: Fitting['kind'], at: Vec2, parent: DripPartRef): DripPartRef => {
		const ref: DripPartRef = { kind: 'fitting', id: `fit-${fittings.length + 1}` };
		fittings.push({ id: ref.id, kind, at });
		edges.push({ child: ref, parent });
		return ref;
	};

	// The header is whatever pipe the kit's header stage says it is.
	const headerStage = kit.components.find((c) => c.stage === 'header');
	const headerPipe = headerStage?.stage === 'header' ? headerStage.pipe : 'lateral-13mm';

	// One header run across the rows. A single-row bed has no header to speak
	// of, so its row hangs straight off the kit.
	const headerRef =
		rows.length > 1
			? addSegment(headerPipe, header.from, header.to, header.lengthM, kitRef)
			: kitRef;

	for (const row of rows) {
		// The take-off: the header ends turn a corner, the ones between split.
		const feed =
			rows.length > 1
				? addFitting(
						row.index === 0 || row.index === rows.length - 1 ? 'elbow' : 'tee',
						row.start,
						headerRef
					)
				: kitRef;
		const rowRef = addSegment('drip-tape', row.start, row.end, row.lengthM, feed);
		addFitting('flush-end', row.end, rowRef);

		const step = mul(sub(row.end, row.start), 1 / Math.max(1, row.lengthM));
		const even: Vec2[] = [];
		for (let k = 0; k < row.emitterCount; k++) {
			even.push(add(row.start, mul(step, k * TAPE_SPEC.emitterSpacingM)));
		}
		// Rows meet plants: an outlet nearly at a plant is an outlet FOR that
		// plant, so it slides onto it. An unplanted bed hands back the same
		// evenly spaced list it came in with.
		for (const at of snapRowToPlants(even, plants, TAPE_SPEC.emitterSpacingM)) {
			const ref: DripPartRef = { kind: 'device', id: `dev-${devices.length + 1}` };
			devices.push({ id: ref.id, kind: 'inline-tape', at, flowLph: TAPE_SPEC.emitterLph });
			edges.push({ child: ref, parent: rowRef });
		}
	}

	// Tape rows are laid straight off the header, so there is no turn here for
	// the bend rules to sweep.
	return { zoneId, kit, segments, fittings, bends: 0, devices, edges, notes: [...notes] };
}

/** Every outlet position in a layout, in row then along-row order. */
export function tapeEmitterPoints(layout: TapeLayout): Vec2[] {
	return layout.system.devices.map((d) => d.at);
}
