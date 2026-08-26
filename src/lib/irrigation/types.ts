/**
 * Domain types for the irrigation planner.
 *
 * Conventions (every module in src/lib/irrigation follows these):
 * - Units are METERS in plan-local coordinates: x grows right, y grows DOWN
 *   (screen space — SVG renders these coordinates directly).
 * - Angles are DEGREES, measured from the +x axis, increasing CLOCKWISE on
 *   screen (which is the mathematically positive direction when y points down).
 * - Water volume is LITERS, application depth is MILLIMETERS.
 * - Flow is liters/minute (Lpm) for supply and heads, liters/hour (Lph) for
 *   drip emitters — matching how the hardware is actually labeled.
 * - Rings are simple polygons (no holes), vertices in order, NOT closed
 *   (first vertex is not repeated at the end).
 */

import type { Terrain } from './terrain';
import type { RegimeFit } from './regime';
import type { LateralNetwork } from './laterals';
import type { Manifold } from './manifold';
import type { Station } from './stations';
import type { Remediation } from './remediate';
import type { PipeClass } from './components';
import type { HoseZone } from './hose';

export type Vec2 = readonly [number, number];

/** Simple polygon boundary: ordered vertices, first not repeated at the end. */
export type Ring = Vec2[];

/** What a piece of ground is. Watering targets and rendering both key off this. */
export type PlotKind = 'lawn' | 'bed' | 'tree-well' | 'structure' | 'paving';

/**
 * What kind of thing is planted at a point. Coarse on purpose — the planner
 * needs to know how thirsty a plant is and how far apart its neighbors stand,
 * not its latin name.
 */
export type PlantKind = 'shrub' | 'tree' | 'perennial' | 'vegetable' | 'groundcover';

/**
 * One plant, standing at a point: the thing drip in the field actually waters.
 *
 * `flowLph` is what the plant WANTS at the emitter — liters/hour while its zone
 * runs — so what it asks for in a week is `flowLph` times the zone's runtime.
 * Defaults per kind live in `PLANT_FLOW_LPH` (catalog.ts); a plant carries its
 * own number so a specimen tree can ask for more than its neighbors.
 */
export interface Plant {
	/** Where it stands, plan meters. */
	at: Vec2;
	kind: PlantKind;
	/** What it draws while the zone runs, liters/hour. */
	flowLph: number;
}

/** One contiguous piece of the yard: a lawn, a bed, a tree well, the house, a path. */
export interface Plot {
	id: string;
	name: string;
	kind: PlotKind;
	ring: Ring;
	/**
	 * Height of a raised bed above grade, centimeters. `0` or `undefined` means
	 * at grade.
	 */
	raisedCm?: number;
	/**
	 * "Never trench here", said out loud rather than guessed from `kind`. A
	 * deck is off limits forever; a paving slab might be sleeved one day. Set
	 * it on any plot — a corner of lawn kept clear for a future pool counts
	 * just as much as the patio. See `isDiggable` in keep-out.ts, which is the
	 * only place this flag is read.
	 */
	keepOut?: boolean;
	/**
	 * The plants standing in this plot, when somebody has said where they are.
	 *
	 * A bed that names its plants is POINT demand — every plant asks for its own
	 * `flowLph` times the zone's runtime, and analysis.ts waters plants rather
	 * than square meters. A bed that names none is uniform area demand, exactly
	 * as it has always been, so every yard planned before this stays what it was.
	 */
	plants?: Plant[];
}

export type SoilTexture = 'sand' | 'loam' | 'clay';

/**
 * What you can actually measure at the house: pressure on a hose-bib gauge,
 * the size stamped on the water meter, and the buried line that feeds it.
 */
export interface SupplyMeasurement {
	/** Static (no-flow) pressure at the point of connection, kPa. */
	staticKPa: number;
	/** Nominal water-meter size, mm (15 = 5/8″, 20 = 3/4″, 25 = 1″). */
	meterSizeMm: 15 | 20 | 25;
	/** The service line from the meter to the point of connection. */
	serviceLine: {
		/** Inside diameter, mm. */
		diameterMm: number;
		material: 'pvc' | 'poly';
		/** Run length, meters. */
		lengthM: number;
	};
}

