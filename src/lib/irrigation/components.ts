/**
 * The component-first hardware vocabulary for drip planning: what pipe classes
 * exist, what fittings join them, what devices put water on the ground, where
 * the water comes in, and what sits between the tap and the first lateral.
 *
 * Numbers come from docs/knowledge/irrigation-numbers.md (extension guidance +
 * manufacturer spec sheets) and are rounded planning figures in the same spirit
 * as catalog.ts — this is a layout tool, not a hydraulic calculator.
 *
 * Units follow types.ts: meters, y-down, pressure in kPa, pipe flow and device
 * flow in liters/hour (Lph), supply flow in liters/minute (Lpm).
 */
import type { Vec2 } from './types';

// ---------------------------------------------------------------------------
// Drip tape — the one spec every tape number in this file is read from
// ---------------------------------------------------------------------------

/** What a run of drip tape is, hydraulically. All fields are planning figures. */
export interface TapeSpec {
	/** Spacing between outlets along the tape, meters. */
	emitterSpacingM: number;
	/** Discharge of one outlet at `nominalKPa`, liters/hour. */
	emitterLph: number;
	/** Lowest working pressure, kilopascals. */
	minKPa: number;
	/** Nominal working pressure the tape is quoted at, kilopascals. */
	nominalKPa: number;
	/** Highest working pressure, kilopascals. */
	maxKPa: number;
	/** Longest single run off one feed point, meters. */
	maxRunM: number;
	/** Finest filtration that still counts as enough, mesh number. */
	filterMeshMin: number;
	/** Filtration ceiling worth specifying, mesh number. */
	filterMeshMax: number;
}

/**
 * The drip-tape spec, single source of truth for every tape number in this
 * module — the `drip-tape` pipe class, the `inline-tape` device curve, the
 * tape regulator and the default filter all read from it, so the numbers
 * cannot drift apart. All from docs/knowledge/irrigation-numbers.md
 * ("Drip / tape"):
 * - `emitterSpacingM: 0.3` — 12″ default (range 8–16″). (Penn State; Rivulis T-Tape)
 * - `emitterLph: 2.2` — the ≈ 0.34 gpm/100 ft class at 12″ spacing.
 * - `minKPa: 28` / `nominalKPa: 55` / `maxKPa: 103` — 4 / 8 / 15 psi. A preset
 *   regulator is **mandatory**: tape deforms from ~30 psi. (Rivulis; Penn State)
 * - `maxRunM: 150` — simplified from the 90% EU table (490–595 ft at 12″
 *   spacing, rule of thumb 300–600 ft) to one round planning number.
 * - `filterMeshMin: 150` / `filterMeshMax: 200` — 150–200 mesh filtration is
 *   required for tape. (Rivulis; NRCS CPS 441)
 *
 * T-001-01's `drip-tape` and `inline-tape` entries already carried these
 * values; nothing needed correcting, they are now read from here instead of
 * being written out a second time.
 */
export const TAPE_SPEC: Readonly<TapeSpec> = Object.freeze({
	emitterSpacingM: 0.3,
	emitterLph: 2.2,
	minKPa: 28,
	nominalKPa: 55,
	maxKPa: 103,
	maxRunM: 150,
	filterMeshMin: 150,
	filterMeshMax: 200
});

// ---------------------------------------------------------------------------
// Pipe
// ---------------------------------------------------------------------------

/**
 * The five pipe classes a system is built from, coarsest to finest: the buried
 * poly mainline, the ¾″ poly sprinkler lateral, the ½″ poly drip lateral, the
 * ¼″ micro feeder that jumps off it, and inline drip tape for row planting.
 */
export type PipeClass = 'mainline' | 'lateral-19mm' | 'lateral-13mm' | 'feeder-6mm' | 'drip-tape';

