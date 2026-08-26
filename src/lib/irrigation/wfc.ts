/**
 * Banded wave-function-collapse drip-network solver.
 *
 * The tile model: every grid cell is either BLANK or PIPE(mask, band, parent
 * direction). The parent direction is baked into the tile itself, which turns
 * the "exactly one connected neighbor at band-1" rule into a plain binary
 * edge constraint — so an ordinary observe/propagate WFC with restarts is
 * enough, no global machinery:
 *
 * - Edge pairing: a cell's E bit is set iff its east neighbor's W bit is set
 *   (and never points off-grid or at an impassable cell).
 * - Band step: pipe cells joined by an edge differ in band by exactly 1.
 * - Parent rule: the tile's parent edge leads to band-1; every other
 *   connected edge is a child edge leading to band+1 whose far tile's parent
 *   points back. The source is the only tile with no parent, at band 0.
 *   Bands strictly decrease along parent chains, so every pipe cell hangs off
 *   the source and the network is a tree.
 *
 * Bands are stored as OFFSETS above the cell's BFS distance from the source
 * (band = bfs + offset, offset in [0, 6]) which keeps per-cell domains small
 * and, because the grid is bipartite, lets arc consistency prune the
 * odd-parity offsets that can never reach the source.
 */
import type { DripCell, DripNetwork, GridSpec, Hydrozone, Ring, Vec2, Yard } from './types';
import { E, emitterFlowLph, N, S, W } from './types';
import { EMITTER_LPH, EMITTER_SPACING_M, MAX_RUN_M, WETTED_RADIUS_M } from './catalog';
import { TAPE_SPEC } from './components';
import { TAPE_ROW_SPACING_M } from './tape';
import { dist, makeRng, pointInRing, ringCentroid } from './geometry';
import { TWIST_COST, excessTurnDeg, yardGrainField } from './grain';
import type { GrainField } from './grain';
import type { RunRisk } from './risk';

export { TWIST_COST } from './grain';
import type { LayingMeters } from './laying';
import {
	DIG_COST_PER_M,
	LAYING_COST_PER_M,
	addLaying,
	layingContext,
	layingCostM,
	noLayingMeters,
	polylineLaying
} from './laying';

export {
	DIG_COST_PER_M,
	LAYING_COST_PER_M,
	SLEEVE_COST_PER_M,
	SURFACE_COST_PER_M,
	TEE_IN_ASSEMBLY,
	layingContext
} from './laying';
import {
	BEARING_FAMILY_COST,
	FREE_BEARING_FAMILIES,
	PASS_BEARING_TOLERANCE_DEG,
	PASS_SETUP_COST,
	SHORT_PASS_FACTOR,
	bearingFamilyCostM,
	networkPasses,
	passCostM
} from './passes';

export {
	BEARING_FAMILY_COST,
	FREE_BEARING_FAMILIES,
	MIN_MACHINE_PASS_M,
	PASS_BEARING_TOLERANCE_DEG,
	PASS_SETUP_COST,
	SHORT_PASS_FACTOR,
	bearingFamilies,
	bearingFamilyCostM,
	digPasses,
	digDayNote,
	networkPasses,
	passCostM,
	splitPasses
} from './passes';
export type { BearingFamily, Pass } from './passes';
import { isLayable, layableMask } from './keep-out';
import { elevationAt } from './terrain';
import { nearestOnLines, networkPolylines, servingCell, tautNote, withTautMeters } from './taut';
import { classifyTautCorners } from './bends';
import { improveSteiner, routeSteiner } from './steiner';
import type { PortalGate } from './portals';
import type { PipeClass } from './components';
import { bandExcessKPa } from './feed-point';
import { tapPressureKPa } from './supply';

export interface DripInput {
	zoneId: string;
	grid: GridSpec; // over the whole yard
	passable: Uint8Array; // row-major r*cols+c; 1 = tubing may occupy
	/**
	 * True on a LOW-PRESSURE network whose line may cross hard standing ON
	 * GRADE — drip tube over a walk, pinned at the edges, because nothing has
	 * to be dug for it. The passability mask is then `layableMask` rather than
	 * `diggableMask` (keep-out.ts), and `validateNetwork` re-asks `isLayable`
	 * with the same answer in hand. Absent or false, everything is exactly the
	 * trench-only world it always was: pressurized runs never set this.
	 */
	surfaceCross?: boolean;
	source: { col: number; row: number };
	/**
	 * Cells that MUST be pipe, flagged emitter. `lph` overrides `emitterLph`
	 * for that one cell — an in-bed cell is a dripline outlet, a tree well a
	 * point emitter — and rides through to `DripCell.emitterLph`.
	 */
	emitters: Array<{
		col: number;
		row: number;
		lph?: number;
		/**
		 * Where the DEVICE really stands, in plan meters — not the cell center.
		 * Read only alongside `reachM`; absent, the cell is the whole answer, as
		 * it always was.
		 */
		at?: Vec2;
		/**
		 * How far the pipe may stop SHORT of `at` and still have reached it,
		 * meters — the flexible tail between the run and the device covers the
		 * rest (components.ts `SWING_PIPE_MAX_M`, T-023-01). Absent or 0 pins
		 * the terminal to its own cell, which is what every drip emitter wants:
		 * a dripper sits on the line.
		 *
		 * A relaxed terminal is a DISK, not a point. The open planner
		 * (open-tree.ts) is the router that reads it — it chooses topology in
		 * continuous space, so a disk is a thing it can hold a straight run
		 * through. The grid router pins every terminal to its cell whatever this
		 * says, which is the conservative answer and the fallback.
		 */
		reachM?: number;
	}>;
	/**
	 * The head ROWS this run feeds, where the caller had a layout to read them
	 * off (heads.ts `HeadRow`, carried through laterals.ts) — indices into
	 * {@link emitters}, in order along each row, and the bearing the row runs
	 * on.
	 *
	 * A sprinkler layout places its heads in ROWS and then routing used to
	 * forget it, treating them as loose terminals and splitting a row with a
	 * connector in the middle of the lawn. The rows ride along so the one
	 * router that lays a line down each of them (row-lines.ts) reads the
	 * structure rather than re-inferring it from where the heads happen to
	 * stand. Two heads sharing one cell share one emitter, so a row names that
	 * emitter once.
	 *
	 * Routing only, and only by that router: no hard rule, no domain and no
	 * validator reads it, and absent leaves every router exactly as it was.
	 */
	headRows?: Array<{ emitters: number[]; bearingDeg: number }>;
	maxBands: number;
	emitterLph: number;
	/**
	 * The BEDS this zone waters, in plan meters — the boundaries the emitter
	 * lattice was cut out of, and the row spacing and wetted footprint their
	 * soil asks for.
	 *
	 * The grid alone cannot say whether a bed curves: a raster of a crescent
	 * and a raster of a staircase look the same from inside the cells. So the
	 * rings ride along, and the one router that lays rows rather than searching
	 * for them (strips.ts) reads depth from the boundary off them — which is
	 * exactly the offset-curve field a person lays dripline along in a curved
	 * border. Absent leaves every router exactly as it was.
	 */
	bed?: {
		/** One ring per bed plot in the zone, in `yard.plots` order. */
		rings: Ring[];
		/** Nominal spacing between rows across a bed, meters (tape.ts). */
		rowSpacingM: number;
		/** How far one outlet wets sideways, meters (catalog.ts). */
		wettedRadiusM: number;
	};
	/**
	 * Per-cell, per-direction sampling multipliers, length `cols * rows * 4`,
	 * indexed `(r * cols + c) * 4 + dir` with dir in `DIR_BITS` order (N,E,S,W).
	 * A pipe tile's weight in a cell is multiplied by the factor of EVERY
	 * direction in its connection mask, so a tile is depressed once per
	 * unwanted leg. 1.0 is neutral; absent leaves the solver exactly as it was.
	 *
	 * This is weight shaping only — it changes which valid layout is likely,
	 * never which layouts are valid. No hard rule reads it.
	 */
	perCellWeight?: Float32Array;
	/**
	 * Ground earlier networks in this yard already opened, row-major
	 * `r * cols + c`, in two levels: **2** = a trench runs through this very
	 * cell, **1** = a trench runs within one cell of it, 0 = fresh ground.
	 * Built by trenches.ts, which knows the order the yard's networks are
	 * routed in.
	 *
	 * The two levels are not the same offer. A cell already open is a cell
	 * nobody digs again, so it is cheap to route through ({@link SHARED_COST}
	 * in the deterministic router) and its meters come off the shipped
	 * network's score. A cell BESIDE an open one saves no digging on its own —
	 * it is simply where a run heading for the shared corridor is likely to
	 * pass — so it only gets the sampling boost.
	 *
	 * Both levels sample at {@link SHARED_TRENCH_WEIGHT} of their flat weight,
	 * composed onto trunk bias and slope shaping rather than replacing either.
	 * Preference only: no hard rule reads it, and the validator never sees it.
	 */
	openGround?: Uint8Array;
	/**
	 * Ground height at each cell center, meters, row-major (`r * cols + c`).
	 * Read only to note how far a zone's emitters spread in elevation.
	 */
	cellElevationM?: Float32Array;
	samples?: number; // successful solves to collect, pick best (default 6)
	maxAttempts?: number; // total restart budget across samples (default 60)
	seed?: number; // default 1
	/**
	 * What a parallel run costs when scoring a sample, overriding
	 * {@link PARALLEL_RUN_PENALTY}. Only a test wanting the no-penalty control
	 * solve has any business setting this; leaving it absent is the shipping
	 * behavior. Scoring only — no hard rule reads it.
	 */
	parallelRunPenalty?: number;
	/**
	 * How much more tubing than the greedy Steiner baseline a sample may spend
	 * and still ship, overriding {@link TUBING_BOUND}. `Infinity` turns the
	 * deterministic fallback off, which is what a test comparing two sampled
	 * networks wants and what nothing shipping a plan wants.
	 */
	tubingBound?: number;
	/**
	 * Which price list every selector routing this input chooses by:
	 * `installer` (the default and the shipping behavior — see
	 * {@link installerScore}) or `surveyor`, the meters-on-a-plan price list
	 * {@link scoreNetwork} charges and everything here used to be chosen by.
	 *
	 * Only a test standing up the pre-T-014-01 control has any business setting
	 * this. Scoring only: no hard rule, no domain and no validator reads it, so
	 * both arms explore exactly the same networks and differ only in which one
	 * they keep.
	 */
	selectBy?: 'installer' | 'surveyor';
	/**
	 * What a direction change costs the deterministic router's fan-out,
	 * overriding {@link TURN_COST}. A non-negative INTEGER, like every other
	 * price on that grid — a fraction would put the priority queue's comparisons
	 * at the mercy of a rounding bit and cost the router its determinism.
	 *
	 * Only a test standing up the pre-T-014-02 control (`turnCost: 0`, the
	 * turn-blind Dijkstra) has any business setting this. Routing only: no hard
	 * rule, no domain and no validator reads it, and the banded-WFC solver does
	 * not read it at all.
	 */
	turnCost?: number;
	/**
	 * What a meter across the grain of the ground costs this run on top of
	 * itself, overriding {@link GRAIN_WEIGHT} — the multiplier every free-space
	 * leg is priced by (grain.ts, freespace.ts).
	 *
	 * Only a test standing up the pre-T-021-02 control (`grainWeight: 0`, the
	 * grain-blind router) has any business setting this. Routing only: no hard
	 * rule, no domain and no validator reads it, and the banded-WFC solver does
	 * not read it at all.
	 */
	grainWeight?: number;
	/**
	 * The trees this run is laid among, and what a meter under one costs it
	 * (risk.ts) — `RISK_COST_FACTOR` on the pressurized runs that pay it, and
	 * absent, which is risk-blind, on everything else.
	 *
	 * Drip is exempt on purpose and risk.ts says why at length: dripline lies
	 * on the bed under the mulch, so a root does not crush it and a split is
	 * mended standing up. Only the callers laying pressurized pipe — the
	 * mainline (manifold.ts) and the sprinkler laterals (laterals.ts) — set it,
	 * and a test standing up the pre-T-023-02 control sets it back to 1.
	 *
	 * Routing only: no hard rule, no domain and no validator reads it, and the
	 * banded-WFC solver does not read it at all.
	 */
	risk?: RunRisk;
	/**
	 * The grain of the yard this run is laid in (grain.ts), where the caller
	 * had a yard to read it from — `buildDripInput` sets it, a hand-built input
	 * in a test may not.
	 *
	 * SCORING only, and only where two layouts of the same run are compared as
	 * the POLYLINES they are really laid as: the open-versus-looped ladder duel
	 * in strips.ts. It is deliberately NOT read by {@link scoreFor}, because
	 * the deterministic router's refinement pass judges candidate trees from
	 * their cells (`stateScore` in steiner.ts) where there is no polyline to
	 * read a turn off — and half a pass on one price list and half on another
	 * is worse than a pass that never charges the twist at all.
	 */
	grain?: GrainField;
	/**
	 * The yard this run is laid in, where the caller had one — `buildDripInput`
	 * sets it, a hand-built input in a test may not.
	 *
	 * SCORING only, and read for exactly one thing: what each meter costs to
	 * LAY (laying.ts) — a bed meter uncoiled on grade, a trenched meter, a
	 * crossing that has to be sleeved. Like {@link grain} it is deliberately
	 * NOT read by {@link scoreFor}: the deterministic router's refinement pass
	 * judges candidate trees from their cells (`stateScore` in steiner.ts),
	 * where there is no polyline to read the ground under, and half a pass on
	 * one price list and half on another is worse than a pass that prices every
	 * meter plainly throughout.
	 */
	yard?: Yard;
	/**
	 * Where this run is allowed to cross into the ground its zone waters
	 * (portals.ts). One portal cell per area of the zone, decided before the
	 * run is routed; the deterministic router refuses every crossing step that
	 * is not that cell, so a lawn is entered once and branched inside rather
	 * than walked into three times over.
	 *
	 * Routing only, and only by the deterministic router: the banded-WFC solver
	 * does not read it, and no validator does either — a network is still
	 * judged a tree by the same rules whether it was gated or not.
	 */
	portals?: PortalGate;
	/**
	 * The pressure rail (T-016-03): the most friction this run's pipe may eat
	 * on the way to anything it waters, and the flow to price that friction at.
	 *
	 * A band is a cell of distance from the source, so at a fixed flow the
	 * friction down to a cell is a fixed price per band — which makes "no path
	 * may lose more than the zone's whole budget" the same KIND of rule as
	 * `maxBands`, and it is enforced in the same place: the deterministic
	 * router refuses to attach a cell past the ceiling, in the greedy build and
	 * in the refinement sweeps alike. `flowLph` is the run's WHOLE flow, which
	 * is the worst thing any one segment of it could be carrying, so the rail
	 * is a bound and never an estimate.
	 *
	 * Routing only, and only by the deterministic router: the banded-WFC solver
	 * does not read it, and no validator does either — the rail changes which
	 * trees exist, never what makes a tree valid.
	 */
	lossRail?: { cls: PipeClass; flowLph: number; budgetKPa: number };
}

