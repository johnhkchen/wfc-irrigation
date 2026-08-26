/**
 * Design capacity: what the house can actually give the sprinklers.
 *
 * `Yard.supplyLpm` is a number somebody typed in. This module derives that
 * number instead, from three things you can measure at the meter — static
 * pressure, meter size, and the buried service line — using the standard
 * residential design rules. Sources are cited per rule below
 * (docs/knowledge/irrigation-numbers.md, §"Water supply / design capacity"
 * and §"Hydraulics"), the same way catalog.ts cites its hardware figures.
 */
import type { DesignCapacity, SupplyMeasurement, Tap, Yard } from './types';

/**
 * Maximum safe flow through a water meter, liters/minute, by nominal size.
 * 15 mm = 5/8″, 20 mm = 3/4″, 25 mm = 1″.
 * (irrigation-numbers.md §Water supply; meter manufacturer safe-flow ratings.)
 */
export const METER_SAFE_FLOW_LPM: Record<15 | 20 | 25, number> = {
	15: 75,
	20: 113,
	25: 170
};

/**
 * Share of the meter's safe flow irrigation may claim.
 * (Rain Bird Landscape Irrigation Design Manual, Step 4 Rule 2.)
 */
const METER_FLOW_SHARE = 0.75;

/**
 * Share of static pressure reserved for loss through the meter itself.
 * (Rain Bird Step 4 Rule 1: meter loss ≤ 10% of minimum static pressure.)
 */
const METER_LOSS_SHARE = 0.1;

/**
 * A further slice of static pressure held back so the finished system has
 * somewhere to go when reality differs from the drawing.
 */
const DESIGN_CUSHION_SHARE = 0.1;

/**
 * Ceiling on water speed in the service line, m/s. The service band runs
 * 1.5–2.3 m/s (5–7.5 ft/s); we take the quiet end.
 * (irrigation-numbers.md §Hydraulics, Rain Bird / Hunter.)
 */
const MAX_SERVICE_VELOCITY_MS = 1.5;

/**
 * Hazen-Williams roughness coefficient by pipe material.
 * (irrigation-numbers.md §Hydraulics: C = 150 PVC, 140 polyethylene.)
 */
const HAZEN_WILLIAMS_C: Record<SupplyMeasurement['serviceLine']['material'], number> = {
	pvc: 150,
	poly: 140
};

/** 1 psi = 6.895 kPa. */
const KPA_PER_PSI = 6.895;
/** 1 US gallon per minute = 3.785 liters per minute. */
const LPM_PER_GPM = 3.785;
/** 1 psi = 2.31 ft of head. (irrigation-numbers.md §Hydraulics.) */
const FT_PER_PSI = 2.31;
/** 1 inch = 25.4 mm. */
const MM_PER_IN = 25.4;
/** 1 meter = 3.28084 ft. */
const FT_PER_M = 3.28084;

/** Flow that fills a pipe of this bore at a given speed, liters/minute. */
function flowAtVelocityLpm(diameterMm: number, velocityMs: number): number {
	const diameterM = diameterMm / 1000;
	return 60000 * velocityMs * (Math.PI / 4) * diameterM * diameterM;
}

/**
 * Friction lost pushing `flowLpm` down a run of pipe, kPa.
 *
 * Hazen-Williams in its imperial form — hf (ft per 100 ft) =
 * 0.2083 × (100/C)^1.852 × Q^1.852 / d^4.866, Q in GPM and d in inches —
 * then converted back to kPa. (irrigation-numbers.md §Hydraulics.)
 */
export function frictionLossKPa(
	flowLpm: number,
	diameterMm: number,
	material: SupplyMeasurement['serviceLine']['material'],
	lengthM: number
): number {
	if (flowLpm <= 0 || lengthM <= 0) return 0;
	const c = HAZEN_WILLIAMS_C[material];
	const gpm = flowLpm / LPM_PER_GPM;
	const inches = diameterMm / MM_PER_IN;
	const ftPer100ft =
		0.2083 * Math.pow(100 / c, 1.852) * (Math.pow(gpm, 1.852) / Math.pow(inches, 4.866));
	const lengthFt = lengthM * FT_PER_M;
	const lossFt = (ftPer100ft * lengthFt) / 100;
	return (lossFt / FT_PER_PSI) * KPA_PER_PSI;
}

/** One decimal is as much as a gauge or a pipe chart is honest to, for prose. */
function say(n: number): string {
	return (Math.round(n * 10) / 10).toString();
}

/**
 * Turn what you measured at the house into what the system may safely draw.
 *
 * Flow is the smaller of two ceilings: 75% of the meter's safe flow, and the
 * flow that keeps the service line at or under 1.5 m/s. Working pressure is
 * the static reading less the meter's 10% share, less friction down the
 * service line at that flow, less a 10% design cushion.
 */