/**
 * Which side of the regulator a pipe class lives on.
 *
 * `pressurized` is everything upstream of a control-zone kit: line pressure
 * straight off the tap, hundreds of kPa, pipe rated to hold it. `low` is
 * everything downstream: drip tubing and tape, working at 55–170 kPa and
 * deforming somewhere above 200. The two are not interchangeable and the
 * junction between them is not a fitting — it is the kit (valve, filter,
 * regulator, adapter), which is why `pressure.ts` insists a path crosses from
 * one to the other exactly once and only there.
 */
export type PressureDomain = 'pressurized' | 'low';

/** Hydraulic envelope of one pipe class. */
export interface PipeSpec {
	/** Inside diameter, millimeters — the dimension Hazen-Williams wants. */
	innerDiameterMm: number;
	/** Most flow this class should ever carry, liters/hour. */
	maxFlowLph: number;
	/** Longest single run off one feed point, meters. */
	maxRunM: number;
	/** Hazen-Williams roughness coefficient C. */
	hazenWilliamsC: number;
	/** Which side of the regulator this class belongs on. */
	pressureDomain: PressureDomain;
}

/**
 * Pipe specs, all polyethylene (Hazen-Williams **C = 140**; irrigation-numbers.md
 * "Hydraulics"). Caps:
 * - `mainline` — 1″ poly, Hunter chart cap 13 GPM ≈ 2950 Lph; run kept to 100 m
 *   so meter-side loss stays inside the ≤10%-of-static budget (Rain Bird Step 4).
 * - `lateral-19mm` — ¾″ poly sprinkler lateral, the pipe that carries a valve's
 *   station out to its heads. Hunter's friction chart caps ¾″ poly at **13 GPM
 *   ≈ 49 Lpm (2950 Lph)**, and the run off one valve is kept to **90 m** so the
 *   last head still sees its nozzle pressure (irrigation-numbers.md,
 *   "Hydraulics"). Sprinklers draw litres a minute where drippers draw litres
 *   an hour, which is the whole reason this class is a size up from the drip
 *   lateral below.
 * - `lateral-13mm` — ½″ poly drip lateral, 200 GPH ≈ 750 Lph, **max run 60 m**
 *   (the ½″ lateral guidance already encoded as catalog.ts `MAX_RUN_M`).
 * - `feeder-6mm` — ¼″ micro-tubing spur, ~120 Lph and short by design; past
 *   ~9 m the pressure at the last emitter falls out of its working range.
 * - `drip-tape` — 5/8″ 8 mil at nominal 8 psi (55 kPa). The 90% EU tables
 *   (Rivulis, 595 ft @ 0.34 gpm/100 ft) simplify here to **150 m at 0.3 m
 *   emitter spacing**; 500 emitters × 2.2 Lph = 1100 Lph at the inlet.
 */
export const PIPE_CLASSES: Readonly<Record<PipeClass, PipeSpec>> = {
	mainline: {
		innerDiameterMm: 25.4,
		maxFlowLph: 2950,
		maxRunM: 100,
		hazenWilliamsC: 140,
		pressureDomain: 'pressurized'
	},
	'lateral-19mm': {
		innerDiameterMm: 19.3,
		maxFlowLph: 2950,
		maxRunM: 90,
		hazenWilliamsC: 140,
		pressureDomain: 'pressurized'
	},
	'lateral-13mm': {
		innerDiameterMm: 13.6,
		maxFlowLph: 750,
		maxRunM: 60,
		hazenWilliamsC: 140,
		pressureDomain: 'low'
	},
	'feeder-6mm': {
		innerDiameterMm: 6,
		maxFlowLph: 120,
		maxRunM: 9,
		hazenWilliamsC: 140,
		pressureDomain: 'low'
	},
	'drip-tape': {
		innerDiameterMm: 15.9,
		maxFlowLph: 1100,
		maxRunM: TAPE_SPEC.maxRunM,
		hazenWilliamsC: 140,
		pressureDomain: 'low'
	}
} as const;