/**
 * What a network is fed at, and in what, so its PRESSURE can be priced as well
 * as its pipe (T-016-02).
 *
 * Deliberately not a field of {@link DripInput}. The deterministic router's
 * refinement pass judges candidate trees with an incremental score of its own
 * that never builds a network to ask, and a term needing a whole tree walked
 * cannot live there. So pressure is asked of a FINISHED layout, by the caller
 * choosing between finished layouts — the feed-point pass in feed-choice.ts —
 * and the router below it keeps optimizing the pipe.
 */
export interface PressureContext {
	/** The pipe class the run is laid in. */
	cls: PipeClass;
	/** Pressure at the network's source, kPa. */
	inletKPa: number;
}

// ---------------------------------------------------------------------------
// Directions and the global tile table
// ---------------------------------------------------------------------------

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const; // N E S W column deltas
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1
const OPP = [2, 3, 0, 1] as const;
const DIR_NAME = 'NESW';

/** Band offsets above BFS distance a pipe cell may take: 0..OFFS-1. */
const OFFS = 7;
/** Working-region corridor half-width around the source->emitter BFS paths. */
const CORRIDOR_MARGIN = 3;

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

/** (mask, parent) combos: parent in the mask for ordinary cells, -1 for the source. */
const COMBOS: { mask: number; parent: number }[] = [];
for (let mask = 1; mask <= 15; mask++)
	for (let d = 0; d < 4; d++) if (mask & DIR_BITS[d]) COMBOS.push({ mask, parent: d });
const SOURCE_COMBO_START = COMBOS.length; // 32
for (let mask = 1; mask <= 15; mask++) COMBOS.push({ mask, parent: -1 });

/** Tile 0 = BLANK; tile 1 + comboIdx*OFFS + offset = pipe. */
const TILE_COUNT = 1 + COMBOS.length * OFFS;
const NW = (TILE_COUNT + 31) >> 5; // 32-bit words per domain bitset

const TILE_MASK = new Uint8Array(TILE_COUNT);
const TILE_PARENT = new Int8Array(TILE_COUNT); // -2 blank, -1 source (no parent)
const TILE_OFF = new Uint8Array(TILE_COUNT);
TILE_PARENT[0] = -2;
for (let ci = 0; ci < COMBOS.length; ci++)
	for (let o = 0; o < OFFS; o++) {
		const t = 1 + ci * OFFS + o;
		TILE_MASK[t] = COMBOS[ci].mask;
		TILE_PARENT[t] = COMBOS[ci].parent;
		TILE_OFF[t] = o;
	}

const newBitset = (): Uint32Array => new Uint32Array(NW);
const setBit = (bs: Uint32Array, t: number): void => {
	bs[t >> 5] |= 1 << (t & 31);
};

/** Per direction: BLANK plus pipe tiles WITHOUT that bit. */
const T_NO: Uint32Array[] = [];
/** Per direction and offset: tiles with that bit set whose parent IS that direction. */
const T_PAR: Uint32Array[][] = [];
/** Per direction and offset: tiles with that bit set whose parent is NOT that direction. */
const T_CHILD: Uint32Array[][] = [];
for (let d = 0; d < 4; d++) {
	const no = newBitset();
	setBit(no, 0);
	const par: Uint32Array[] = [];
	const child: Uint32Array[] = [];
	for (let o = 0; o < OFFS; o++) {
		par.push(newBitset());
		child.push(newBitset());
	}
	for (let t = 1; t < TILE_COUNT; t++) {
		if (TILE_MASK[t] & DIR_BITS[d]) {
			if (TILE_PARENT[t] === d) setBit(par[TILE_OFF[t]], t);
			else setBit(child[TILE_OFF[t]], t);
		} else setBit(no, t);
	}
	T_NO.push(no);
	T_PAR.push(par);
	T_CHILD.push(child);
}

/** Per mask 1..15: all pipe tiles with exactly that mask (any parent, any offset). */
const T_OFMASK: Uint32Array[] = [newBitset()];
for (let mask = 1; mask <= 15; mask++) {
	const bs = newBitset();
	for (let t = 1; t < TILE_COUNT; t++) if (TILE_MASK[t] === mask) setBit(bs, t);
	T_OFMASK.push(bs);
}

/**
 * The contour threshold. Rain Bird's slope rule is "run laterals along the
 * contours, never straight up the hill" (irrigation-numbers.md, Slopes); this
 * ticket reads "up the hill" as a grade steeper than **8 degrees**, i.e. a
 * rise/run of **tan 8 deg ~= 0.1405** between two neighboring cell centers.
 */
export const CONTOUR_GRADE = Math.tan((8 * Math.PI) / 180); // ~= 0.1405

/**
 * What a steeper-than-contour direction is worth when sampling: **0.15** of
 * its flat weight. A preference, not a ban — the solver will still run a pipe
 * straight down a bank when that is the only way to reach an emitter.
 */
export const STEEP_WEIGHT = 0.15;

/**
 * How much elevation a zone's emitters may span before the plan should split
 * the bottom off: **3 m** (10 ft of dripline elevation change, irrigation
 * -numbers.md, Slopes). Past that the low emitters sit under so much extra
 * head that one valve cannot serve the whole run evenly.
 */
export const ZONE_ELEVATION_SPAN_M = 3;

const BLANK_WEIGHT = 20;
function maskWeight(mask: number): number {
	const p = popc4(mask);
	if (p === 1) return 4;
	// Straight continuation is strongly preferred over turning (14:1): poly
	// runs want long straight pulls, and staircase zigzags read as noise on
	// the plan. Turns still happen wherever constraints demand them.
	if (p === 2) return mask === (N | S) || mask === (E | W) ? 7 : 0.5;
	if (p === 3) return 0.5;
	return 0.1;
}

const isElbowMask = (m: number | undefined): boolean =>
	m !== undefined && popc4(m) === 2 && m !== (N | S) && m !== (E | W);

/**
 * What a cell on the greedy Steiner baseline's tree is worth when sampling:
 * **3x** its flat weight, in every direction. Composed with (not substituted
 * for) slope shaping, so a trunk cell on a bank is still discouraged from
 * running up the bank — it is just more likely to carry pipe at all.
 *
 * A preference, not a rule: nothing in the tile model, the propagator or
 * `validateNetwork` reads it, so the WFC still explores every layout it
 * always could. It only explores the deterministic router's corridor first.
 */
export const TRUNK_WEIGHT = 3;

/**
 * What one parallel run costs when scoring a sample: **+0.6** per pair of
 * side-by-side pipe cells that never join.
 *
 * Why it is worth paying attention to: an installer pulls ONE trunk down a
 * corridor and tees off it. Two lines running the length of the same corridor,
 * a cell apart, touching nowhere, is two trenches, two pulls and twice the
 * fittings for water that could have shared a pipe — and on the plan it reads
 * as a mistake even when the tubing total happens to come out the same. The
 * band/parent rules cannot forbid it (both runs are legitimately rooted at the
 * source), so it has to be priced instead.
 */
export const PARALLEL_RUN_PENALTY = 0.6;

/**
 * How much more tubing than the greedy Steiner baseline a sampled network may
 * spend and still ship: **1.25x**. The WFC buys straight pulls, few turns and
 * no staircases with that quarter; past it the shaping is no longer worth what
 * it costs in pipe, and `solveDrip` keeps sampling (or falls back to the
 * deterministic tree) rather than shipping it.
 */
export const TUBING_BOUND = 1.25;

/**
 * The caller's sampling weights with every cell of `trunk` boosted by
 * {@link TRUNK_WEIGHT} in all four directions.
 *
 * Composed, never substituted: an absent `perCellWeight` starts from all-ones,
 * and a supplied one is copied (the caller's array is left alone) so slope
 * shaping and trunk bias multiply together — a trunk cell on a bank is more
 * likely to carry pipe AND still discouraged from running up the bank.
 */
export function trunkBiasedWeights(input: DripInput, trunk: DripNetwork): Float32Array {
	const { cols, rows } = input.grid;
	const w = input.perCellWeight
		? Float32Array.from(input.perCellWeight)
		: new Float32Array(cols * rows * 4).fill(1);
	for (const c of trunk.cells) {
		const i = c.row * cols + c.col;
		for (let d = 0; d < 4; d++) w[i * 4 + d] *= TRUNK_WEIGHT;
	}
	return w;
}

/**
 * What ground an earlier network already opened is worth to a later one:
 * **2.5x** its flat weight, in every direction, on every cell the earlier
 * network's trench runs through or passes within one cell of.
 *
 * Why it is worth that much: two pipes in one trench is one pass of the
 * trencher, one length of ground put back, and one scar across the lawn. The
 * second pipe costs a little more pipe and none of the digging, which is the
 * trade a real installer makes without thinking about it. Bigger than
 * {@link TRUNK_WEIGHT} on purpose — a corridor somebody has already opened
 * beats a corridor the greedy router merely likes.
 *
 * A preference, not a rule, exactly like trunk bias: composed onto slope
 * shaping and trunk bias, and invisible to the tile model, the propagator and
 * `validateNetwork`.
 */
