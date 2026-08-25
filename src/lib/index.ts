// Public API of the irrigation planner, importable as #lib.
export * from './irrigation/types';
export * from './irrigation/components';
export * from './irrigation/catalog';
export * from './irrigation/geometry';
export { layoutSprinklerZone } from './irrigation/heads';
export { buildDripInput, solveDrip, validateNetwork } from './irrigation/wfc';
export type { DripInput } from './irrigation/wfc';
export { materialize, FEEDER_STUB_M, FACING_NOTE, KIT_NODE_ID } from './irrigation/materialize';
export { dripDrawing, SWEEP_RADIUS_M } from './irrigation/drip-path';
export type { DripDrawing, DripRun, TurnKind } from './irrigation/drip-path';
export { analyze, sprinklerRateAt } from './irrigation/analysis';
export { simulate, defaultProgram } from './irrigation/soilclock';
export type { ScheduledRun, MoistureSeries, SimulateOptions } from './irrigation/soilclock';
export {
	AWC_MM_PER_M,
	ROOT_DEPTH_M,
	INTAKE_MM_PER_HR,
	DRAIN_HALF_LIFE_H,
	ETO_MM_PER_DAY,
	PLOT_KL
} from './irrigation/soilclock';
export { regimeVerdicts, plantWaterStyle, zoneMoisturePct } from './irrigation/regime';
export type { RegimeFit, PlantWaterStyle, RegimeVerdict } from './irrigation/regime';
export {
	MAD_PCT,
	STEADY_OK_FRACTION,
	FIELD_CAPACITY_PCT,
	TOO_WET_FRACTION,
	WHIPLASH_CROSSINGS,
	DRY_DOWN_TROUGH_PCT,
	DRY_DOWN_REWET_POINTS,
	DRY_DOWN_DAMP_PCT,
	DRY_DOWN_PARCHED_PCT,
	DRY_DOWN_PARCHED_FRACTION,
	DAMP_STRETCH_HOURS
} from './irrigation/regime';
export { recommendSchedules } from './irrigation/recommend';
export type { Recommendation, RecommendOptions } from './irrigation/recommend';
export {
	CANDIDATE_MINUTES,
	CANDIDATE_RUNS_PER_WEEK,
	TARGET_PCT,
	RUNOFF_WEIGHT,
	DEEP_LOSS_WEIGHT,
	SEARCH_DAYS,
	SEARCH_STEP_HOURS
} from './irrigation/recommend';
export { buildSuitability, suitabilityAt, collapseBiomes } from './irrigation/biomes';
export type {
	PlantingClass,
	ClassMoisture,
	ClassWeight,
	SuitabilityField,
	BiomeMosaic
} from './irrigation/biomes';
export {
	PLANTING_CLASSES,
	CLASS_MOISTURE,
	CLASS_SOIL,
	BAND_FADE_POINTS,
	ADJACENCY,
	MAX_COLLAPSE_RESTARTS,
	MIN_PATCH_CELLS
} from './irrigation/biomes';
export { buildPlan } from './irrigation/plan';
export type { PlanOptions } from './irrigation/plan';
export { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard';
