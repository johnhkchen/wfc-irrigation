// Public API of the irrigation planner, importable as #lib.
export * from './irrigation/types';
export * from './irrigation/components';
export * from './irrigation/catalog';
export * from './irrigation/geometry';
export { layoutSprinklerZone } from './irrigation/heads';
export { isDiggable, plotIsKeepOut, diggableMask } from './irrigation/keep-out';
export {
	REACH_CELL_M,
	plotReach,
	reachField,
	reachGrid,
	reachableMask,
	unroutablePlots
} from './irrigation/reach';
export type { PlotReach, ReachField, UnroutablePlot } from './irrigation/reach';
export {
	BESIDE_TRENCH,
	OPEN_TRENCH,
	SHARED_CREDIT_CAP_PER_DUG_M,
	SHARED_TRENCH_WEIGHT,
	buildDripInput,
	dripTrouble,
	sharedGroundWeights,
	solveDrip,
	validateNetwork
} from './irrigation/wfc';
export type { DripInput, DripTrouble, DripTroubleKind } from './irrigation/wfc';
export {
	ASSUMED_STATIC_KPA,
	SUPPLY_STUB_NOTE,
	TAP_SNAP_M,
	TIMER_BESIDE_M,
	TIMER_WALL_M,
	describeTapMove,
	nearestOnRing,
	nearestWall,
	placeTimer,
	snapTap,
	structureWalls,
	tallyPlan,
	tapPressureKPa,
	worstHeadMargin
} from './irrigation/tap';
export type {
	HeadMargin,
	PlanTally,
	TallyInput,
	TapDelta,
	TapDeltaRow,
	TapSpot,
	TapWall
} from './irrigation/tap';
export { materialize, FEEDER_STUB_M, FACING_NOTE, KIT_NODE_ID } from './irrigation/materialize';
export { dripDrawing, swingPath, SWEEP_RADIUS_M, SWING_BOW_FRACTION } from './irrigation/drip-path';
export type { DripDrawing, DripRun, TurnKind } from './irrigation/drip-path';
export {
	BURIED_DASH_M,
	HEAD_BODY_R_M,
	HOSE_DOT_M,
	HOSE_LEGEND_WORDS,
	HOSE_LINEWORK,
	HOSE_WIDTH_M,
	OVERLAND_DRIP_LEGEND_WORDS,
	hosePath,
	HEAD_NOZZLE_M,
	PIPE_CASING_M,
	PIPE_LEGEND_ROWS,
	PIPE_LINEWORK,
	PIPE_NOMINAL_OD_MM,
	PIPE_RENDER_SCALE,
	TAPE_TICK_HALF_M,
	headNozzleEnd,
	pipeCoreWidthM,
	pipeLinework,
	pipeRunLabel,
	pipeWidthM,
	polylineLengthM,
	segmentPath,
	tapeTicks
} from './irrigation/linework';
export type { PipeLegendRow, PipeLinework, PipeMaterial } from './irrigation/linework';
export {
	WANDERING_LEGEND_WORDS,
	WANDERING_LINE_CLASS,
	drippersFor,
	isWanderingLine,
	routeWanderingLine,
	wanderingInputFor
} from './irrigation/wandering';
export type { WanderingInput } from './irrigation/wandering';
export { analyze, sprinklerRateAt } from './irrigation/analysis';
export {
	CLASS_PLANT,
	PLANT_JITTER,
	PLANT_KINDS,
	isPlantMode,
	plantWantL,
	plantsOf,
	plotWantL,
	snapRowToPlants,
	suggestPlants
} from './irrigation/plants';
export type { SuggestPlantsOptions } from './irrigation/plants';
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
export { NOOP_PROFILER, ROOT_SPAN, makeProfiler, report } from './irrigation/profile';
export {
	flattenSpans,
	formatLongestPath,
	formatReport,
	formatSpanTable,
	ms,
	reportRows
} from './irrigation/profile-text';
export type { SpanRow } from './irrigation/profile-text';
export type {
	CollectingProfiler,
	ProfileReport,
	ProfileStep,
	Profiler,
	SpanNode
} from './irrigation/profile';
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
export {
	LATERAL_CELL_M,
	LATERAL_MAX_RUN_M,
	LATERAL_PIPE_CLASS,
	buildLateralInput,
	lateralOrder,
	lateralStations,
	materializeLaterals,
	routeLaterals,
	stationFlowLpm
} from './irrigation/laterals';
export type {
	LateralHead,
	LateralNetwork,
	LateralOptions,
	LateralStation
} from './irrigation/laterals';
export {
	MAINLINE_LABEL,
	MAINLINE_PIPE_CLASS,
	MANIFOLD_MIN_TAP_M,
	MANIFOLD_NEAR_TAP_M,
	MAX_VALVE_BOXES,
	TRENCH_CELL_M,
	TRENCH_SHARED_NOTE,
	VALVES_PER_BOX,
	WIRE_LABEL,
	buildMainlineInput,
	cellCenter,
	emptyManifold,
	mainlineM,
	nearestDiggableCell,
	planManifold,
	sharedTrenchM,
	stationCentroid,
	trenchGrid,
	trenchPathM,
	valveBoxCount,
	valveBoxOf
} from './irrigation/manifold';
export type { Manifold, ManifoldOptions, MainlineRun, ValveBox } from './irrigation/manifold';
export {
	SHARES_NAMED,
	openGround,
	openGroundMask,
	recordTrench,
	trenchLedger,
	trenchSharingNote
} from './irrigation/trenches';
export type { OpenGround, TrenchLedger, TrenchShare } from './irrigation/trenches';
export { REMEDIATION_PASSES, buildPlan, dripInputFor } from './irrigation/plan';
export type { PlanOptions } from './irrigation/plan';
export {
	coarserClass,
	hydraulicMidpoint,
	remediateDrip,
	remediateLateral,
	upsizeCells
} from './irrigation/remediate';
export type {
	DripLadderOptions,
	LateralLadderOptions,
	Remediation,
	RemediationAttempt,
	Rung
} from './irrigation/remediate';
export {
	DRIP_SUPPLY_CLASS,
	MAINLINE_CONTACT_M,
	MAINLINE_TEE_ID,
	ORIGIN_SHORTLIST,
	SHADOW_NEAR_M,
	SHADOW_RUN_M,
	TAP_IN_SAMPLE_M,
	WIRE_COST_PER_M,
	applyOrigin,
	chooseOrigin,
	costOrigin,
	mainlineCells,
	mainlineContacts,
	mainlineLines,
	mainlinePolyline,
	mainlineShadows,
	originCandidates,
	remoteValveBox,
	spurCostField,
	supplyCostField,
	supplyPolylines,
	tapIntoMainline,
	validateSupplyAgainstMainline,
	zoneGroundCells
} from './irrigation/tap-in';
export type {
	OriginCandidate,
	OriginChoice,
	OriginCost,
	OriginKind,
	Shadow,
	SpurField,
	SupplyField,
	TappedIn
} from './irrigation/tap-in';
export { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard';
export { madronaYard, madronaZones } from './irrigation/fixtures/madrona-yard';
export { crescentYard, crescentZones } from './irrigation/fixtures/crescent-yard';
export { greenhouseLots, greenhouseZones } from './irrigation/fixtures/greenhouse-lots';
export {
	planHeadworks,
	headworksSummary,
	headworksWordLines,
	inSentence,
	HEADWORKS_GLYPHS,
	HEADWORKS_BOX,
	HEADWORKS_COL_STEP,
	HEADWORKS_ROW_STEP,
	HEADWORKS_WORD_ROOM,
	HEADWORKS_WORD_CHARS,
	REMOTE_VALVE_ROW,
	REMOTE_KIT_ROW,
	CONTROL_ZONE_ITEM,
	SOLENOID_ITEM,
	timerItem
} from './irrigation/headworks';
export type {
	Headworks,
	HeadworksInput,
	HeadworksPart,
	HeadworksPartKind
} from './irrigation/headworks';
export {
	GRAIN_EDGE_CELLS,
	GRAIN_SMOOTH_PASSES,
	boundaryTangentDeg,
	fold90,
	grainAt,
	grainAtPoint,
	grainField,
	grainFieldFor,
	offGrainCost,
	principalBearingDeg
} from './irrigation/grain';
export { stepDowns, validatePressureDomains } from './irrigation/pressure';
export type { PressureDomainOptions, StepDown } from './irrigation/pressure';