export const SHARED_TRENCH_WEIGHT = 2.5;

/** `openGround` level for a cell an earlier network's trench runs through. */
export const OPEN_TRENCH = 2;
/** `openGround` level for a cell within one cell of one. */
export const BESIDE_TRENCH = 1;

/**
 * The caller's sampling weights with every cell of `open` boosted by
 * {@link SHARED_TRENCH_WEIGHT} in all four directions.
 *
 * Composed, never substituted, and `base` is left alone: pass the trunk-biased
 * weights in and slope shaping, trunk bias and trench sharing all multiply
 * together.
 */
export function sharedGroundWeights(
	grid: GridSpec,
	open: Uint8Array,
	base?: Float32Array
): Float32Array {
	const { cols, rows } = grid;
	const w = base ? Float32Array.from(base) : new Float32Array(cols * rows * 4).fill(1);
	for (let i = 0; i < cols * rows; i++) {
		if (!open[i]) continue;
		for (let d = 0; d < 4; d++) w[i * 4 + d] *= SHARED_TRENCH_WEIGHT;
	}
	return w;
}

/**
 * Pairs of laterally adjacent cells that are both pipe and not connected to
 * each other — the parallel runs {@link PARALLEL_RUN_PENALTY} prices. Each
 * unordered pair is counted once (east and south neighbors only).
 */
export function parallelRunPairs(net: DripNetwork): number {
	const { cols } = net.grid;
	const connOf = new Map<number, number>();
	for (const c of net.cells) connOf.set(c.row * cols + c.col, c.connections);
	let pairs = 0;
	for (const c of net.cells) {
		const i = c.row * cols + c.col;
		// East and south only, so each unordered pair is seen once. The column
		// guard matters: `i + 1` on the last column is the next row's first cell,
		// which shares no wall with it.
		if (c.col + 1 < cols && connOf.has(i + 1) && !(c.connections & E)) pairs++;
		if (connOf.has(i + cols) && !(c.connections & S)) pairs++;
	}
	return pairs;
}

/**
 * What a network is made of: the fittings, the staircase kinks, the pipe cells
 * that water nothing, the deepest band, and the meters of it laid in ground an
 * earlier run already opened. One pass, shared by both scores below so they
 * can never drift apart on what they are counting.
 */

/**
 * The pipe class a score prices turns in when nobody has said otherwise — the
 * ½″ lateral, the same default `materialize` lays a run in. A score is a
 * comparison between two trees on one input, so what matters is that both are
 * read the same way.
 */
const SCORED_RUN_CLASS: PipeClass = 'lateral-13mm';

/**
 * Elbows and staircase kinks read off a network's PLANNED polylines rather
 * than off its cells: a corner is an elbow when the bend rules say the pipe
 * cannot sweep it, and two fittings landing within a cell of each other are a
 * kink pair — the same staircase signature the cell-based tally names, asked
 * of the run that actually gets dug.
 */
function plannedTurns(net: DripNetwork): { elbows: number; kinkPairs: number } {
	const { cellM } = net.grid;
	let elbows = 0;
	let kinkPairs = 0;
	for (const line of networkPolylines(net)) {
		const kinds = classifyTautCorners(SCORED_RUN_CLASS, line, cellM);
		let last = -1;
		for (let i = 1; i + 1 < line.length; i++) {
			if (kinds[i] !== 'fitting') continue;
			elbows++;
			if (last >= 0 && dist(line[last], line[i]) <= cellM + 1e-9) kinkPairs++;
			last = i;
		}
	}
	return { elbows, kinkPairs };
}

function tallyNetwork(
	net: DripNetwork,
	openGround?: Uint8Array
): {
	elbows: number;
	tees: number;
	crosses: number;
	nonEmitter: number;
	kinkPairs: number;
	deepest: number;
	sharedM: number;
} {
	const { cols, cellM } = net.grid;
	let elbows = 0,
		tees = 0,
		crosses = 0,
		nonEmitter = 0,
		kinkPairs = 0,
		deepest = 0,
		sharedM = 0;
	const connOf = new Map<number, number>();
	for (const c of net.cells) connOf.set(c.row * cols + c.col, c.connections);
	// A run planned in the open (open-tree.ts) is a polyline, and the cells under
	// it are the validator's record of it rather than its shape — so its TURNS
	// are counted off the polyline, where the bend rules can say which of them a
	// real pipe sweeps through and which cost a fitting. A grid route has no
	// polyline of its own to read and is counted exactly as it always was.
	const planned = net.routes && net.routes.length > 0 ? plannedTurns(net) : null;
	if (planned) {
		elbows = planned.elbows;
		kinkPairs = planned.kinkPairs;
	}
	for (const c of net.cells) {
		const p = popc4(c.connections);
		if (isElbowMask(c.connections)) {
			if (!planned) elbows++;
		} else if (p === 3) tees++;
		else if (p === 4) crosses++;
		if (!c.emitter) nonEmitter++;
		if (c.band > deepest) deepest = c.band;
		if (!planned && isElbowMask(c.connections)) {
			if (c.connections & E && isElbowMask(connOf.get(c.row * cols + c.col + 1))) kinkPairs++;
			if (c.connections & S && isElbowMask(connOf.get((c.row + 1) * cols + c.col))) kinkPairs++;
		}
		// Pipe laid in ground somebody has already opened is pipe nobody digs
		// for, so those meters come back off the tubing term: with `openGround`
		// in hand the first line of a score stops being "pipe laid" and becomes
		// "ground this run opens", which is the number the trencher quotes.
		if (openGround && openGround[c.row * cols + c.col] === OPEN_TRENCH) sharedM += cellM;
	}
	return { elbows, tees, crosses, nonEmitter, kinkPairs, deepest, sharedM };
}

/**
 * Cost of a solved network, lower is better. Turns are priced like the real
 * hardware: a lone 90° turn in poly is a swept bend (cheap but not free), a
 * tee is a fitting, and two CONNECTED turn cells are a staircase kink — poly
 * can't zigzag at cell scale without fittings, so kinked pairs cost extra on
 * top of their elbows. Exported so tests re-derive the exact same number.
 *
 * The SURVEYOR's score: it prices a fitting in the meters of tape it displaces
 * on the plan, which is roughly a meter and a half, and it is what every
 * selector in this codebase used to choose by. Nothing selects by it any more
 * — see {@link installerScore} for why — and it stays exported and unchanged
 * so the tests that pin its exact terms keep pinning them.
 */
export function scoreNetwork(
	net: DripNetwork,
	parallelPenalty = PARALLEL_RUN_PENALTY,
	openGround?: Uint8Array
): number {
	return pricedScore(net, SURVEYOR_PRICES, parallelPenalty, openGround);
}

/**
 * What one network costs against a given price list — the one place either
 * score is actually added up, so the two can only ever differ in their prices.
 */
function pricedScore(
	net: DripNetwork,
	prices: PriceList,
	parallelPenalty: number,
	openGround?: Uint8Array,
	pressure?: PressureContext,
	grain?: GrainField,
	yard?: Yard
): number {
	const t = tallyNetwork(net, openGround);
	return (
		tubingCostM(net, yard) -
		Math.min(sharedCreditM(net, t.sharedM, openGround, yard), sharedCreditCapM(net, yard)) +
		TWIST_COST * excessTurningDeg(net, grain) +
		prices.elbow * t.elbows +
		prices.tee * t.tees +
		prices.cross * t.crosses +
		prices.kinkPair * t.kinkPairs +
		prices.nonEmitter * t.nonEmitter +
		prices.depth * t.deepest +
		parallelPenalty * parallelRunPairs(net) +
		pressurePenalty(net, pressure) +
		machinePrice(net, prices, yard, openGround) +
		closureCost(net, prices, openGround, yard)
	);
}

/**
 * What the MACHINE this network's trench needs costs, in meters of tubing —
 * {@link PASS_SETUP_COST} a pass plus the hand-dig premium on the ones too
 * short to machine, and {@link BEARING_FAMILY_COST} for every direction past
 * the first {@link FREE_BEARING_FAMILIES} the day has to be sighted in
 * (passes.ts).
 *
 * Both terms are read off ONE list of passes, cut once: a bearing family is a
 * property of the cuts, not a second measurement of the layout, and counting
 * them twice would be both slower and a chance for the two answers to drift.
 *
 * Zero without a yard, and for the same reason {@link tubingCostM} charges
 * plain meters without one: until the ground is known there is no telling a
 * trenched meter from a meter of dripline unrolled on a bed, and only trenched
 * meters ride in a pass. Zero too on a price list with no setup cost, which is
 * the surveyor's — it never counted them and it still does not.
 *
 * **Ground somebody already opened rides in nobody's pass.** With `openGround`
 * in hand the stretches already dug are dropped before the passes are cut,
 * exactly as `digPasses` (passes.ts) drops them when it writes the dig day:
 * the trencher is not brought back for a trench that is standing open, and a
 * run charged a setup for ground it merely LIES in would be told, in the same
 * breath, that its meters there are free and that following them costs four
 * meters a time. That contradiction is what kept the discovered sweep off the
 * shared corridor: it would drop in, be billed for the privilege, and lose to
 * the comb (T-026-03).
 */
function machinePrice(
	net: DripNetwork,
	prices: PriceList,
	yard?: Yard,
	openGround?: Uint8Array
): number {
	if (!yard || (prices.passSetup <= 0 && prices.bearingFamily <= 0)) return 0;
	const { origin, cellM, cols, rows } = net.grid;
	const alreadyDug = openGround
		? (at: Vec2): boolean => {
				const c = Math.floor((at[0] - origin[0]) / cellM);
				const r = Math.floor((at[1] - origin[1]) / cellM);
				if (c < 0 || c >= cols || r < 0 || r >= rows) return false;
				return openGround[r * cols + c] === OPEN_TRENCH;
			}
		: undefined;
	const passes = networkPasses(net.zoneId, net, SCORED_RUN_CLASS, yard, {
		toleranceDeg: PASS_BEARING_TOLERANCE_DEG,
		...(alreadyDug ? { alreadyDug } : {})
	});
	return (
		passCostM(passes, prices.passSetup, prices.shortPass) +
		bearingFamilyCostM(
			passes,
			prices.bearingFamily,
			FREE_BEARING_FAMILIES,
			PASS_BEARING_TOLERANCE_DEG
		)
	);
}

/**
 * What this network's PIPE costs, in meters-equivalent of plain tubing-laying.
 *
 * Without a yard every meter is a plain meter and this is exactly {@link
 * laidM} — which is what this term has always been, so a score asked about a
 * network with no ground behind it prices precisely what it priced before.
 *
 * With a yard in hand it is the taut polylines walked through laying.ts: the
 * bed meters at {@link SURFACE_COST_PER_M}, the trenched meters at
 * {@link DIG_COST_PER_M}, the crossings at {@link SLEEVE_COST_PER_M}. That is
 * the whole point of T-022-01 — until the score knew a bed meter from a lawn
 * crossing it could not weigh tubing overland against pipe in the trench.
 */
function tubingCostM(net: DripNetwork, yard?: Yard): number {
	if (!yard) return laidM(net);
	return layingCostM(networkLaying(net, yard));
}

/**
 * Meters this network really lays, by how each of them gets into the ground —
 * the taut polylines (taut.ts) read against the yard. Its total is
 * {@link laidM} to floating point, which is what lets a parts list print this
 * breakdown beside the meters-by-class and have the two agree.
 */
export function networkLaying(net: DripNetwork, yard: Yard): LayingMeters {
	const tally = noLayingMeters();
	for (const line of networkPolylines(net))
		addLaying(tally, polylineLaying(line, SCORED_RUN_CLASS, yard));
	return tally;
}

/**
 * What the meters laid in ground somebody already opened come back off the
 * score — the sharing named by T-011-03, charged ONCE and not twice.
 *
 * Without a yard that is the shared meters themselves, exactly as before. With
 * one it is those meters at what they would have cost had this run been the
 * one to open the ground, so a shared meter is still free and a score cannot
 * credit itself more than it charged.
 */