/** Every pipe class, in coarsest-to-finest order. */
export const PIPE_CLASS_ORDER: readonly PipeClass[] = [
	'mainline',
	'lateral-19mm',
	'lateral-13mm',
	'feeder-6mm',
	'drip-tape'
] as const;

/** Look up a pipe class, loudly. */
export function pipeSpec(cls: PipeClass): PipeSpec {
	const spec = PIPE_CLASSES[cls];
	if (!spec) throw new Error(`unknown pipe class: ${cls}`);
	return spec;
}

/** Which side of the regulator this class belongs on. */
export function pressureDomainOf(cls: PipeClass): PressureDomain {
	return pipeSpec(cls).pressureDomain;
}

/**
 * The pipe one class coarser than this **on the same side of the regulator**,
 * or null where this class is already the coarsest its domain has.
 *
 * Upsizing is how a run buys its way out of friction (remediate.ts rung 2), and
 * a size up the list is usually the whole answer. It stops at the domain edge:
 * a ½″ drip lateral cannot be "upsized" to ¾″ poly, because ¾″ poly is
 * pressurized pipe and putting it downstream of the regulator would be a second
 * step-down in the middle of the yard, with no kit at it. See pressure.ts.
 */
export function coarserInDomain(cls: PipeClass): PipeClass | null {
	const at = PIPE_CLASS_ORDER.indexOf(cls);
	if (at <= 0) return null;
	const coarser = PIPE_CLASS_ORDER[at - 1];
	return pressureDomainOf(coarser) === pressureDomainOf(cls) ? coarser : null;
}

// ---------------------------------------------------------------------------
// Fittings
// ---------------------------------------------------------------------------

/**
 * How pipe runs are joined, turned, split and closed. `valve` is the fitting
 * seat in a run (a ball or solenoid valve body); the control-zone valve stage
 * below is the same part in its assembly position.
 *
 * The last two are the hillside pair (see slope.ts): a `check-valve` holds the
 * water above it in the pipe instead of letting the whole lateral drain out of
 * the lowest emitter, and an `air-relief` lets air in at a high point so the
 * line does not pull a vacuum as it empties.
 */
export type FittingKind =
	'elbow' | 'tee' | 'cross' | 'coupler' | 'valve' | 'flush-end' | 'check-valve' | 'air-relief';

/** Every fitting kind, stable order (BOM lines list in this order). */
export const FITTING_KINDS: readonly FittingKind[] = [
	'elbow',
	'tee',
	'cross',
	'coupler',
	'valve',
	'flush-end',
	'check-valve',
	'air-relief'
] as const;

/**
 * Pipe ports per fitting — how many tubing connections it terminates. Used to
 * turn a solved cell's N/E/S/W connection count into a fitting choice, and to
 * check a flush end really does close the run (NRCS CPS 441 requires a flush
 * end or flush manifold on every drip lateral).
 */
export const FITTING_PORTS: Readonly<Record<FittingKind, number>> = {
	elbow: 2,
	tee: 3,
	cross: 4,
	coupler: 2,
	valve: 2,
	'flush-end': 1,
	'check-valve': 2,
	'air-relief': 1
} as const;

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

/** One measured point of a device's flow curve. */
export interface FlowPoint {
	/** Inlet pressure, kilopascals. */
	kPa: number;
	/** Discharge at that pressure, liters/hour. */
	lph: number;
}

/** What actually emits water at the end of a run. */
export type DeviceKind =
	| 'emitter-pc'
	| 'emitter-basic'
	| 'flag-emitter'
	| 'bubbler'
	| 'micro-spray'
	| 'inline-tape'
	| 'sprinkler-head';

/** Discharge behaviour and wetted footprint of one device. */
export interface DeviceSpec {
	/**
	 * Flow curve, ascending by `kPa`, spanning the device's working range.
	 * Pressure-compensating devices are flat across it; the rest follow
	 * roughly q ∝ √P (turbulent-path emitters).
	 */
	flowLphAtPressure: readonly FlowPoint[];
	/** True when the device holds flow flat across its whole listed range. */
	pressureCompensating: boolean;
	/** How far one device wets sideways, meters. Omitted where it depends on soil alone. */
	wettedRadiusM?: number;
}

