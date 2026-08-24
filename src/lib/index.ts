// Public API of the irrigation planner, importable as #lib.
export * from './irrigation/types';
export * from './irrigation/components';
export * from './irrigation/catalog';
export * from './irrigation/geometry';
export { layoutSprinklerZone } from './irrigation/heads';
export { buildDripInput, solveDrip, validateNetwork } from './irrigation/wfc';
export type { DripInput } from './irrigation/wfc';
export { materialize, FEEDER_STUB_M, FACING_NOTE, KIT_NODE_ID } from './irrigation/materialize';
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
export { buildPlan } from './irrigation/plan';
export type { PlanOptions } from './irrigation/plan';
export { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard';