/**
 * The most a network may claim back for riding trenches somebody else opened,
 * per meter of its own pipe that goes in the ground: {@link DIG_COST_PER_M} —
 * the digging, and only the digging.
 *
 * A run that drops into an open trench saves the spade work and still has to
 * pull the pipe, so the whole of what sharing can be worth is what the digging
 * would have cost: **a run can ride trenches to free, never to profit**.
 *
 * That is not what the credit did on its own. It is counted per CELL — a cell
 * of open trench is a cell of the raster — while the pipe it comes off is
 * counted along the POLYLINE the run really lays, and a run planned in the
 * open lays a diagonal where its cell chain steps a staircase. Sharing a
 * corridor at 45 degrees therefore credited about √2 meters for every meter of
 * pipe, and a run long enough in a trench came out with a NEGATIVE pipe bill:
 * the more of the yard it rode, the more the score paid it to ride. Capped
 * here, at the one number the arithmetic allows.
 */
export const SHARED_CREDIT_CAP_PER_DUG_M = DIG_COST_PER_M;

/**
 * The meters of a network that go in the GROUND — the dug ones and the sleeved
 * ones both, because a sleeve is a trench with a conduit in it (laying.ts) and
 * the spade work under it is the same spade work. The bed meters are left out:
 * dripline unrolled on mulch never had digging to save.
 */
function trenchedM(net: DripNetwork, yard: Yard): number {
	const laying = networkLaying(net, yard);
	return laying.dig + laying.sleeve;
}

/**
 * The ceiling {@link sharedCreditM} is held to: what digging THIS run's own
 * meters would cost, whether or not any of them turned out to be shared.
 *
 * Without a yard every meter is a plain meter — exactly as {@link tubingCostM}
 * reads them there — so the cap is the meters themselves, and a network still
 * cannot credit itself more pipe than it lays.
 */
function sharedCreditCapM(net: DripNetwork, yard?: Yard): number {
	if (!yard) return laidM(net);
	return SHARED_CREDIT_CAP_PER_DUG_M * trenchedM(net, yard);
}

function sharedCreditM(
	net: DripNetwork,
	sharedM: number,
	openGround?: Uint8Array,
	yard?: Yard
): number {
	if (!yard || !openGround) return sharedM;
	const { origin, cellM, cols } = net.grid;
	let credit = 0;
	for (const c of net.cells) {
		if (openGround[c.row * cols + c.col] !== OPEN_TRENCH) continue;
		const at: Vec2 = [origin[0] + (c.col + 0.5) * cellM, origin[1] + (c.row + 0.5) * cellM];
		credit +=
			cellM * LAYING_COST_PER_M[layingContext({ class: SCORED_RUN_CLASS, from: at, to: at }, yard)];
	}
	return credit;
}

/**
 * What the RETURN HEADER of a looped ladder costs, in the same meters
 * everything else here is quoted in: its own pipe, less the meters it lays in
 * ground somebody already opened, plus every fitting it buys.
 *
 * It has to be charged here or the loop is free, and a free loop would win on
 * every bed in the yard. `DripNetwork.closureSegments` is deliberately outside
 * the cell tree — the validator's band walk never sees it (types.ts) — so
 * `tallyNetwork` cannot find it, and this is the one place it is priced.
 *
 * Zero for every open layout, which is every layout without a return header.
 */
function closureCost(
	net: DripNetwork,
	prices: PriceList,
	openGround?: Uint8Array,
	yard?: Yard
): number {
	const closures = net.closureSegments;
	if (!closures || closures.length === 0) return 0;
	const { cols } = net.grid;
	let cost = 0;
	for (const leg of closures) {
		// Trench sharing, exactly as the cell tally does it: a leg running
		// between two cells the yard has already dug is pipe dropped into a
		// trench somebody else paid for (trenches.ts).
		const from = leg.from.row * cols + leg.from.col;
		const to = leg.to.row * cols + leg.to.col;
		const shared = openGround && openGround[from] === OPEN_TRENCH && openGround[to] === OPEN_TRENCH;
		const joints = [leg.startFitting, leg.endFitting];
		for (const joint of joints)
			cost += joint === 'elbow' ? prices.elbow : joint === 'tee' ? prices.tee : 0;
		// The header's own meters are priced like everything else's: plain
		// meters with no yard to read, and by how they really get into the
		// ground where there is one (laying.ts).
		cost += shared
			? 0
			: yard
				? layingCostM(polylineLaying(leg.points, SCORED_RUN_CLASS, yard))
				: leg.lengthM;
	}
	return cost;
}

/**
 * What a layout's UNEVENNESS costs, in meters of tubing: {@link
 * PRESSURE_PENALTY} for every kPa its devices are further apart in pressure
 * than the even-watering band allows, and nothing at all while it is inside
 * that band.
 *
 * Zero without a {@link PressureContext}, and zero for every network already
 * watering evenly — so this term only ever speaks up about the layout it has
 * something to say about.
 */
function pressurePenalty(net: DripNetwork, pressure?: PressureContext): number {
	if (!pressure) return 0;
	return PRESSURE_PENALTY * bandExcessKPa(net, { cls: pressure.cls }, pressure.inletKPa);
}

/**
 * The meters a network really lays: taut where it has been measured taut
 * (taut.ts), the grid's own cell-to-cell count where it has not.
 *
 * A staircase on a 4-connected grid bills 41% long as a diagonal, and nothing
 * that prices pipe should be reading that number. Every network this module
 * emits carries `tautM`; a hand-built one in a test may not, and falls back.
 */
export const laidM = (net: DripNetwork): number => net.tautM ?? net.tubingM;

/**
 * What a tee costs, in meters of tubing: **8**.
 *
 * A tee is not a mark on a plan. It is a cut through a charged line, a barb
 * fitting worked into two cut ends and a third, two or three clamps driven
 * down, and the minutes it takes one pair of hands to do that kneeling in a
 * trench — plus one more thing that can weep in five years. Ask an installer
 * whether they would rather lay eight more meters of tape or cut one more tee
 * and they lay the tape. So eight meters is what a tee is worth, and a branch
 * that saves less pipe than that is a branch nobody should cut.
 */
export const TEE_COST = 8;

/**
 * What a cross costs, in meters of tubing: **20**.
 *
 * Worse than two tees, not equal to them: four cut ends meeting at one point
 * is the fitting that leaks, the fitting that has to be held square while it
 * is clamped, and the one an installer will route around rather than build.
 * Priced so the solver will spend twenty meters of tape before it builds one,
 * which in practice means it builds two tees a cell apart instead — exactly
 * what a person would do.
 */
export const CROSS_COST = 20;

/**
 * What an elbow costs, in meters of tubing: **2.5**.
 *
 * A lone 90° turn in poly is a swept bend: no cut, no fitting, just a hand
 * bending the line around a stake. It costs a moment and a little stress in
 * the wall, not hardware — so it stays cheap. It is deliberately far below
 * {@link TEE_COST}: a turn is not a junction, and pricing them near each other
 * is what made branching look free.
 */
export const ELBOW_COST = 2.5;

/**
 * What one band of depth costs when scoring a network: **0.05** meters per
 * band of the deepest run in it.
 *
 * A shallow tree is a tree whose farthest emitter is fewer hops from the
 * source, which is less pressure lost and less line to walk when something
 * needs finding. That is worth a nudge and no more: at 0.05 a band, twenty
 * bands of extra depth cost one meter of tape and a hundred and sixty bands
 * cost one tee. It can break a tie between two layouts; it can never buy a
 * junction, which is the point.
 */
export const DEPTH_WEIGHT = 0.05;

/**
 * Cost of a solved network priced the way the person installing it would price
 * it, lower is better. **This is what every selector in this codebase chooses
 * by** — the WFC's best-of-samples, `improveSteiner`'s accept-iff-better, the
 * router comparison, and the supply-vs-control runs.
 *
 * Same shape as {@link scoreNetwork}: meters of tubing (less the meters laid
 * in ground an earlier run already opened) plus what everything else costs,
 * quoted in meters of tubing so the two halves add. What changes is the
 * price list. {@link scoreNetwork} charged 1.5 for a tee and 1.5 for an elbow,
 * which said a junction and a bend are the same event; they are not. Here a
 * junction is {@link TEE_COST} or {@link CROSS_COST} and a bend is
 * {@link ELBOW_COST}, so a branch has to save real pipe before it is worth
 * cutting, and the kink pairs (2 each, on top of their elbows) and the
 * parallel runs ({@link PARALLEL_RUN_PENALTY}) carry the prices they always
 * did. {@link DEPTH_WEIGHT} × the deepest band is a tiebreak-scale nudge
 * toward shallower trees.
 *
 * Since T-016-02 there is one more term, and it is the only one that is not
 * about hardware: {@link PRESSURE_PENALTY} × the kPa by which the layout's
 * device pressures are further apart than the even-watering band allows
 * (feed-point.ts `bandExcessKPa`). It is zero without a `pressure` context and
 * zero for every layout already inside the band, so it changes nothing about
 * the runs it has nothing to say about — and where it does speak up, a tee
 * that pays for itself in pressure finally reads as the bargain it is.
 *
 * Since T-021-02 there is a second such term, and it is about the ground
 * rather than the hardware: {@link TWIST_COST} × the degrees this network
 * turns that the GRAIN of the yard never asked it to (grain.ts). It is zero
 * without a {@link GrainField} — every caller with no yard in hand prices
 * exactly what it always did — and zero for a run that bends only where the
 * ground bends, so a contour row through a curved bed pays nothing for its
 * curve while a zigzag across a straight one pays for every degree.
 *
 * Since T-024-01 there is a third, and it is about the MACHINE rather than
 * either: {@link PASS_SETUP_COST} for every trench pass the layout needs, plus
 * {@link SHORT_PASS_FACTOR} on the meters of a pass under
 * {@link MIN_MACHINE_PASS_M} (passes.ts). Like the meters themselves it is
 * only charged where a `yard` says which of them are trenched — without one
 * this score prices exactly what it always did — and it is what stops a
 * late-branching layout looking free: a spine runs through a tee and keeps
 * cutting, while every extra bend is another setup nobody paid for before.
 *
 * Since T-026-04 that machine term has a second half, and it is about AIM
 * rather than setups: {@link BEARING_FAMILY_COST} for every bearing family the
 * layout's cuts fall into past the first {@link FREE_BEARING_FAMILIES}
 * (passes.ts). Six passes on six bearings used to cost exactly what six on two
 * cost, and a hand plan says they do not — every new family is a string line
 * to pull, a sighting to take, and one more thing to hold in your head on dig
 * day. Gated on the yard like the setups, and priced to nudge: three meters is
 * under a setup and a long way under a tee, so it can break a near-tie toward
 * fewer directions and can never overrule real hardware.
 *
 * The one term that does not survive: `scoreNetwork`'s 0.3 per non-emitting
 * pipe cell. It is a second, quieter charge for laying pipe on top of
 * `tubingM`, and with fittings priced honestly it only muddies what a meter
 * costs — the criteria list for this score names the terms it keeps, and that
 * is not one of them.
 */
export function installerScore(
	net: DripNetwork,
	parallelPenalty = PARALLEL_RUN_PENALTY,
	openGround?: Uint8Array,
	pressure?: PressureContext,
	grain?: GrainField,
	yard?: Yard
): number {
	return pricedScore(net, INSTALLER_PRICES, parallelPenalty, openGround, pressure, grain, yard);
}

/**
 * Degrees this network turns that its ground never asked for, summed over
 * every run it is really laid as — the taut polylines, which is what the
 * fittings, the drawing and the rest of this score already read.
 *
 * Zero without a field: a score asked about a network with no yard behind it
 * has nothing to compare the turning to, and guessing would be worse than
 * saying nothing.
 */