/**
 * Device catalog. Sources:
 * - `emitter-pc` — pressure-compensating button emitter, **4 Lph flat over
 *   100–350 kPa** (the PC emitter already assumed by catalog.ts `EMITTER_LPH`;
 *   Rain Bird Xeri-Bug PC class).
 * - `emitter-basic` — non-compensating turbulent emitter, ~2 Lph at 100 kPa
 *   rising as √P; keep ≥ 15 psi (103 kPa) at the end of the run (Rain Bird /
 *   NRCS point-emitter guidance).
 * - `flag-emitter` — take-apart flag emitter, non-compensating, ~1 GPH class.
 * - `bubbler` — pressure-compensating tree/shrub bubbler, **30 Lph** flat
 *   (Rain Bird 1400-series class); floods a basin rather than spraying.
 * - `micro-spray` — non-compensating micro-spray on a ¼″ feeder, ~40 Lph at
 *   200 kPa with a ~1.5 m throw.
 * - `inline-tape` — one tape outlet at **0.3 m spacing, 2.2 Lph at the 8 psi
 *   (55 kPa) nominal**, curve spanning the tape's 4–15 psi window
 *   (irrigation-numbers.md "Drip / tape").
 * - `sprinkler-head` — where a lateral ends at a riser and a head goes on top.
 *   The curve is the fixed-spray class at its 30 psi (207 kPa) nominal — a
 *   full-circle 15 ft spray, 12.5 Lpm = **750 Lph**, rising as √P like every
 *   other non-compensating nozzle. It is a shape, not a spec sheet: what any
 *   ONE head really draws is its own nozzle and arc, which catalog.ts works
 *   out and `SprinklerHead.flowLpm` carries, and which the placed device is
 *   given instead of this number. No wetted radius here for the same reason —
 *   the throw is the nozzle's, and it lives on the head.
 */
export const DEVICE_CATALOG: Readonly<Record<DeviceKind, DeviceSpec>> = {
	'emitter-pc': {
		flowLphAtPressure: [
			{ kPa: 100, lph: 4 },
			{ kPa: 150, lph: 4 },
			{ kPa: 200, lph: 4 },
			{ kPa: 250, lph: 4 },
			{ kPa: 300, lph: 4 },
			{ kPa: 350, lph: 4 }
		],
		pressureCompensating: true,
		wettedRadiusM: 0.35
	},
	'emitter-basic': {
		flowLphAtPressure: [
			{ kPa: 100, lph: 2 },
			{ kPa: 150, lph: 2.4 },
			{ kPa: 200, lph: 2.8 },
			{ kPa: 250, lph: 3.2 },
			{ kPa: 300, lph: 3.5 },
			{ kPa: 350, lph: 3.7 }
		],
		pressureCompensating: false,
		wettedRadiusM: 0.35
	},
	'flag-emitter': {
		flowLphAtPressure: [
			{ kPa: 100, lph: 2.6 },
			{ kPa: 150, lph: 3.2 },
			{ kPa: 200, lph: 3.7 },
			{ kPa: 250, lph: 4.1 },
			{ kPa: 300, lph: 4.5 },
			{ kPa: 350, lph: 4.9 }
		],
		pressureCompensating: false,
		wettedRadiusM: 0.35
	},
	bubbler: {
		flowLphAtPressure: [
			{ kPa: 100, lph: 30 },
			{ kPa: 150, lph: 30 },
			{ kPa: 200, lph: 30 },
			{ kPa: 250, lph: 30 },
			{ kPa: 300, lph: 30 },
			{ kPa: 350, lph: 30 }
		],
		pressureCompensating: true,
		wettedRadiusM: 0.6
	},
	'micro-spray': {
		flowLphAtPressure: [
			{ kPa: 100, lph: 28 },
			{ kPa: 150, lph: 34.6 },
			{ kPa: 200, lph: 40 },
			{ kPa: 250, lph: 44.7 },
			{ kPa: 300, lph: 49 },
			{ kPa: 350, lph: 52.9 }
		],
		pressureCompensating: false,
		wettedRadiusM: 1.5
	},
	'inline-tape': {
		flowLphAtPressure: [
			{ kPa: TAPE_SPEC.minKPa, lph: 1.6 },
			{ kPa: 40, lph: 1.9 },
			{ kPa: TAPE_SPEC.nominalKPa, lph: TAPE_SPEC.emitterLph },
			{ kPa: 70, lph: 2.5 },
			{ kPa: TAPE_SPEC.maxKPa, lph: 3 }
		],
		pressureCompensating: false,
		wettedRadiusM: 0.25
	},
	'sprinkler-head': {
		flowLphAtPressure: [
			{ kPa: 100, lph: 521 },
			{ kPa: 150, lph: 639 },
			{ kPa: 207, lph: 750 },
			{ kPa: 275, lph: 864 },
			{ kPa: 350, lph: 975 }
		],
		pressureCompensating: false
	}
} as const;