/** What that supply can safely give the irrigation system. */
export interface DesignCapacity {
	/** Flow the system may draw, liters/minute. */
	maxFlowLpm: number;
	/** Pressure left to work with at the point of connection, kPa. */
	workingKPa: number;
	/** Plain-voice explanation of what bound the numbers. */
	notes: string[];
}

/**
 * One place water comes OUT of the house — the thing a hose or a mainline
 * actually screws onto.
 *
 * A yard used to have exactly one, `Yard.poc`, and most still do. A
 * concrete-partitioned lot has several: a bib per pocket of dirt, because
 * nobody trenches under a slab to reach the strip on the other side of it.
 * They are not interchangeable — each one only reaches the ground it stands
 * on (see islands.ts), so which tap feeds a zone is a fact about the ground,
 * not a preference.
 *
 * `kind` is what it is at the wall: the `main-tap` is the point of connection
 * the whole system is designed off, and a `hose-bib` is a spigot on a branch
 * of the house plumbing. The distinction is real money — the main tap is
 * where the backflow preventer and the timer go — so it is said rather than
 * inferred from position in the list.
 */
export interface Tap {
	/** Where it stands, plan meters. */
	at: Vec2;
	kind: 'main-tap' | 'hose-bib';
	/** What may be drawn from it, liters/minute. */
	flowLpm: number;
	/** What it holds while that flow runs, kPa. */
	pressureKPa: number;
}

/** The property being planned. */
export interface Yard {
	id: string;
	name: string;
	/** Bounding size [width, height] in meters; all plot coordinates live in [0,w]x[0,h]. */
	size: Vec2;
	plots: Plot[];
	/**
	 * Point of connection — the spigot/valve manifold everything runs from.
	 *
	 * This is the MAIN tap and always has been. Where a yard names {@link
	 * Yard.taps} it is `taps[0].at`; where it does not, it is the only tap
	 * there is. Read it through `yardTaps` (supply.ts) rather than here, so a
	 * one-tap yard and a many-tap yard are the same shape to every caller.
	 */
	poc: Vec2;
	/** Flow available at the POC, liters/minute. Fallback when `supply` is absent. */
	supplyLpm: number;
	/**
	 * Measured supply at the house. When present, design capacity is derived
	 * from it (see supply.ts) instead of trusting `supplyLpm`.
	 */
	supply?: SupplyMeasurement;
	/**
	 * Every tap on the property, `taps[0]` being the main one at
	 * {@link Yard.poc}.
	 *
	 * Absent on a yard with one tap — which is every yard planned before
	 * T-025-01 — and `yardTaps` (supply.ts) synthesizes the single main tap
	 * from `poc`, `supplyLpm`/`supply` and the assumed static pressure, so
	 * nothing downstream has to know which kind of yard it is holding. Say it
	 * out loud only where there is more than one, or where a bib's own flow
	 * and pressure differ from the house's.
	 *
	 * Pipe cannot cross a slab, so a tap only feeds the island of diggable
	 * ground it stands on — see islands.ts, which is where that is decided.
	 */
	taps?: Tap[];
	/**
	 * How long the garden hose on the hook is, meters — the reach a patch
	 * beyond every trench is served within (hose.ts, T-025-02).
	 *
	 * Absent on every yard, which means the 25 ft coil {@link HOSE_LENGTH_M}
	 * assumes. Say it out loud only where the hose really is a different
	 * length; nothing here will plan a patch on a hose somebody has to go and
	 * buy first.
	 */
	hoseLengthM?: number;
	/**
	 * The lay of the land. Absent means flat — there is no zero-filled default
	 * terrain, so every module can treat `terrain === undefined` as "no slope
	 * to worry about".
	 */
	terrain?: Terrain;
	/**
	 * Places nothing may be trenched through that are not a plot at all — the
	 * septic field, the neighbor's tree roots, the strip the utility company
	 * keeps clear. Plain rings, no name and no kind; anything with a name and
	 * a kind is a plot carrying `keepOut` instead.
	 */
	keepOuts?: Ring[];
	soil: SoilTexture;
}