function excessTurningDeg(net: DripNetwork, grain?: GrainField): number {
	if (!grain) return 0;
	let degrees = 0;
	for (const line of networkPolylines(net)) degrees += excessTurnDeg(grain, line);
	return degrees;
}

/**
 * What a kPa of unevenness costs, in meters of tubing: **1.5**.
 *
 * The band is `ZONE_VARIATION_FRACTION` (hydraulic-audit.ts) of what a zone's devices see on
 * average, and everything inside it is free — a layout watering evenly owes
 * nothing here. Past it the charge is deliberately steep enough to buy the
 * fitting that fixes it: at 1.5 a kPa, six kPa of excess spread pays for a
 * {@link TEE_COST} tee, which is about what teeing into the middle of a long
 * run saves on any lateral long enough for the question to come up. Below
 * that, a tee still loses — and it should, because a tee nobody's pressure
 * needed is a tee nobody should cut.
 */
export const PRESSURE_PENALTY = 1.5;

/**
 * What everything but the pipe costs, in meters of tubing. Two of these exist
 * and no more: {@link INSTALLER_PRICES}, which every router selects by, and
 * {@link SURVEYOR_PRICES}, which is only ever asked for by a test standing up
 * the control this project's networks used to be chosen against.
 */
export interface PriceList {
	elbow: number;
	tee: number;
	cross: number;
	/** Two connected turn cells — a staircase — on top of their elbows. */
	kinkPair: number;
	/** Per pipe cell that waters nothing. */
	nonEmitter: number;
	/** Per band of the deepest run in the network. */
	depth: number;
	/**
	 * Per trench pass — one setup of the machine (passes.ts). Zero on a price
	 * list that does not count setups, and zero on every network priced without
	 * a yard, because nothing without a yard can say which meters are trenched.
	 */
	passSetup: number;
	/** What the trenched meters of a pass too short to machine cost, as a multiple. */
	shortPass: number;
	/**
	 * Per BEARING FAMILY past the first {@link FREE_BEARING_FAMILIES} — one more
	 * direction the day has to be sighted and strung in (passes.ts). Zero on a
	 * price list that does not count re-sights, and zero on every network priced
	 * without a yard, for the same reason {@link PriceList.passSetup} is: nothing
	 * without a yard can say which meters are trenched, and only a trenched
	 * meter is aimed at anything.
	 */
	bearingFamily: number;
}

/** The prices {@link installerScore} charges — what every selector reads. */
export const INSTALLER_PRICES: PriceList = {
	elbow: ELBOW_COST,
	tee: TEE_COST,
	cross: CROSS_COST,
	kinkPair: 2,
	nonEmitter: 0,
	depth: DEPTH_WEIGHT,
	passSetup: PASS_SETUP_COST,
	shortPass: SHORT_PASS_FACTOR,
	bearingFamily: BEARING_FAMILY_COST
};

/** The prices {@link scoreNetwork} charges — the control, and nothing else. */
export const SURVEYOR_PRICES: PriceList = {
	elbow: 1.5,
	tee: 1.5,
	cross: 3,
	kinkPair: 2,
	nonEmitter: 0.3,
	depth: 0,
	passSetup: 0,
	shortPass: 1,
	bearingFamily: 0
};

/** The price list a given input's routers select by — see `DripInput.selectBy`. */
export function pricesFor(input: DripInput): PriceList {
	return input.selectBy === 'surveyor' ? SURVEYOR_PRICES : INSTALLER_PRICES;
}

/** What one network costs the selector this input asked for, lower is better. */
export function scoreFor(input: DripInput, net: DripNetwork): number {
	return pricedScore(
		net,
		pricesFor(input),
		input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
		input.openGround
	);
}

/** How a price list reads in a plan note — the terms, in the order they add. */
export function scoreTerms(prices: PriceList): string {
	const parts = [
		`score = tubingM - shared trench meters (credited at most ` +
			`${SHARED_CREDIT_CAP_PER_DUG_M}x this run's own dug meters)`,
		`${prices.elbow}*elbows`,
		`${prices.tee}*tees`,
		`${prices.cross}*crosses`,
		`${prices.kinkPair}*kinked elbow pairs`
	];
	if (prices.nonEmitter > 0) parts.push(`${prices.nonEmitter}*non-emitter pipe cells`);
	if (prices.depth > 0) parts.push(`${prices.depth}*deepest band`);
	// The bearing families (T-026-04) ARE named, and the ticket asks for it in
	// so many words: how many directions a day is sighted in is the one thing
	// in this list a person can check by standing on the ground and looking,
	// so a note that prices it says so even where its own number is zero.
	if (prices.bearingFamily > 0)
		parts.push(
			`${prices.bearingFamily}*bearing families past the first ` +
				`${FREE_BEARING_FAMILIES} (where a yard says which meters are trenched)`
		);
	// The trench-run setups (T-024-01) are deliberately NOT named here. Every
	// caller that writes this line into a plan note is a router selecting
	// without a yard, and a score with no yard behind it charges no setups at
	// all — naming a term the note's own number does not contain would be a
	// worse lie than leaving it out. `machinePrice` says why the yard is the gate.
	return parts.join(' + ');
}

/** How {@link installerScore} reads in a plan note, in the terms it prices. */
export const INSTALLER_SCORE_TERMS = scoreTerms(INSTALLER_PRICES);

const popcnt32 = (x: number): number => {
	x >>>= 0; // bitwise ops elsewhere may hand us a signed int32
	x -= (x >>> 1) & 0x55555555;
	x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
	x = (x + (x >>> 4)) & 0x0f0f0f0f;
	return (x * 0x01010101) >>> 24;
};

const intersectsAt = (dom: Uint32Array, off: number, cls: Uint32Array): boolean => {
	for (let w = 0; w < NW; w++) if ((dom[off + w] & cls[w]) !== 0) return true;
	return false;
};

// ---------------------------------------------------------------------------
// BFS over the grid
// ---------------------------------------------------------------------------

function gridBfs(
	cols: number,
	rows: number,
	open: Uint8Array,
	starts: number[]
): { dist: Int32Array; parent: Int32Array } {
	const n = cols * rows;
	const d = new Int32Array(n).fill(-1);
	const parent = new Int32Array(n).fill(-1);
	const q = new Int32Array(n);
	let qh = 0,
		qt = 0;
	for (const s of starts)
		if (s >= 0 && s < n && open[s] && d[s] < 0) {
			d[s] = 0;
			q[qt++] = s;
		}
	while (qh < qt) {
		const i = q[qh++];
		const c = i % cols,
			r = (i / cols) | 0;
		for (let dir = 0; dir < 4; dir++) {
			const nc = c + DC[dir],
				nr = r + DR[dir];
			if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
			const j = nr * cols + nc;
			if (!open[j] || d[j] >= 0) continue;
			d[j] = d[i] + 1;
			parent[j] = i;
			q[qt++] = j;
		}
	}
	return { dist: d, parent };
}

// ---------------------------------------------------------------------------
// buildDripInput
// ---------------------------------------------------------------------------

/**
 * What a drip zone's pipe is made of — the ½″ lateral, the same class
 * `materialize` lays a drip run in and plan.ts names its spine. Stated here
 * because the pressure rail below has to price friction in something.
 */
const DRIP_RUN_CLASS: PipeClass = 'lateral-13mm';

export function buildDripInput(
	zone: Hydrozone,
	yard: Yard,
	opts?: { cellM?: number; seed?: number }
): DripInput {
	const cellM = opts?.cellM ?? EMITTER_SPACING_M[yard.soil];
	const cols = Math.round(yard.size[0] / cellM);
	const rows = Math.round(yard.size[1] / cellM);
	const grid: GridSpec = { origin: [0, 0], cellM, cols, rows };
	const center = (c: number, r: number): Vec2 => [(c + 0.5) * cellM, (r + 0.5) * cellM];

	// What may be laid is not this module's call: keep-out.ts owns it. A drip
	// zone's network is LOW-PRESSURE end to end, and low-pressure line crosses
	// hard standing on grade — so the mask here is `layableMask`, which differs
	// from the trench mask on exactly one kind of ground (unflagged paving),
	// and the input says so (`surfaceCross`) so the validator re-asks the same
	// oracle. The house, a flagged plot and a standalone keep-out still refuse.
	const passable = layableMask(grid, yard);
	const grain = yardGrainField(yard);

	// Every required cell, with what it will discharge. A bed — raised or at
	// grade — gets its whole in-bed lattice at the soil's emitter spacing, so
	// the serpentine dripline comes out of the solver rather than a template;
	// those cells run as inline dripline, one 2.2 Lph outlet per cell.
	const emitterLphAt = new Map<number, number>();
	const bedRings: Ring[] = [];
	for (const plot of yard.plots) {
		if (!zone.plotIds.includes(plot.id)) continue;
		if (plot.kind === 'bed') {
			bedRings.push(plot.ring);
			for (let r = 0; r < rows; r++)
				for (let c = 0; c < cols; c++)
					if (pointInRing(center(c, r), plot.ring))
						emitterLphAt.set(r * cols + c, TAPE_SPEC.emitterLph);
		} else if (plot.kind === 'tree-well') {
			const ctr = ringCentroid(plot.ring);
			for (let r = 0; r < rows; r++)
				for (let c = 0; c < cols; c++) {
					const i = r * cols + c;
					if (passable[i] && dist(center(c, r), ctr) <= 0.55) emitterLphAt.set(i, EMITTER_LPH);
				}
		}
	}

	// The source is where the control-zone kit stands, and a kit is staked and
	// serviced in DIRT — the line may cross hard standing on grade, the kit
	// does not live on it. So the source is chosen on the trench mask even
	// though the run's own mask is the layable one.
	let srcI = -1,
		srcD = Infinity;
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (!passable[i]) continue;
			if (!isLayable(center(c, r), yard, false)) continue;
			const d = dist(center(c, r), yard.poc);
			if (d < srcD) {
				srcD = d;
				srcI = i;
			}
		}
	const source = srcI >= 0 ? { col: srcI % cols, row: (srcI / cols) | 0 } : { col: 0, row: 0 };

	const emitters = [...emitterLphAt.keys()]
		.sort((a, b) => a - b)
		.map((i) => ({ col: i % cols, row: (i / cols) | 0, lph: emitterLphAt.get(i)! }));

	const input: DripInput = {
		zoneId: zone.id,
		grid,
		passable,
		surfaceCross: true,
		source,
		emitters,
		maxBands: Math.floor(MAX_RUN_M / cellM),
		emitterLph: EMITTER_LPH,
		grain,
		yard
	};
	if (opts?.seed !== undefined) input.seed = opts.seed;
	if (bedRings.length > 0)
		input.bed = {
			rings: bedRings,
			rowSpacingM: TAPE_ROW_SPACING_M[yard.soil],
			wettedRadiusM: WETTED_RADIUS_M[yard.soil]
		};

	// The hard rail (T-016-03): a path that would eat this zone's WHOLE pressure
	// budget before the water gets there is not a layout, it is a fantasy —
	// there is nothing left at the end of it — so the router never grows one,
	// the same kind of ceiling as `maxBands`. Priced at the SMALLEST draw in
	// the zone, which makes it a genuine lower bound: every meter of pipe
	// carries at least what the emitter on the end of it takes. See the note in
	// laterals.ts for why pricing the whole zone's draw here would be arithmetic
	// about a pipe that does not exist.
	const leastLph = emitters.length > 0 ? Math.min(...emitters.map((e) => e.lph ?? EMITTER_LPH)) : 0;
	const budgetKPa = tapPressureKPa(yard);
	if (leastLph > 0 && budgetKPa > 0)
		input.lossRail = { cls: DRIP_RUN_CLASS, flowLph: leastLph, budgetKPa };

	// Slope shaping: sample the ground under every cell center, then depress
	// every direction that would run the pipe up or down a bank instead of
	// across it. Off-grid and impassable neighbors keep the neutral 1.0 —
	// there is no pipe to discourage there.
	if (yard.terrain) {
		const terrain = yard.terrain;
		const elevation = new Float32Array(cols * rows);
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) elevation[r * cols + c] = elevationAt(terrain, center(c, r));

		const weight = new Float32Array(cols * rows * 4).fill(1);
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const i = r * cols + c;
				for (let d = 0; d < 4; d++) {
					const nc = c + DC[d],
						nr = r + DR[d];
					if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
					const j = nr * cols + nc;
					if (!passable[j]) continue;
					const grade = Math.abs(elevation[j] - elevation[i]) / cellM;
					if (grade > CONTOUR_GRADE) weight[i * 4 + d] = STEEP_WEIGHT;
				}
			}

		input.perCellWeight = weight;
		input.cellElevationM = elevation;
	}

	return input;
}