/** Every device kind, stable order. */
export const DEVICE_KINDS: readonly DeviceKind[] = [
	'emitter-pc',
	'emitter-basic',
	'flag-emitter',
	'bubbler',
	'micro-spray',
	'inline-tape',
	'sprinkler-head'
] as const;

/** Look up a device, loudly. */
export function deviceSpec(kind: DeviceKind): DeviceSpec {
	const spec = DEVICE_CATALOG[kind];
	if (!spec) throw new Error(`unknown device kind: ${kind}`);
	return spec;
}

// ---------------------------------------------------------------------------
// The last eighteen inches: the swing assembly
// ---------------------------------------------------------------------------

/**
 * How far a sprinkler head may stand off the lateral that feeds it, meters:
 * **0.45 m — about 18 inches**, and the reason a trunk does not have to bend
 * to every head.
 *
 * In the ground a head is never plumbed rigidly onto the lateral. Between the
 * tee on the pipe and the riser under the head goes a short length of flexible
 * swing pipe ("funny pipe") on barbed ells — and every residential
 * installation guide gives the same rule of thumb: **12 to 18 inches of it on
 * every head** (Rain Bird and Hunter installation instructions; the
 * swing-joint / flexible-riser detail in NRCS CPS 442 practice drawings). It
 * is there so the head can be squared up and set to grade after the trench is
 * backfilled, so a mower or a boot bends the assembly instead of cracking the
 * lateral, and so replacing a head is a hand-tool job.
 *
 * Eighteen inches is the top of that band, so it is the honest ceiling: the
 * lateral must pass within this of a head, and no further. Everything the
 * relaxation buys — a trunk held straight past a row of slightly offset heads
 * — is bought inside this one number. {@link FEEDER_STUB_M} in materialize.ts
 * is the same idea one size down, for the ¼″ stub out to a point emitter.
 */
export const SWING_PIPE_MAX_M = 0.45;

/** The swing assembly as a thing you buy, one per sprinkler head. */
export interface SwingAssemblySpec {
	/** What the parts list calls it. */
	item: string;
	/** How it is specified when you buy it, in plain words. */
	spec: string;
	/** Longest flexible run it covers, meters — {@link SWING_PIPE_MAX_M}. */
	maxLengthM: number;
	/**
	 * Pressure loss through the assembly, kPa. **Zero, on purpose**: a head is
	 * specified at the pressure at its own inlet, and the swing joint is inside
	 * that — the nozzle's regulated-body allowance (30 psi at a spray, 45 at a
	 * rotary; irrigation-numbers.md "Sprinkler layout") is quoted with the
	 * riser and its flexible tail already in it. So the hydraulic audit reads
	 * exactly the same numbers with the swings as without them; adding a
	 * second helping of loss here would be counting the same centimeters twice.
	 */
	lossKPa: number;
}

