/**
 * The hardware and horticulture numbers the planner reasons with.
 * Values are typical mid-range retail figures (Hunter/Rain Bird class gear),
 * rounded — this is a planning tool, not a hydraulic calculator.
 */
import type { HeadModel, PlantKind, PlotKind, SoilTexture } from './types';

/** Sprinkler head models available to the layout engine. */
export const HEAD_MODELS: readonly HeadModel[] = [
	{
		id: 'spray-15',
		name: 'Fixed spray, 15 ft',
		kind: 'spray',
		radiusM: 4.6,
		precipMmPerHr: 40,
		fullCircleFlowLpm: 12.5,
		nozzleRadiiM: [2.4, 3.0, 3.7, 4.6, 5.2]
	},
	{
		id: 'rotor-30',
		name: 'Gear rotor, 30 ft',
		kind: 'rotor',
		radiusM: 9.1,
		precipMmPerHr: 13,
		fullCircleFlowLpm: 17,
		nozzleRadiiM: [7.6, 9.1, 10.7]
	}
] as const;

/** Nozzles adjust down to ~75% of nominal throw (the radius-adjustment screw). */
export const NOZZLE_REDUCTION = 0.75;

export function headModel(id: string): HeadModel {
	const m = HEAD_MODELS.find((m) => m.id === id);
	if (!m) throw new Error(`unknown head model: ${id}`);
	return m;
}

/** Pick a head model for a lawn by its short dimension: rotors only earn their keep on big lawns. */
export function pickHeadModel(shortDimM: number): HeadModel {
	return shortDimM >= 11 ? headModel('rotor-30') : headModel('spray-15');
}

/** Drip emitter flow, liters/hour (a common pressure-compensating emitter). */
export const EMITTER_LPH = 4;

/**
 * The BUTTON DRIPPER a wandering line punches in at each plant, liters/hour.
 *
 * The same pressure-compensating button {@link EMITTER_LPH} already names —
 * this is a second name for it rather than a second number, said in the words
 * the plant-by-plant layout uses (wandering.ts): a plant gets drippers, a bed
 * gets outlets, and both are this piece of hardware.
 */
export const DRIPPER_LPH = EMITTER_LPH;

/**
 * The most button drippers one plant is given: **two**.
 *
 * One dripper on a shrub, a pair on a tree — that is the whole low-volume
 * guidance, and it is what `PLANT_FLOW_LPH` below is written in. A plant
 * thirstier than two buttons wants a bubbler flooding a basin, which is a
 * different piece of hardware and a different layout.
 */
export const MAX_DRIPPERS_PER_PLANT = 2;

/**
 * Emitter/dripline spacing by soil, meters. Water spreads sideways in clay and
 * straight down in sand, so sandy soil needs tighter spacing.
 */
export const EMITTER_SPACING_M: Record<SoilTexture, number> = {
	sand: 0.3,
	loam: 0.4,
	clay: 0.5
};

/** How far one emitter wets sideways (radius, meters), by soil. */
export const WETTED_RADIUS_M: Record<SoilTexture, number> = {
	sand: 0.2,
	loam: 0.35,
	clay: 0.5
};

/**
 * What one plant of each kind draws while its zone runs, liters/hour.
 *
 * These are emitter counts said in flow: the low-volume guidance is one or two
 * 4 Lph drippers on a shrub and a ring of them under a tree, a single 2 Lph
 * outlet beside a perennial or a vegetable. So a shrub is one dripper, a tree
 * is a ring of two, and everything smaller is the tape outlet it already gets.
 * A plant may carry its own `flowLph` instead — a specimen tree is thirstier
 * than the row of shrubs beside it.
 */
export const PLANT_FLOW_LPH: Record<PlantKind, number> = {
	shrub: EMITTER_LPH,
	tree: 2 * EMITTER_LPH,
	perennial: 2.2,
	vegetable: 2.2,
	groundcover: 2.2
};

/**
 * How far apart plants of each kind stand, meters — nursery spacing, the
 * distance the planting layer lays them out on when it suggests a bed.
 *
 * A tree gets its canopy, a shrub about an arm span, a perennial a step, and
 * vegetables and groundcover the tight grid they are actually planted in.
 */
export const PLANT_SPACING_M: Record<PlantKind, number> = {
	shrub: 1.2,
	tree: 4.5,
	perennial: 0.6,
	vegetable: 0.4,
	groundcover: 0.35
};

/** Longest tubing run from the valve, meters (1/2" poly guidance). */
export const MAX_RUN_M = 60;

/**
 * Peak-summer watering targets, mm/week. Zero = don't water it.
 * Tree wells are shown as an equivalent depth over the well area.
 */
export const TARGET_MM_PER_WEEK: Record<PlotKind, number> = {
	lawn: 30,
	bed: 15,
	'tree-well': 25,
	structure: 0,
	paving: 0
};

/** Verdict tolerance: within ±25% of target is 'ok'. */
export const TARGET_TOLERANCE = 0.25;