export type WateringMethod = 'spray' | 'rotor' | 'drip';

/** How often and how long a zone runs. */
export interface Regimen {
	/** Minutes per run. */
	minutes: number;
	/** Runs per week. */
	runsPerWeek: number;
}

/** A hydrozone: plots that share one valve and one schedule. */
export interface Hydrozone {
	id: string;
	name: string;
	method: WateringMethod;
	plotIds: string[];
	regimen: Regimen;
	/**
	 * These plants want to dry out between soakings — low-water natives and
	 * succulents, for which steady dampness is harm rather than care. Read by
	 * regime.ts; absent means the plots' kinds decide.
	 */
	lowWater?: boolean;
}

// ---------------------------------------------------------------------------
// Sprinklers (lawns)
// ---------------------------------------------------------------------------

/** A sprinkler head product: how far it throws and how hard it rains. */
export interface HeadModel {
	id: string;
	name: string;
	kind: Exclude<WateringMethod, 'drip'>;
	/** Throw radius in meters. Head-to-head spacing means lattice spacing <= this. */
	radiusM: number;
	/**
	 * Nominal field precipitation rate (mm/hr) when laid out head-to-head at
	 * full overlap — the number on the spec sheet, not the single-head peak.
	 */
	precipMmPerHr: number;
	/** Flow of a FULL-CIRCLE head at the nominal radiusM, liters/minute. Matched precipitation: flow scales with thrown area (radius²) and arc/360. */
	fullCircleFlowLpm: number;
	/**
	 * Nozzle throws available for this body (meters), smallest to largest.
	 * The layout engine picks the nozzle whose (adjustable) throw equals the
	 * lattice spacing, so each head's water ends at its neighbor heads.
	 */
	nozzleRadiiM: number[];
}

/** One placed sprinkler head. */
export interface SprinklerHead {
	id: string;
	zoneId: string;
	plotId: string;
	at: Vec2;
	modelId: string;
	/**
	 * This head's actual set throw, meters: its nozzle dialed to the lattice
	 * spacing so the stream ends at the neighboring heads (head-to-head).
	 */
	radiusM: number;
	/** Start of the watered arc, degrees (see angle convention above). */
	arcStartDeg: number;
	/** Angular width of the watered arc, degrees; 360 = full circle. */
	arcDeg: number;
	/** Matched-precipitation flow: fullCircleFlowLpm * (radiusM/model.radiusM)² * arcDeg / 360. */
	flowLpm: number;
}

/**
 * One ROW of heads, as the layout laid them.
 *
 * Heads are not scattered: they are placed in rows down a lawn's own frame
 * (heads.ts), and a hand-drawn plan runs ONE line through each of those rows.
 * The row is therefore carried out of the layout as data rather than left for
 * a router downstream to re-infer from a cloud of positions — re-clustering
 * would guess at a structure the placement pass already knows for certain, and
 * guess it differently every time the lattice moved a hand's width.
 *
 * A row is an axis, not a direction: the bearing says which way the line runs,
 * and running it the other way is the same row.
 */
export interface HeadRow {
	/**
	 * Which heads stand on it — indices into the head list this row belongs to,
	 * in order along the row.
	 */
	heads: number[];
	/** The bearing the row runs on, degrees (see the angle convention above). */
	bearingDeg: number;
}