// ---------------------------------------------------------------------------
// Why a zone came back empty
// ---------------------------------------------------------------------------

/**
 * What stopped a drip zone from solving. These are exactly the pre-checks
 * `solveDrip` refuses on, named — the solver returns a bare `null`, which is
 * the right answer for a solver and a useless one for a person looking at a
 * plan and asking why the bed has no pipe in it.
 */
export type DripTroubleKind =
	/** Nothing in the zone asked for water. */
	| 'nothing-to-water'
	/** The cell nearest the tap is ground no trench may open. */
	| 'source-blocked'
	/** Something that needs water has no diggable path from the tap at all. */
	| 'unreachable'
	/** There is a path, but it is longer than one drip run may be. */
	| 'too-far';

/** The trouble, and the two lengths that make `too-far` worth saying out loud. */
export interface DripTrouble {
	kind: DripTroubleKind;
	/** Pipe to the farthest thing needing water, meters — `too-far` only. */
	farthestM?: number;
	/** What one run may be, meters — `too-far` only. */
	budgetM?: number;
}

/**
 * Say why this input cannot be solved, or null when nothing here is the
 * reason. Reads the same BFS from the same source `solveDrip` does, so the two
 * can never disagree about whether a zone is reachable; a null answer means
 * the zone is feasible on paper and the solver ran out of attempts instead.
 */
export function dripTrouble(input: DripInput): DripTrouble | null {
	const { grid, passable, source, maxBands } = input;
	const { cols, rows, cellM } = grid;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;

	if (input.emitters.length === 0) return { kind: 'nothing-to-water' };
	const srcI = source.row * cols + source.col;
	if (!inGrid(source.col, source.row) || !passable[srcI]) return { kind: 'source-blocked' };
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row) || !passable[e.row * cols + e.col]) return { kind: 'unreachable' };
	}

	const { dist: fullDist } = gridBfs(cols, rows, passable, [srcI]);
	let farthest = -1;
	for (const e of input.emitters) {
		const d = fullDist[e.row * cols + e.col];
		if (d < 0) return { kind: 'unreachable' };
		if (d > farthest) farthest = d;
	}
	if (farthest > maxBands) {
		return { kind: 'too-far', farthestM: farthest * cellM, budgetM: maxBands * cellM };
	}
	return null;
}

// ---------------------------------------------------------------------------
// solveDrip
// ---------------------------------------------------------------------------