/**
 * The swing assembly: barbed ell, flexible swing pipe, barbed ell, and the
 * riser the head screws onto. Bought as a kit, one per head — never cut from
 * the lateral roll, never trenched, and never counted as meters of pipe. It is
 * the last eighteen inches, and it is a part, not a run.
 */
export const SWING_ASSEMBLY: Readonly<SwingAssemblySpec> = Object.freeze({
	item: 'swing joint kit',
	spec: 'barbed ells and flexible swing pipe up to 0.45 m — one per head, cut to fit on site',
	maxLengthM: SWING_PIPE_MAX_M,
	lossKPa: 0
});

/**
 * One head's last eighteen inches: where the lateral really passes, where the
 * head really stands, and the flexible pipe between them.
 *
 * `lengthM` is measured on the pipe as it is LAID — the nearest point of the
 * lateral's own taut polyline — not on the cell the router happened to route
 * through. That is the length somebody cuts.
 */
export interface SwingConnection {
	/** The head this assembly serves — `SprinklerHead.id`. */
	headId: string;
	/** Where it leaves the lateral. */
	from: Vec2;
	/** The head itself. */
	to: Vec2;
	/** Meters of flexible pipe between them. */
	lengthM: number;
}

/** Emitter spacing along drip tape, meters — the spacing its 2.2 Lph outlet is quoted at. */
export const TAPE_EMITTER_SPACING_M = TAPE_SPEC.emitterSpacingM;

// ---------------------------------------------------------------------------
// Source
// ---------------------------------------------------------------------------

/**
 * Where the water enters the plan: the hose bib / point of connection, and
 * what it can deliver. Static pressure is what the tap reads with nothing
 * running; the control-zone regulator knocks it down to the zone's working
 * pressure (irrigation-numbers.md "Water supply / design capacity").
 */
export interface SourceSpec {
	/** Position in plan-local meters (y down). */
	at: Vec2;
	/**
	 * Which way the bib points, degrees from +x, clockwise on screen. The first
	 * pipe segment may only leave the source in this direction — you cannot bend
	 * tubing back through the wall the tap is mounted on.
	 */
	facingDeg: number;
	/** Static pressure at the tap, kilopascals. */
	staticKPa: number;
	/** Most flow the supply may be asked for, liters/minute (≤ 75% of meter safe flow). */
	maxFlowLpm: number;
}

// ---------------------------------------------------------------------------
// The timer at the bib
// ---------------------------------------------------------------------------

/**
 * A BATTERY HOSE-END TIMER: the whole controller, screwed onto a hose bib and
 * running off two AA cells.
 *
 * It exists in this catalog for one reason. Valve wire is trenched in the same
 * ditch as the pipe, so it cannot cross a slab either — and a pocket of dirt
 * with its own bib and no route back to the wall the timer hangs on cannot be
 * wired to that timer at any price. What it can have is this: a timer that is
 * its own controller, at the bib, with no wire leaving it at all.
 *
 * It is a real device with real limits, and the limits are why the note that
 * recommends one says what it says. One outlet is one station: a patch wanting
 * two independently-timed runs buys two of these, or a dual-outlet body, and
 * either way there is no master valve and no pump start.
 *
 * Figures are the residential battery-timer class (Orbit 62061 / Melnor
 * 4-outlet class; irrigation-numbers.md §"Stations & electrical"). The
 * pressure window is the body's, and it is NARROWER than a buried solenoid's:
 * these are plastic-bodied and they are rated to 100 psi, which is why an
 * unregulated bib on a high-pressure street wants the same reducer a drip zone
 * does.
 */