export function deriveCapacity(m: SupplyMeasurement): DesignCapacity {
	const { staticKPa, meterSizeMm, serviceLine } = m;

	// Rule 2 — meter flow budget (Rain Bird Step 4 Rule 2).
	const meterFlowLpm = METER_SAFE_FLOW_LPM[meterSizeMm] * METER_FLOW_SHARE;
	// Rule 3 — service-line velocity ceiling (Rain Bird / Hunter).
	const velocityFlowLpm = flowAtVelocityLpm(serviceLine.diameterMm, MAX_SERVICE_VELOCITY_MS);
	const maxFlowLpm = Math.min(meterFlowLpm, velocityFlowLpm);

	// Rule 1 — meter loss budget (Rain Bird Step 4 Rule 1).
	const meterReserveKPa = staticKPa * METER_LOSS_SHARE;
	const cushionKPa = staticKPa * DESIGN_CUSHION_SHARE;
	const frictionKPa = frictionLossKPa(
		maxFlowLpm,
		serviceLine.diameterMm,
		serviceLine.material,
		serviceLine.lengthM
	);
	const workingKPa = staticKPa - meterReserveKPa - frictionKPa - cushionKPa;

	const notes: string[] = [];
	if (meterFlowLpm < velocityFlowLpm) {
		notes.push(
			`The meter is the bottleneck: a ${meterSizeMm} mm meter safely passes ` +
				`${METER_SAFE_FLOW_LPM[meterSizeMm]} Lpm, and watering may claim three quarters of that.`
		);
	} else if (velocityFlowLpm < meterFlowLpm) {
		notes.push(
			`The service line is the bottleneck: ${serviceLine.diameterMm} mm of ${serviceLine.material} ` +
				`holds ${say(maxFlowLpm)} Lpm before the water is moving faster than 1.5 m/s.`
		);
	} else {
		notes.push(
			`The meter and the service line run out together at ${say(maxFlowLpm)} Lpm — ` +
				`nothing to gain by opening up just one of them.`
		);
	}
	notes.push(`Held back ${say(meterReserveKPa)} kPa for what the meter itself eats.`);
	notes.push(
		frictionKPa > 0
			? `Lost ${say(frictionKPa)} kPa rubbing down ${serviceLine.lengthM} m of service line.`
			: `No service-line run to lose pressure in.`
	);
	notes.push(`Kept a ${say(cushionKPa)} kPa design cushion in hand.`);
	notes.push(`Leaves ${say(workingKPa)} kPa to work with and ${say(maxFlowLpm)} Lpm to spend.`);

	return { maxFlowLpm, workingKPa, notes };
}

/**
 * The flow a yard may actually draw at its MAIN tap: what the tap says where
 * the yard names its taps, derived from a real measurement where there is one,
 * and the hand-entered `supplyLpm` otherwise.
 */
export function effectiveSupplyLpm(yard: Yard): number {
	const named = yard.taps?.[0];
	if (named) return named.flowLpm;
	return yard.supply ? deriveCapacity(yard.supply).maxFlowLpm : yard.supplyLpm;
}

/**
 * Static pressure assumed at a tap nobody has measured, kPa — 70 psi, the
 * static reading the Hunter handbook's worked example uses
 * (irrigation-numbers.md §Water supply). A yard carrying a real measurement
 * uses the working pressure derived from it instead, and never this.
 */
export const ASSUMED_STATIC_KPA = 483;

/** What the plan may lean on at the tap: measured where it was measured, assumed otherwise. */
export function tapPressureKPa(yard: Yard): number {
	const named = yard.taps?.[0];
	if (named) return named.pressureKPa;
	return yard.supply ? deriveCapacity(yard.supply).workingKPa : ASSUMED_STATIC_KPA;
}

/**
 * Every tap on a yard, main tap first — the one shape every caller reads.
 *
 * A yard that names {@link Yard.taps} gets its own list back untouched. A yard
 * that does not — which is every yard planned before there was more than one
 * tap to name — gets the single main tap it has always had, standing at
 * `poc`, carrying the flow and the pressure the two functions above already
 * answer for it. So a one-tap yard needs no migration and no new field: it is
 * a many-tap yard whose list happens to be one long.
 */
export function yardTaps(yard: Yard): Tap[] {
	if (yard.taps && yard.taps.length > 0) return yard.taps;
	return [
		{
			at: yard.poc,
			kind: 'main-tap',
			flowLpm: effectiveSupplyLpm(yard),
			pressureKPa: tapPressureKPa(yard)
		}
	];
}

/**
 * The yard as ONE tap sees it: the same ground, the same plots, fed from this
 * bib alone.
 *
 * This is how an island is planned — `buildPlan` hands the whole orchestration
 * a yard whose only tap is the one standing on that island, so every "what
 * does the tap give?" question in the planner answers for that bib and no
 * other. The ground is untouched, which is the point: the diggable mask is
 * still disconnected across the slab, so a run leaving this tap physically
 * cannot arrive on another island.
 */
export function yardAtTap(yard: Yard, tap: Tap): Yard {
	return {
		...yard,
		poc: tap.at,
		supplyLpm: tap.flowLpm,
		taps: [{ ...tap }]
	};
}