export function solveDrip(input: DripInput): DripNetwork | null {
	const { grid, passable, source, maxBands } = input;
	const { cols, rows, cellM } = grid;
	const n = cols * rows;
	const samples = input.samples ?? 6;
	const maxAttempts = input.maxAttempts ?? 60;
	const penalty = input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY;
	const rng = makeRng(input.seed ?? 1);

	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;
	if (input.emitters.length === 0) return null; // nothing to water
	if (!inGrid(source.col, source.row)) return null;
	const srcI = source.row * cols + source.col;
	if (!passable[srcI]) return null;

	const emitterFlag = new Uint8Array(n);
	/** Per-cell discharge, 0 = "use the network default" (see DripCell.emitterLph). */
	const emitterLph = new Float64Array(n);
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row)) return null;
		const i = e.row * cols + e.col;
		if (!passable[i]) return null; // must be pipe but cannot be
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}

	// -- Pre-check: BFS from the source over passable cells.
	const { dist: fullDist, parent: bfsParent } = gridBfs(cols, rows, passable, [srcI]);
	for (let i = 0; i < n; i++)
		if (emitterFlag[i] && (fullDist[i] < 0 || fullDist[i] > maxBands)) return null;

	// -- Working region: passable cells within CORRIDOR_MARGIN BFS steps of the
	//    union of BFS-tree shortest paths source -> each emitter. Every emitter's
	//    shortest path lies inside, so feasibility (and its BFS distance) is kept.
	const onPath = new Uint8Array(n);
	onPath[srcI] = 1;
	const pathCells: number[] = [srcI];
	for (let i = 0; i < n; i++) {
		if (!emitterFlag[i]) continue;
		let j = i;
		while (j >= 0 && !onPath[j]) {
			onPath[j] = 1;
			pathCells.push(j);
			j = bfsParent[j];
		}
	}
	const { dist: corrDist } = gridBfs(cols, rows, passable, pathCells);
	const work = new Uint8Array(n);
	for (let i = 0; i < n; i++)
		if (passable[i] && corrDist[i] >= 0 && corrDist[i] <= CORRIDOR_MARGIN) work[i] = 1;

	const { dist: wdist } = gridBfs(cols, rows, work, [srcI]);
	for (let i = 0; i < n; i++) if (work[i] && (wdist[i] < 0 || wdist[i] > maxBands)) work[i] = 0;
	for (let i = 0; i < n; i++) if (emitterFlag[i] && !work[i]) return null; // defensive; cannot happen
	let workCells = 0;
	for (let i = 0; i < n; i++) if (work[i]) workCells++;

	// -- Trunk bias: route the deterministic Steiner tree first and let its
	//    cells pull the sampler toward them. The greedy router already solved
	//    "where does one shared trunk go"; there is no reason for every WFC
	//    sample to rediscover that from scratch. Every direction of a cell on
	//    that tree samples at TRUNK_WEIGHT of its flat weight, COMPOSED onto
	//    whatever slope shaping the caller supplied rather than replacing it —
	//    a trunk cell on a bank is still discouraged from running up the bank.
	//    Nothing here is a rule: the domains, the propagator and the validator
	//    never see it.
	//
	//    The tree used here is the REFINED one (T-013-01): the same greedy
	//    build with its insertion-order regrets ironed back out. It is the
	//    yardstick as well as the trunk, and a tighter yardstick is a tighter
	//    tubing bound below — nothing about the shape of what comes back
	//    changes, only how much pipe it carries.
	const greedy = routeSteiner(input);
	const baseline = greedy ? improveSteiner(greedy, input) : null;
	let pcw = baseline ? trunkBiasedWeights(input, baseline) : input.perCellWeight;

	// -- Trench sharing: ground an earlier network already opened is ground
	//    this one would rather follow, so every direction of a cell on (or
	//    beside) it samples at SHARED_TRENCH_WEIGHT of its flat weight. Layered
	//    onto the trunk bias above rather than replacing it — a shared corridor
	//    the greedy router also likes is the strongest pull there is. Still not
	//    a rule: nothing in the domains, the propagator or the validator sees it.
	if (input.openGround) pcw = sharedGroundWeights(grid, input.openGround, pcw);

	// -- Initial domains (identical for every attempt).
	const dom0 = new Uint32Array(n * NW);
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			const off = i * NW;
			if (!work[i]) {
				dom0[off] = 1; // BLANK only
				continue;
			}
			let offGrid = 0;
			for (let d = 0; d < 4; d++) if (!inGrid(c + DC[d], r + DR[d])) offGrid |= DIR_BITS[d];
			if (i === srcI) {
				// pipe at band 0, no parent
				for (let mask = 1; mask <= 15; mask++)
					if (!(mask & offGrid)) setBit0(dom0, off, 1 + (SOURCE_COMBO_START + mask - 1) * OFFS);
			} else {
				const maxOff = Math.min(OFFS - 1, maxBands - wdist[i]);
				if (!emitterFlag[i]) dom0[off] |= 1; // BLANK allowed
				for (let ci = 0; ci < SOURCE_COMBO_START; ci++) {
					if (COMBOS[ci].mask & offGrid) continue;
					for (let o = 0; o <= maxOff; o++) setBit0(dom0, off, 1 + ci * OFFS + o);
				}
			}
		}

	// -- Propagation machinery (shared scratch across attempts).
	const cnt = new Uint32Array(n);
	const queue = new Int32Array(n + 1);
	const inQ = new Uint8Array(n);
	let qh = 0,
		qt = 0;
	const scratch = new Uint32Array(NW);
	const enq = (i: number): void => {
		if (!inQ[i]) {
			inQ[i] = 1;
			queue[qt] = i;
			qt = qt === n ? 0 : qt + 1;
		}
	};
	const popcountCell = (dom: Uint32Array, i: number): number => {
		let s = 0;
		const off = i * NW;
		for (let w = 0; w < NW; w++) s += popcnt32(dom[off + w]);
		return s;
	};

	/** Arc-consistency propagation; false = contradiction (some domain emptied). */
	const propagate = (dom: Uint32Array): boolean => {
		while (qh !== qt) {
			const a = queue[qh];
			qh = qh === n ? 0 : qh + 1;
			inQ[a] = 0;
			const ac = a % cols,
				ar = (a / cols) | 0;
			const ao = a * NW;
			const wa = wdist[a];
			for (let d = 0; d < 4; d++) {
				const bc = ac + DC[d],
					br = ar + DR[d];
				if (!inGrid(bc, br)) continue;
				const b = br * cols + bc;
				const wb = wdist[b];
				// What b may be, given a's remaining tiles along direction d.
				scratch.fill(0);
				if (intersectsAt(dom, ao, T_NO[d])) orInto(scratch, T_NO[OPP[d]]);
				if (wa >= 0 && wb >= 0) {
					for (let o = 0; o < OFFS; o++) {
						if (intersectsAt(dom, ao, T_PAR[d][o])) {
							// a's parent is b: b at band-1, its edge back is a child edge
							const nb = wa + o - 1 - wb;
							if (nb >= 0 && nb < OFFS) orInto(scratch, T_CHILD[OPP[d]][nb]);
						}
						if (intersectsAt(dom, ao, T_CHILD[d][o])) {
							// b is a's child: b at band+1, its parent edge points back at a
							const nb = wa + o + 1 - wb;
							if (nb >= 0 && nb < OFFS) orInto(scratch, T_PAR[OPP[d]][nb]);
						}
					}
				}
				const bo = b * NW;
				let changed = false,
					empty = true;
				for (let w = 0; w < NW; w++) {
					// >>> 0: & yields a signed int32; compare as unsigned or a set
					// bit 31 reads as "changed" forever.
					const nv = (dom[bo + w] & scratch[w]) >>> 0;
					if (nv !== dom[bo + w]) {
						dom[bo + w] = nv;
						changed = true;
					}
					if (nv !== 0) empty = false;
				}
				if (empty) return false;
				if (changed) {
					cnt[b] = popcountCell(dom, b);
					enq(b);
				}
			}
		}
		return true;
	};

	// -- Base pass: initial arc consistency, computed once and reused per attempt.
	for (let i = 0; i < n; i++) {
		cnt[i] = popcountCell(dom0, i);
		if (cnt[i] === 0) return null;
		enq(i);
	}
	if (!propagate(dom0)) return null;
	const baseDom = dom0.slice();
	const baseCnt = cnt.slice();

	// -- Observe: weighted collapse. Shape (blank / mask) is picked with the
	//    spec weights; parent+band within the chosen shape uniformly.
	const shapeW = new Float64Array(16);
	/** Weight shaping: one factor per leg the mask actually puts pipe in. */
	const weightFactor = (i: number, mask: number): number => {
		if (!pcw) return 1;
		let f = 1;
		for (let d = 0; d < 4; d++) if (mask & DIR_BITS[d]) f *= pcw[i * 4 + d];
		return f;
	};
	const collapseCell = (dom: Uint32Array, i: number): void => {
		const off = i * NW;
		let total = 0;
		shapeW.fill(0);
		if (dom[off] & 1) {
			shapeW[0] = BLANK_WEIGHT;
			total += BLANK_WEIGHT;
		}
		for (let m = 1; m <= 15; m++)
			if (intersectsAt(dom, off, T_OFMASK[m])) {
				shapeW[m] = maskWeight(m) * weightFactor(i, m);
				total += shapeW[m];
			}
		let r = rng() * total;
		let chosen = -1;
		for (let m = 0; m <= 15; m++)
			if (shapeW[m] > 0) {
				r -= shapeW[m];
				if (r <= 0) {
					chosen = m;
					break;
				}
			}
		if (chosen < 0)
			for (let m = 15; m >= 0; m--)
				if (shapeW[m] > 0) {
					chosen = m;
					break;
				}
		let tile = 0;
		if (chosen > 0) {
			const cls = T_OFMASK[chosen];
			let k = 0;
			for (let w = 0; w < NW; w++) k += popcnt32(dom[off + w] & cls[w]);
			let pick = Math.min(k - 1, Math.floor(rng() * k));
			outer: for (let w = 0; w < NW; w++) {
				let v = dom[off + w] & cls[w];
				while (v) {
					const lsb = v & -v;
					if (pick === 0) {
						tile = (w << 5) + (31 - Math.clz32(lsb));
						break outer;
					}
					pick--;
					v ^= lsb;
				}
			}
		}
		for (let w = 0; w < NW; w++) dom[off + w] = 0;
		dom[off + (tile >> 5)] |= 1 << (tile & 31);
		cnt[i] = 1;
		enq(i);
	};

	const singleTile = (dom: Uint32Array, i: number): number => {
		const off = i * NW;
		for (let w = 0; w < NW; w++) {
			const v = dom[off + w];
			if (v) return (w << 5) + (31 - Math.clz32(v & -v));
		}
		return 0;
	};

	const extract = (dom: Uint32Array): { score: number; net: DripNetwork } => {
		const cells: DripCell[] = [];
		for (let i = 0; i < n; i++) {
			const t = singleTile(dom, i);
			if (t === 0) continue;
			cells.push({
				col: i % cols,
				row: (i / cols) | 0,
				connections: TILE_MASK[t],
				band: wdist[i] + TILE_OFF[t],
				emitter: emitterFlag[i] === 1,
				...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
			});
		}

		// Prune dead ends: a non-emitter leaf's single edge is necessarily its
		// parent edge, so it serves nobody downstream — strip it, and keep
		// stripping as its parent may become a leaf in turn. WFC's random pipe
		// rolls each drag a whole tendril chain back toward the source; this
		// removes every one of them while leaving the same rooted tree over the
		// cells that matter. Strictly cheaper, so it runs before scoring.
		const srcKey = source.row * cols + source.col;
		const idxOf = new Map<number, number>();
		for (let k = 0; k < cells.length; k++) idxOf.set(cells[k].row * cols + cells[k].col, k);
		const removed = new Uint8Array(cells.length);
		const isPrunable = (k: number): boolean => {
			const c = cells[k];
			return (
				!removed[k] && !c.emitter && popc4(c.connections) === 1 && c.row * cols + c.col !== srcKey
			);
		};
		const stack: number[] = [];
		for (let k = 0; k < cells.length; k++) if (isPrunable(k)) stack.push(k);
		let pruned = 0;
		while (stack.length) {
			const k = stack.pop()!;
			if (!isPrunable(k)) continue;
			const c = cells[k];
			const bit = c.connections;
			removed[k] = 1;
			c.connections = 0;
			pruned++;
			const nCol = c.col + (bit === E ? 1 : bit === W ? -1 : 0);
			const nRow = c.row + (bit === S ? 1 : bit === N ? -1 : 0);
			const nk = idxOf.get(nRow * cols + nCol);
			if (nk !== undefined && !removed[nk]) {
				const opp = bit === N ? S : bit === S ? N : bit === E ? W : E;
				cells[nk].connections &= ~opp;
				if (isPrunable(nk)) stack.push(nk);
			}
		}
		const kept = pruned === 0 ? cells : cells.filter((_, k) => !removed[k]);

		let bits = 0,
			elbows = 0,
			tees = 0,
			crosses = 0,
			nonEmitter = 0;
		for (const c of kept) {
			const p = popc4(c.connections);
			bits += p;
			if (p === 2 && c.connections !== (N | S) && c.connections !== (E | W)) elbows++;
			else if (p === 3) tees++;
			else if (p === 4) crosses++;
			if (!c.emitter) nonEmitter++;
		}
		const tubingM = (bits / 2) * cellM;
		const net: DripNetwork = {
			zoneId: input.zoneId,
			grid,
			source: { col: source.col, row: source.row },
			cells: kept,
			emitterLph: input.emitterLph,
			tubingM,
			fittings: { elbows, tees, crosses },
			attempts: 0,
			notes: pruned > 0 ? [`pruned ${pruned} dead-end cells`] : []
		};
		// Priced as it is laid, not as the grid stepped it out.
		withTautMeters(net);
		return { score: scoreFor(input, net), net };
	};

	// -- Attempt loop: restart on contradiction, collect samples, keep the best.
	//
	//    Adaptive: the floor is `samples` good solves as before, but a run whose
	//    best sample still spends more than TUBING_BOUND x the greedy tree's
	//    tubing keeps sampling on whatever restart budget is left. Cheap pipe is
	//    the one axis the baseline is authoritative on, so it is the one axis
	//    worth spending the leftover budget chasing.
	const solutions: { score: number; net: DripNetwork }[] = [];
	// The rail is measured against the LEAST tubing either deterministic pass
	// found. Since T-014-01 the refinement pass optimizes the installer's bill
	// rather than meters, so the refined tree may deliberately carry a little
	// more pipe than the raw greedy one to save a junction — and a rail that
	// moved with it would quietly loosen every time it did. Cheap pipe is the
	// one axis the greedy tree is authoritative on, so it stays the yardstick.
	const baselineM = baseline
		? greedy
			? Math.min(laidM(greedy), laidM(baseline))
			: laidM(baseline)
		: null;
	const boundM = baselineM !== null ? (input.tubingBound ?? TUBING_BOUND) * baselineM : Infinity;
	const withinBound = (): boolean => {
		for (const sol of solutions) if (laidM(sol.net) <= boundM + 1e-9) return true;
		return false;
	};
	let attempts = 0;
	while (attempts < maxAttempts && (solutions.length < samples || !withinBound())) {
		attempts++;
		const dom = baseDom.slice();
		cnt.set(baseCnt);
		qh = qt = 0;
		inQ.fill(0);
		let ok = true;
		for (;;) {
			// Cell choice: forced-pipe cells (BLANK already pruned — emitters and
			// cells a collapsed pipe points at) collapse first, FARTHEST from the
			// source first, so parent chains march from the emitters toward the
			// source while near-source cells stay uncommitted until the chains
			// arrive. (Growing the source side first freezes a stub whose mask
			// cannot accept late arrivals — instant contradiction.) Free cells
			// then collapse by min-entropy, ties by ascending BFS distance.
			let bestI = -1,
				bestF = -1,
				bestC = 0x7fffffff,
				bestD = 0x7fffffff;
			for (let i = 0; i < n; i++) {
				const ci = cnt[i];
				if (ci <= 1) continue;
				const f = 1 - (dom[i * NW] & 1); // 1 = blank no longer possible
				if (f < bestF) continue;
				const better =
					f > bestF ||
					(f === 1
						? wdist[i] > bestD || (wdist[i] === bestD && ci < bestC)
						: ci < bestC || (ci === bestC && wdist[i] < bestD));
				if (better) {
					bestF = f;
					bestC = ci;
					bestD = wdist[i];
					bestI = i;
				}
			}
			if (bestI < 0) break; // fully collapsed
			collapseCell(dom, bestI);
			if (!propagate(dom)) {
				ok = false;
				break;
			}
		}
		if (ok) solutions.push(extract(dom));
	}

	if (solutions.length === 0) return null;
	// The bound is a rail, not a term in the score: samples that stayed inside
	// it are the ones eligible to ship, and the cheapest INSTALL among those is
	// the one that does. (Before T-014-01 score and tubing pulled the same way
	// closely enough that picking the best-scoring sample outright landed
	// inside the rail on its own. Pricing junctions honestly parted them: a
	// sample can now win on fittings while spending more pipe than the greedy
	// tree ever needed, and that sample must not ship over one that did both.)
	const eligible = solutions.filter((s) => laidM(s.net) <= boundM + 1e-9);
	const pool = eligible.length > 0 ? eligible : solutions;
	let best = pool[0],
		worst = solutions[0];
	for (const s of pool) if (s.score < best.score) best = s;
	for (const s of solutions) if (s.score > worst.score) worst = s;
	// -- What ships. Inside the bound, the best-scoring sample: the shaping was
	//    paid for and the pipe bill stayed close to the deterministic tree's.
	//    Outside it, the better of that sample and the baseline BY TUBING —
	//    the axis the baseline is authoritative on — so the plan never ships a
	//    network that costs more pipe than the greedy router already proved was
	//    enough. (Its own score would be the wrong judge here: it prices turns
	//    and staircases too, which is exactly the taste the bound is holding to
	//    account.)
	const held = eligible.length > 0;
	let net = best.net;
	let fellBack = false;
	if (!held && baseline && laidM(baseline) < laidM(net) - 1e-9) {
		net = baseline;
		fellBack = true;
	}
	// Sharing changes what "better" means. Once there is a trench in the ground
	// the honest cost of a run is the ground it opens, not the pipe it lays,
	// and the greedy router is the one that chases open ground on purpose. So
	// with `openGround` in hand the baseline is judged on the same shared-aware
	// score as the sample and ships when it wins — turns, tees and staircases
	// still priced, so a tidy sample that opens no more ground still ships.
	if (!fellBack && baseline && input.openGround) {
		const open = input.openGround;
		if (scoreFor(input, baseline) < scoreFor(input, net) - 1e-9) {
			net = baseline;
			fellBack = true;
		}
	}
	const shippedScore = scoreFor(input, net);
	const ratio = baseline && laidM(baseline) > 0 ? laidM(net) / laidM(baseline) : null;
	const baselineNotes = fellBack ? net.notes : [];
	net.attempts = attempts;
	net.notes = [
		`grid ${cols}x${rows} @ ${cellM} m; working region ${workCells}/${n} cells (corridor margin ${CORRIDOR_MARGIN} around source->emitter BFS paths)`,
		`samples ${solutions.length}/${samples} in ${attempts} attempts (budget ${maxAttempts})`,
		`score ${shippedScore.toFixed(2)} (worst sample ${worst.score.toFixed(2)}); ${scoreTerms(pricesFor(input))} + ${penalty}*parallel-run pairs`,
		`heuristics: bands limited to [bfs, bfs+${OFFS - 1}]; forced-pipe cells collapse first (farthest from source first, so chains grow emitter->source), then free cells by min-domain with ascending-BFS tie-break; shape weights blank 20 / end 4 / straight 7 / elbow 0.5 / tee 0.5 / cross 0.1, uniform over parent+band within a shape`,
		...baselineNotes
	];
	if (laidM(net) < net.tubingM - 1e-9) net.notes.push(tautNote(laidM(net), net.tubingM));
	if (baseline)
		net.notes.push(
			`trunk bias on: the ${baseline.cells.length} cells of the greedy Steiner tree (${baseline.tubingM.toFixed(2)} m) sample at ${TRUNK_WEIGHT}x their flat weight`,
			`tubing bound ${input.tubingBound ?? TUBING_BOUND}x the greedy tree = ${boundM.toFixed(2)} m of taut pipe; ` +
				`shipped ${laidM(net).toFixed(2)} m at ratio ${ratio === null ? 'n/a' : ratio.toFixed(3)} ` +
				`after ${solutions.length} samples in ${attempts}/${maxAttempts} attempts — ` +
				(held
					? 'inside the bound'
					: fellBack
						? 'budget spent above the bound, so the deterministic tree ships instead'
						: 'budget spent above the bound, and the best sample still beat the greedy tree')
		);
	if (input.openGround) {
		let openCells = 0;
		for (let i = 0; i < n; i++) if (input.openGround[i]) openCells++;
		net.notes.push(
			`trench sharing on: ${openCells} cells of ground earlier networks already opened (and the ground beside it) sample at ${SHARED_TRENCH_WEIGHT}x their flat weight`
		);
	}
	if (input.perCellWeight)
		net.notes.push(
			`slope shaping on: pipe directions steeper than ${(CONTOUR_GRADE * 100).toFixed(1)}% grade (8 degrees) sample at ${STEEP_WEIGHT} of their flat weight`
		);
	const span = emitterElevationSpanM(input, emitterFlag);
	if (span !== null && span >= ZONE_ELEVATION_SPAN_M)
		net.notes.push(
			`this zone's emitters spread ${span.toFixed(1)} m top to bottom, more than the ${ZONE_ELEVATION_SPAN_M} m a single drip run should cover. Give the bottom third of it its own zone, so the low plants are not watered at the pressure the high ones need.`
		);
	return net;
}