export interface HoseEndTimerSpec {
	/** Independently-timed outlets on one body. */
	outlets: number;
	/** What it runs on — the reason there is no wire and no transformer. */
	battery: string;
	/** Working pressure window at the bib, kPa (10–100 psi). */
	minKPa: number;
	maxKPa: number;
	/** Most flow one outlet passes, liters/minute — the ¾″ body's own ceiling. */
	maxFlowLpm: number;
	/** Hose thread it screws onto, so the parts list can say it. */
	thread: string;
	/** Roughly how long a set of cells lasts, months. */
	batteryMonths: number;
}

/** The battery timer this planner recommends when wire cannot get there. */
export const HOSE_END_TIMER: Readonly<HoseEndTimerSpec> = Object.freeze({
	outlets: 1,
	battery: '2 x AA',
	minKPa: 69,
	maxKPa: 690,
	maxFlowLpm: 57,
	thread: '3/4 in. GHT',
	batteryMonths: 12
});

/** How the parts list names one. Kept here so the glyph and the row cannot drift. */
export const HOSE_END_TIMER_ITEM = 'battery hose-end timer';

/** The spec line the parts list prints for one. */
export function hoseEndTimerSpecLine(spec: HoseEndTimerSpec = HOSE_END_TIMER): string {
	return (
		`${spec.outlets}-outlet ${spec.battery} timer, ${spec.thread}, ` +
		`${spec.minKPa}-${spec.maxKPa} kPa`
	);
}

// ---------------------------------------------------------------------------
// Control zone
// ---------------------------------------------------------------------------

/**
 * The assembly between the tap and the first lateral, in flow order:
 * **backflow → valve → filter → regulator → header** (Colorado State fs 4.702;
 * Rain Bird control-zone kits; irrigation-numbers.md POC assembly order).
 * The order is a safety property, not a preference: the filter must sit
 * upstream of the regulator so grit never reaches its seat, and the backflow
 * preventer must sit upstream of everything.
 */
export type ControlZoneStage = 'backflow' | 'valve' | 'filter' | 'regulator' | 'header';

/** The fixed flow order of a control zone. Never reorder. */
export const CONTROL_ZONE_STAGE_ORDER: readonly ControlZoneStage[] = [
	'backflow',
	'valve',
	'filter',
	'regulator',
	'header'
] as const;

/** One stage of the assembly, carrying the setting that stage is specified by. */
export type ControlZoneComponent =
	| { stage: 'backflow' }
	| { stage: 'valve' }
	| { stage: 'filter'; mesh: number }
	| { stage: 'regulator'; kPa: number }
	| { stage: 'header'; pipe: PipeClass };

/** Which kind of drip zone the kit is feeding — it sets the regulator. */
export type DripZoneStyle = 'tape' | 'point-emitter';

/** A control-zone kit: its components in flow order, plus the two settings worth naming. */
export interface ControlZoneKit {
	style: DripZoneStyle;
	/** Components in flow order — always matches `CONTROL_ZONE_STAGE_ORDER`. */
	components: readonly ControlZoneComponent[];
	/** Filter mesh number. */
	filterMesh: number;
	/** Regulator outlet pressure, kilopascals. */
	regulatorKPa: number;
}

/** Default filter for drip: **150 mesh** (150–200 mesh for tape; Rivulis, NRCS CPS 441). */
export const DEFAULT_FILTER_MESH = TAPE_SPEC.filterMeshMin;

/** Tape regulator: **55 kPa (8 psi)** — tape's nominal, and mandatory preset (Rivulis; Penn State). */
export const TAPE_REGULATOR_KPA = TAPE_SPEC.nominalKPa;

/** Point-emitter regulator: **170 kPa (25 psi)** — inside the 15–50 psi emitter window (Rain Bird). */
export const POINT_EMITTER_REGULATOR_KPA = 170;