/** The head layout for one zone. */
export interface SprinklerLayout {
	zoneId: string;
	modelId: string;
	heads: SprinklerHead[];
	/**
	 * The rows the heads were laid in, in order across the lawn — the structure
	 * {@link HeadRow} describes, indices into {@link heads}.
	 *
	 * Only the lawns that were LATTICED have rows: a curved boundary is paced
	 * out along its own arc and filled for coverage (heads.ts), and there is no
	 * row of anything in the result to run a line down. Empty is therefore a
	 * real answer, and it means "this zone has no rows", not "nobody looked".
	 */
	rows: HeadRow[];
	/** Actual lattice spacing used per axis after stretch-to-fit, meters (max across plots). */
	spacingM: number;
	/**
	 * True when a lawn in this zone is narrower than two of the smallest
	 * nozzle's throws, so no aim keeps the water on the grass. The layout
	 * places no heads on that lawn and `notes` says which one and why — it
	 * wants drip, not a row of oversprayers.
	 */
	tooNarrowForSpray?: boolean;
	notes: string[];
}

// ---------------------------------------------------------------------------
// Drip (beds, tree wells) — laid out by the banded WFC solver
// ---------------------------------------------------------------------------

/** A raster of cells over (part of) the yard. Cell (c,r) covers origin + [c,r]*cellM .. +cellM. */
export interface GridSpec {
	origin: Vec2;
	cellM: number;
	cols: number;
	rows: number;
}

/** Bitmask for tubing connections out of a cell. */
export const N = 1,
	E = 2,
	S = 4,
	W = 8;

/** One cell of laid tubing. */
export interface DripCell {
	col: number;
	row: number;
	/** Bitmask of N/E/S/W tubing connections. */
	connections: number;
	/**
	 * Distance band from the source, counted in cells. Band 0 is the source.
	 * Every non-source pipe cell has exactly one connected neighbor at band-1
	 * (its parent) — this is what guarantees the network is a connected tree.
	 */
	band: number;
	/** True if this cell hosts a drip emitter. */
	emitter: boolean;
	/**
	 * What this emitter discharges, liters/hour, when it differs from the
	 * network's default `emitterLph` — an in-bed cell is a dripline outlet
	 * (2.2 Lph) where a tree well is a point emitter. Decided once, in
	 * `buildDripInput`, which is the only layer that knows which plot a cell
	 * sits in; everything downstream reads it through `emitterFlowLph`.
	 * Absent means "the network default", so a hand-built cell stays valid.
	 */
	emitterLph?: number;
	/**
	 * What the pipe THROUGH this cell is made of, when it is not the class the
	 * rest of the run is laid in. Written by the remediation ladder's upsize
	 * rung (remediate.ts) when a run's trunk spine has to be a size coarser to
	 * hold its pressure, and read by `materialize` — so the parts list buys the
	 * bigger pipe and the audit walks it at the bigger bore.
	 *
	 * Absent means "whatever the run is laid in", so a hand-built cell and
	 * every network laid before T-016-03 stays exactly as it was.
	 */
	pipeClass?: PipeClass;
}

/**
 * What one emitter cell puts out, liters/hour — the single answer every
 * consumer (analysis, stations, materialization) reads, so the heatmap, the
 * valve draw and the parts list can never disagree about the same dripper.
 */
export function emitterFlowLph(net: DripNetwork, cell: DripCell): number {
	return cell.emitterLph ?? net.emitterLph;
}

/**
 * One junction-to-junction run as it was PLANNED, before any raster saw it.
 *
 * A run routed in the open (open-tree.ts) is a continuous polyline chosen on
 * true Euclidean distances over ground that may be dug. The cells it rasterizes
 * to are what `validateNetwork` checks — tree, bands, diggability — and this is
 * what actually gets built: the parts list, the installer's score, the fittings
 * and the drawing all read the polyline, not the staircase of cells under it.
 *
 * `from` and `to` name the cells the run's two ends fall in, which is how a
 * consumer walking the network's cells finds the route belonging to a run.
 */
export interface DripRoute {
	from: { col: number; row: number };
	to: { col: number; row: number };
	/** The run, source end first. Both ends are the cell centers of `from`/`to`. */
	points: Vec2[];
}

