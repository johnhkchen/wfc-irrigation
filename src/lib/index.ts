// Public API of the irrigation planner, importable as #lib.
export * from './irrigation/types';
export * from './irrigation/components';
export * from './irrigation/catalog';
export * from './irrigation/geometry';
export { layoutSprinklerZone } from './irrigation/heads';
export { buildDripInput, solveDrip, validateNetwork } from './irrigation/wfc';
export type { DripInput } from './irrigation/wfc';
export { analyze, sprinklerRateAt } from './irrigation/analysis';
export { buildPlan } from './irrigation/plan';
export type { PlanOptions } from './irrigation/plan';
export { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard';