const kitFor = (style: DripZoneStyle, regulatorKPa: number): ControlZoneKit => ({
	style,
	components: [
		{ stage: 'backflow' },
		{ stage: 'valve' },
		{ stage: 'filter', mesh: DEFAULT_FILTER_MESH },
		{ stage: 'regulator', kPa: regulatorKPa },
		{ stage: 'header', pipe: 'lateral-13mm' }
	],
	filterMesh: DEFAULT_FILTER_MESH,
	regulatorKPa
});

/** The stock control-zone kits, one per zone style. */
export const CONTROL_ZONE_KITS: Readonly<Record<DripZoneStyle, ControlZoneKit>> = {
	tape: kitFor('tape', TAPE_REGULATOR_KPA),
	'point-emitter': kitFor('point-emitter', POINT_EMITTER_REGULATOR_KPA)
} as const;

/** The stock kit for a zone style. */
export function controlZoneKit(style: DripZoneStyle): ControlZoneKit {
	const kit = CONTROL_ZONE_KITS[style];
	if (!kit) throw new Error(`unknown drip zone style: ${style}`);
	return kit;
}

// ---------------------------------------------------------------------------
// Materialized system — the typed part graph a solved network turns into
// ---------------------------------------------------------------------------

/** One straight run of pipe between two points, plan-local meters. */
export interface PipeSegment {
	id: string;
	class: PipeClass;
	/** Upstream end (towards the kit). */
	from: Vec2;
	/** Downstream end. */
	to: Vec2;
	lengthM: number;
}

/** One placed fitting: where pipe turns, splits or crosses. */
export interface Fitting {
	id: string;
	kind: FittingKind;
	at: Vec2;
	/**
	 * The turn this fitting is bought in, degrees — set only where the angle is
	 * part of the part number. Rigid PVC turns at a moulded fitting and nowhere
	 * else, so its elbows are 22.5°, 45° or 90° and the parts list says which
	 * (see bends.ts `PVC_FITTING_ANGLES`). Poly sweeps its corners, so a poly
	 * elbow leaves this unset and lists as a plain elbow, exactly as before.
	 */
	angleDeg?: number;
}

/** One placed device, with the flow it is planned at (liters/hour). */
export interface PlacedDevice {
	id: string;
	kind: DeviceKind;
	at: Vec2;
	flowLph: number;
}

/** Which list a part lives in — the discriminator of a `DripPartRef`. */
export type DripPartKind = 'kit' | 'segment' | 'fitting' | 'device';

/** A reference to one part of a `DripSystem`. Ids are unique within their kind. */
export interface DripPartRef {
	kind: DripPartKind;
	id: string;
}

/**
 * One tree edge: `child` is fed by `parent`. Following `parent` from any part
 * reaches the kit in finitely many steps — that is what lets a caller walk a
 * device back to the valve it hangs off.
 */
export interface DripEdge {
	child: DripPartRef;
	parent: DripPartRef;
}

/**
 * A solved drip network expressed as parts you can buy and plumb: the control
 * zone at the tap, the pipe runs, the fittings joining them, the devices at the
 * ends, and the tree that says what feeds what.
 */
export interface DripSystem {
	zoneId: string;
	kit: ControlZoneKit;
	segments: PipeSegment[];
	fittings: Fitting[];
	/**
	 * Direction changes the pipe sweeps through on its own, with no fitting —
	 * counted, never bought. Set by the bend rules in bends.ts.
	 */
	bends: number;
	devices: PlacedDevice[];
	/**
	 * The swing assemblies on this system — one per sprinkler head, the short
	 * flexible tail between the lateral and the head standing off it
	 * ({@link SWING_PIPE_MAX_M}). Absent on a drip system: a dripper sits on
	 * the line, and a bubbler takes the ¼″ feeder stub instead.
	 *
	 * Deliberately NOT `segments`. A swing is bought as a kit, laid by hand
	 * after the trench is closed, and never dug — so it must not reach the
	 * pipe-by-class lines of the parts list, the trench ledger, or the meters
	 * `installerScore` prices.
	 */
	swings?: SwingConnection[];
	edges: DripEdge[];
	notes: string[];
}