/**
 * One leg of a RETURN HEADER — the run that closes a looped ladder (T-020-03).
 *
 * A looped bed has a header at BOTH ends of its rows: every row is fed from
 * two sides at once, so the worst path down it is half as long and carries
 * half the flow. That is a genuinely better hydraulic shape, and it is also a
 * LOOP — and a `DripNetwork` is a tree, which is what `validateNetwork`
 * enforces cell by cell and what every band, parent and flow rollup in this
 * folder rests on.
 *
 * So a looped network is modelled as the tree the validator already accepts
 * (the open ladder: one header, rows hanging off it) plus this marked list of
 * the return header's legs. The legs are PIPE — they are bought, they are
 * drawn, they are dug, and they are priced into `installerScore` — but they
 * carry no cells and no bands, so the band walk never sees them and the tree
 * contract is untouched. Where the pressure they buy is spent is
 * `worstPathLossKPa` (feed-point.ts), which prices a closed row as fed from
 * both ends.
 *
 * `from` and `to` name the cells the leg's two ends fall in, exactly as
 * {@link DripRoute} does, so a consumer walking the network's cells can find
 * the leg that lands on one.
 */
export interface ClosureSegment {
	from: { col: number; row: number };
	to: { col: number; row: number };
	/** The leg as it is laid, `from` end first. */
	points: Vec2[];
	/** What it lays, meters — the arc of `points`, not a cell count. */
	lengthM: number;
	/**
	 * The fitting cut in where this leg STARTS, when this leg is the one that
	 * buys it — the closing fitting at the near end of a return header. Absent
	 * where the joint belongs to the leg before it, and where the leg simply
	 * carries a row on and there is no joint at all.
	 */
	startFitting?: 'elbow' | 'tee';
	/**
	 * The fitting cut in where this leg LANDS: a tee at every row end the return
	 * header carries on past, and the closing elbow where it stops. Absent where
	 * the leg lands on nothing that has to be cut.
	 */
	endFitting?: 'elbow' | 'tee';
}

/** A solved drip network for one zone. */
export interface DripNetwork {
	zoneId: string;
	grid: GridSpec;
	/** Cell coordinates of the band-0 source. */
	source: { col: number; row: number };
	/** Only cells that carry tubing. */
	cells: DripCell[];
	/** Flow of each emitter, liters/hour. */
	emitterLph: number;
	/** Total tubing length walked cell to cell on the grid, meters. */
	tubingM: number;
	/**
	 * What the same network really lays once each run is pulled taut inside
	 * its own corridor, meters — the honest Euclidean figure the parts list
	 * and the installer's score price (see taut.ts). Absent on a hand-built
	 * network that was never measured, and every reader falls back to
	 * `tubingM` when it is.
	 */
	tautM?: number;
	/**
	 * The continuous runs this network was planned as, where it was planned in
	 * the open (open-tree.ts). Absent on a network the grid router laid, and
	 * every reader falls back to pulling each run taut inside its own corridor
	 * exactly as it did before — see `networkPolylines` in taut.ts, which is the
	 * one place the choice is made.
	 */
	routes?: DripRoute[];
	/**
	 * The return header that closes this network into a looped ladder, leg by
	 * leg — see {@link ClosureSegment}. Absent on every open layout, which is
	 * every layout this planner laid before T-020-03, and a reader that does
	 * not know about loops simply never sees one.
	 */
	closureSegments?: ClosureSegment[];
	fittings: { elbows: number; tees: number; crosses: number };
	/**
	 * Set where this network is a WANDERING LINE (wandering.ts): one continuous
	 * coil from the valve, walked plant to plant, with a button dripper punched
	 * in at each stop rather than a uniform lattice of outlets over the bed.
	 *
	 * It is the discriminator the layers downstream need, and there is nothing
	 * else in a `DripNetwork` that says it: the parts list buys drippers instead
	 * of tape outlets, the drawing names the line "drip line, drippers at
	 * plants", and the counts here are what a reader is owed about a layout
	 * whose whole claim is that it costs no fittings. Absent on every other
	 * network, and every reader treats absent as "the layout it always was".
	 */
	wanderingLine?: {
		/** Plants the line itself stops at, in the order water reaches them. */
		visits: number;
		/** Button drippers punched in altogether — one or two per plant. */
		drippers: number;
		/** Plants reached by a short 6 mm spur because the coil could not bend into them. */
		spurs: number;
		/** How many branches the tour was laid as; 1 is the shipped shape. */
		branches: number;
		/** Tees the pressure-and-length ladder earned by splitting the tour: `branches - 1`. */
		earnedTees: number;
	};
	/** Solver attempts consumed (restarts + samples). */
	attempts: number;
	notes: string[];
}