/**
 * How far a zone's emitter cells spread in elevation, meters — null when the
 * input carries no ground heights (a flat plan, or one built without terrain).
 */
function emitterElevationSpanM(input: DripInput, emitterFlag: Uint8Array): number | null {
	const z = input.cellElevationM;
	if (!z) return null;
	let lo = Infinity,
		hi = -Infinity;
	for (let i = 0; i < emitterFlag.length; i++) {
		if (!emitterFlag[i]) continue;
		if (z[i] < lo) lo = z[i];
		if (z[i] > hi) hi = z[i];
	}
	return hi < lo ? null : hi - lo;
}

const setBit0 = (dom: Uint32Array, off: number, t: number): void => {
	dom[off + (t >> 5)] |= 1 << (t & 31);
};

const orInto = (dst: Uint32Array, src: Uint32Array): void => {
	for (let w = 0; w < NW; w++) dst[w] |= src[w];
};

// ---------------------------------------------------------------------------
// validateNetwork — rechecks everything from first principles.
// ---------------------------------------------------------------------------

/**
 * Recheck a solved network against the input it claims to satisfy.
 *
 * Pass `yard` to also re-ask keep-out.ts where digging is allowed, cell by
 * cell, instead of trusting `input.passable`. That catches a mask built from
 * the wrong yard as well as pipe laid on ground the mask already forbade.
 */
export function validateNetwork(net: DripNetwork, input: DripInput, yard?: Yard): string[] {
	const v: string[] = [];
	const { cols, rows, cellM } = input.grid;
	const origin = input.grid.origin;
	const inGrid = (c: number, r: number): boolean =>
		Number.isInteger(c) && Number.isInteger(r) && c >= 0 && c < cols && r >= 0 && r < rows;
	const cellCenter = (c: number, r: number): Vec2 => [
		origin[0] + (c + 0.5) * cellM,
		origin[1] + (r + 0.5) * cellM
	];

	if (net.grid.cols !== cols || net.grid.rows !== rows || net.grid.cellM !== cellM)
		v.push('network grid does not match input grid');
	if (net.source.col !== input.source.col || net.source.row !== input.source.row)
		v.push(
			`network source (${net.source.col},${net.source.row}) != input source (${input.source.col},${input.source.row})`
		);

	const byIdx = new Map<number, DripCell>();
	for (const cell of net.cells) {
		const label = `cell (${cell.col},${cell.row})`;
		if (!inGrid(cell.col, cell.row)) {
			v.push(`${label} is outside the ${cols}x${rows} grid`);
			continue;
		}
		const i = cell.row * cols + cell.col;
		if (byIdx.has(i)) {
			v.push(`${label} appears more than once`);
			continue;
		}
		byIdx.set(i, cell);
		if (!input.passable[i]) v.push(`${label} sits on an impassable cell`);
		else if (yard && !isLayable(cellCenter(cell.col, cell.row), yard, input.surfaceCross === true))
			v.push(
				input.surfaceCross === true
					? `${label} sits on ground no line may cross`
					: `${label} sits on ground that may not be dug`
			);
		if (!Number.isInteger(cell.connections) || cell.connections < 1 || cell.connections > 15)
			v.push(`${label} has invalid connections mask ${cell.connections}`);
		if (!Number.isInteger(cell.band) || cell.band < 0 || cell.band > input.maxBands)
			v.push(`${label} band ${cell.band} outside [0, ${input.maxBands}]`);
	}

	// Edge pairing and band steps.
	let bits = 0;
	for (const [i, cell] of byIdx) {
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			bits++;
			const nc = c + DC[d],
				nr = r + DR[d];
			if (!inGrid(nc, nr)) {
				v.push(`cell (${c},${r}) points ${DIR_NAME[d]} off the grid`);
				continue;
			}
			const nb = byIdx.get(nr * cols + nc);
			if (!nb) {
				v.push(`cell (${c},${r}) points ${DIR_NAME[d]} at a non-pipe cell`);
				continue;
			}
			if (!(nb.connections & DIR_BITS[OPP[d]]))
				v.push(
					`edge pairing broken: (${c},${r}) points ${DIR_NAME[d]} but (${nc},${nr}) does not point back`
				);
			else if (Math.abs(cell.band - nb.band) !== 1)
				v.push(
					`band step broken: (${c},${r}) band ${cell.band} connected to (${nc},${nr}) band ${nb.band}`
				);
		}
	}

	// Source and the unique-parent rule.
	const srcI = input.source.row * cols + input.source.col;
	const src = byIdx.get(srcI);
	if (!src) v.push('source cell carries no pipe');
	else if (src.band !== 0) v.push(`source band is ${src.band}, expected 0`);
	for (const [i, cell] of byIdx) {
		if (i === srcI) continue;
		if (cell.band === 0) v.push(`non-source cell (${cell.col},${cell.row}) has band 0`);
		let parents = 0;
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			const nc = c + DC[d],
				nr = r + DR[d];
			if (!inGrid(nc, nr)) continue;
			const nb = byIdx.get(nr * cols + nc);
			if (nb && nb.connections & DIR_BITS[OPP[d]] && nb.band === cell.band - 1) parents++;
		}
		if (parents !== 1)
			v.push(
				`cell (${cell.col},${cell.row}) has ${parents} connected neighbors at band ${cell.band - 1}, expected exactly 1`
			);
	}

	// Emitters: all present, pipe, flagged — and no phantom flags.
	//
	// A RELAXED terminal (T-023-01) is reached rather than plumbed to: the run
	// satisfies it by passing within `reachM` of where the device really stands,
	// and the flexible tail covers what is left. So the rule for one of those is
	// measured on the polyline the network really lays, and the cell that
	// closest point falls in is the cell that has to carry the flag. The
	// guarantee is not weaker, it is the same guarantee said in meters: a
	// terminal is served by pipe, and the pipe is close enough to reach it.
	const emitterIdx = new Set<number>();
	const wantLph = new Map<number, number>();
	let laid: Vec2[][] | null = null;
	for (const e of input.emitters) {
		if (!inGrid(e.col, e.row)) {
			v.push(`input emitter (${e.col},${e.row}) is outside the grid`);
			continue;
		}
		let i = e.row * cols + e.col;
		const reachM = e.reachM ?? 0;
		const own = byIdx.get(i);
		// `reachM` is PERMISSION, not obligation. A router that plumbed straight
		// to the cell — which is what the grid router does with every terminal —
		// has satisfied the terminal the strict old way, and is read the strict
		// old way. Only a run that did NOT come to the cell has to show it comes
		// close enough to reach across.
		if (reachM > 0 && e.at && !(own && own.emitter)) {
			laid = laid ?? networkPolylines(net, yard);
			const near = nearestOnLines(laid, e.at);
			if (!near || near.distM > reachM + 1e-9) {
				v.push(
					`the terminal at (${e.at[0].toFixed(2)},${e.at[1].toFixed(2)}) stands ` +
						`${near ? near.distM.toFixed(2) : '∞'} m off this run's pipe, past the ` +
						`${reachM.toFixed(2)} m of flexible pipe that is meant to reach it`
				);
				continue;
			}
			// Which cell the pipe is tapped in. The polyline is continuous and the
			// cell chain that carries it is not — a leg run diagonally passes
			// through corners the 4-connected chain steps around — so the cell is
			// the nearest one of this network's own, and the flagged one where
			// there is a choice.
			const served = servingCell(net, near.at);
			if (!served) {
				v.push(
					`the terminal at (${e.at[0].toFixed(2)},${e.at[1].toFixed(2)}) is reached from ` +
						`a cell that carries no pipe`
				);
				continue;
			}
			i = served.row * cols + served.col;
		}
		emitterIdx.add(i);
		// Two devices served off one cell is one tee with two risers, so what the
		// cell has to discharge is what both of them draw.
		wantLph.set(i, (wantLph.get(i) ?? 0) + (e.lph ?? net.emitterLph));
		const cell = byIdx.get(i);
		if (!cell) v.push(`emitter (${i % cols},${(i / cols) | 0}) carries no pipe`);
		else if (!cell.emitter)
			v.push(`emitter (${i % cols},${(i / cols) | 0}) is not flagged as an emitter`);
	}
	for (const [i, lph] of wantLph) {
		const cell = byIdx.get(i);
		if (!cell || !cell.emitter) continue; // already said, above
		if (emitterFlowLph(net, cell) !== lph)
			v.push(
				`emitter (${cell.col},${cell.row}) discharges ${emitterFlowLph(net, cell)} Lph, the input asked for ${lph}`
			);
	}
	for (const [i, cell] of byIdx) {
		if (cell.emitter && !emitterIdx.has(i))
			v.push(`cell (${cell.col},${cell.row}) is flagged emitter but is not an input emitter`);
		if (!cell.emitter && cell.emitterLph !== undefined)
			v.push(`cell (${cell.col},${cell.row}) carries no emitter but names a discharge`);
		if (cell.emitterLph !== undefined && !(cell.emitterLph > 0))
			v.push(
				`cell (${cell.col},${cell.row}) discharges ${cell.emitterLph} Lph, which is not a flow`
			);
	}

	// Explicit BFS over pipe edges: everything reachable, edges == cells - 1.
	if (src) {
		const seen = new Set<number>([srcI]);
		const stack = [srcI];
		while (stack.length) {
			const i = stack.pop()!;
			const cell = byIdx.get(i)!;
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				if (!(cell.connections & DIR_BITS[d])) continue;
				const nc = c + DC[d],
					nr = r + DR[d];
				if (!inGrid(nc, nr)) continue;
				const j = nr * cols + nc;
				const nb = byIdx.get(j);
				if (nb && nb.connections & DIR_BITS[OPP[d]] && !seen.has(j)) {
					seen.add(j);
					stack.push(j);
				}
			}
		}
		if (seen.size !== byIdx.size)
			v.push(
				`pipe graph not connected: ${seen.size}/${byIdx.size} cells reachable from the source`
			);
	}
	if (bits % 2 !== 0) v.push('odd total of connection bits — an edge is unpaired');
	const edges = bits / 2;
	if (edges !== byIdx.size - 1)
		v.push(`edge count ${edges} != cells-1 (${byIdx.size - 1}) — the pipe graph is not a tree`);
	if (Math.abs(net.tubingM - edges * cellM) > 1e-6)
		v.push(`tubingM ${net.tubingM} != edges * cellM = ${edges * cellM}`);

	// Fittings recount.
	let elbows = 0,
		tees = 0,
		crosses = 0;
	for (const cell of byIdx.values()) {
		const p = popc4(cell.connections);
		if (p === 2 && cell.connections !== (N | S) && cell.connections !== (E | W)) elbows++;
		else if (p === 3) tees++;
		else if (p === 4) crosses++;
	}
	if (
		net.fittings.elbows !== elbows ||
		net.fittings.tees !== tees ||
		net.fittings.crosses !== crosses
	)
		v.push(
			`fittings mismatch: reported ${JSON.stringify(net.fittings)}, recounted {elbows:${elbows},tees:${tees},crosses:${crosses}}`
		);

	return v;
}