// ---------------------------------------------------------------------------
// Water analysis
// ---------------------------------------------------------------------------

/** Weekly applied-water raster. */
export interface AnalysisGrid extends GridSpec {
	/** mm of water per week per cell, row-major (r * cols + c). NaN = outside every watered plot. */
	mmPerWeek: Float32Array;
}

export type ZoneVerdict = 'under' | 'ok' | 'over';

/** How one zone's watering came out. */
export interface ZoneStats {
	zoneId: string;
	/** Depth stats over the zone's plot area, mm/week. */
	minMm: number;
	avgMm: number;
	maxMm: number;
	/**
	 * Lower-quartile distribution uniformity (industry DU_LQ): mean of the
	 * driest quarter divided by the overall mean. 1.0 = perfectly even;
	 * 0.7+ is considered good for sprinklers.
	 */
	duLq: number;
	/** Total water this zone puts down in a week, liters. */
	litersPerWeek: number;
	/** Instantaneous demand while the zone runs, liters/minute. */
	flowLpm: number;
	/** What its plots want, mm/week (from PlotKind targets). */
	targetMmPerWeek: number;
	verdict: ZoneVerdict;
	/**
	 * How the zone's moisture over time read against the regime its plants
	 * want (regime.ts). Present only when a moisture series was available to
	 * score — the depth verdict above stands on its own without it.
	 */
	regimeFit?: RegimeFit;
	/** Frames of regime stress behind {@link ZoneStats.regimeFit}; same condition. */
	stressFrames?: number;
	/**
	 * How the zone's plants did, one by one — present only where a plot in the
	 * zone names any. mm/week above still says what landed over the ground; this
	 * says whether the plants that ground holds actually got a drink.
	 */
	plantWater?: PlantTally;
	notes: string[];
}

/** What one plant asked for and what reached it, over a week. */
export interface PlantWater {
	/** The plot the plant stands in. */
	plotId: string;
	/** Its position in that plot's `plants` list. */
	index: number;
	at: Vec2;
	kind: PlantKind;
	/** Liters a week it asks for: `flowLph` times the zone's runtime. */
	wantedL: number;
	/** Liters a week that actually reach it — the emitters near enough to count. */
	gotL: number;
	/** `gotL / wantedL`; 0 when nothing reaches it. */
	share: number;
	/** True once `share` is within `TARGET_TOLERANCE` of a full drink. */
	watered: boolean;
}

/** The zone's plants added up — "14 of 15 plants fully watered". */
export interface PlantTally {
	/** Plants in the zone. */
	total: number;
	/** How many of them came out `watered`. */
	watered: number;
	/** What they all ask for together, liters/week. */
	wantedLPerWeek: number;
	/** What all of them get together, liters/week. */
	gotLPerWeek: number;
	/** Every plant, plot by plot in zone order, then in the plot's own order. */
	plants: PlantWater[];
}

export interface WaterReport {
	grid: AnalysisGrid;
	zones: ZoneStats[];
}

// ---------------------------------------------------------------------------
// The whole plan
// ---------------------------------------------------------------------------

export interface IrrigationPlan {
	yard: Yard;
	zones: Hydrozone[];
	sprinklers: SprinklerLayout[];
	dripNets: DripNetwork[];
	/**
	 * The pipe from each sprinkler valve out to its heads, one entry per
	 * sprinkler station (laterals.ts). Pipe only — a lateral carries no
	 * emitters, so the water report never sees these.
	 */
	laterals: LateralNetwork[];
	/**
	 * Where the valves sit and the buried mainline that feeds them
	 * (manifold.ts). Every "how far along the ground is it?" question — wire
	 * length, trench meters, mainline pipe — is answered from here.
	 */
	manifold: Manifold;
	/**
	 * The valves the yard was actually planned around (stations.ts). Read this
	 * rather than cutting your own: where the remediation ladder split a zone
	 * (T-016-03) the cut here is the ladder's, not the banding's, and the
	 * program, the electrical and the valve boxes are all built off it.
	 *
	 * `buildPlan` always sets it; absent on a hand-built plan that never cut
	 * any, and a reader falls back to `buildStations` exactly as it did before.
	 */
	stations?: Station[];
	/**
	 * What the remediation ladder did about every run that failed its hydraulic
	 * audit, in the order it was walked (remediate.ts). Empty on a yard where
	 * nothing failed, which is the ordinary case, and absent on a hand-built
	 * plan that was never audited at all.
	 */
	remediations?: Remediation[];
	/**
	 * The independent systems this yard was planned as, one per island of
	 * diggable ground that carries planting (islands.ts, T-025-01).
	 *
	 * Absent on the ordinary yard, where every zone and the tap stand on one
	 * connected piece of ground and the plan above IS the system. Present only
	 * where a slab cuts the ground in two: then every field above is the whole
	 * yard's — every head, every net, every valve — and `systems` is how you
	 * ask about one patch. {@link IrrigationPlan.manifold} in that case is the
	 * MAIN tap's, because a plan carries one; the others are on their systems.
	 */
	systems?: IslandSystem[];
	/**
	 * The patches this yard waters off a hose rather than off pipe (hose.ts,
	 * T-025-02) — the same objects hanging on {@link IslandSystem.hose},
	 * gathered so a caller drawing the hose runs or listing their parts need
	 * not walk the systems.
	 *
	 * Absent on the ordinary yard, where nothing is on a hose.
	 */
	hoseZones?: HoseZone[];
	report: WaterReport;
}

/**
 * One island's whole irrigation system: its tap, its valves, its timer, its
 * pipe — planned as if the rest of the property were not there, because as far
 * as a trencher is concerned it is not.
 *
 * `plan` is a complete {@link IrrigationPlan} in its own right, planned off a
 * yard whose only tap is this island's. That is what lets the validator, the
 * pressure-domain check, the hydraulic audit and the blast radius all be asked
 * of one patch ALONE with no new code: they take a plan, and this is a plan.
 * It is `null` on an island with planting and no tap, where there is no system
 * to build and {@link IslandSystem.notes} says so.
 */
export interface IslandSystem {
	/** `island-1`, `island-2` — the island this system waters (islands.ts). */
	islandId: string;
	/** The tap it runs from, or null where the island has none. */
	tap: Tap | null;
	/** The zones on this island, split per patch where one spans two. */
	zones: Hydrozone[];
	/** The system, or null where there is no water on this ground. */
	plan: IrrigationPlan | null;
	/**
	 * True where this island is wired back to the main controller — which is
	 * only ever the island the main tap stands on, because wire is trenched in
	 * the pipe's own ditch and cannot cross the slab either. False elsewhere,
	 * and elsewhere runs on battery hose-end timers at the bib.
	 */
	wired: boolean;
	/**
	 * Set where this patch is on the HOSE TIER (hose.ts, T-025-02): watered
	 * overland off a bib within hose reach, through a battery timer and a drip
	 * kit staked into the ground, rather than off buried pipe.
	 *
	 * {@link IslandSystem.tap} in that case is the hose END standing on the
	 * patch, which is where the water really arrives, and `plan` is the
	 * ordinary plan laid off it. Absent on every piped patch, and a reader that
	 * does not know about hoses sees a normal system fed by a normal bib.
	 */
	hose?: HoseZone;
	/** What a person should know about this patch, in plain words. */
	notes: string[];
}
