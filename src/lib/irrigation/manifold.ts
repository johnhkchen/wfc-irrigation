/**
 * The trench truth: where the valves actually sit, and the buried mainline
 * that gets water to them.
 *
 * Up to T-009-01 every station opened off "the diggable cell nearest the tap"
 * and the wire was measured crow-flies. Both were fictions, and they were the
 * last two in the supply story. A real retrofit puts the solenoids together in
 * one or two valve boxes on open ground beside the tap, runs 25 mm buried
 * mainline out to them through the backflow preventer, and drops the wire in
 * the same trench as the pipe. This module is that arrangement, and it is the
 * single place the rest of the planner asks "how far is it, along the ground,
 * from the tap to this valve?".
 *
 * Three pieces:
 *
 * - **Valve boxes.** At most two, because a manifold you cannot kneel in front
 *   of is a manifold nobody services. Each holds up to {@link VALVES_PER_BOX}
 *   solenoids. They go on diggable ground a trench can actually reach from the
 *   tap, within {@link MANIFOLD_NEAR_TAP_M} of it, and the pair chosen is the
 *   pair that digs the least ground overall — mainline out plus a straight-line
 *   estimate of each station's run home.
 *
 * - **Mainline.** Routed deterministically (T-013-02): the refined Steiner tree
 *   from steiner.ts, one leg at a time with exactly one must-reach cell — tap →
 *   first box, then first box → second box where there is one. A leg has fixed
 *   terminals and no shape to discover, so the greedy tree refined IS the
 *   answer; the sampler is run once for the comparison note and nothing more.
 *   The backflow preventer sits at the tap end of that first run, which is the
 *   only place it can go.
 *
 * - **Trench meters.** Pipe and wire share a trench, and two runs that follow
 *   the same cells share it too. {@link sharedTrenchM} counts the ground opened
 *   ONCE, which is the number a person digging actually cares about.
 *
 * This module also owns the trench raster itself ({@link trenchGrid},
 * {@link nearestDiggableCell}) because laterals and mainline have to be laid on
 * the same cells for "shared trench" to mean anything.
 *
 * Units follow types.ts: meters, plan-local, y DOWN. Station flow is Lpm, the
 * solver speaks Lph. Pure and framework-free — no DOM, no `Math.random`; the
 * same yard and stations always give the same manifold.
 */
import type { DripNetwork, GridSpec, SprinklerHead, SprinklerLayout, Vec2, Yard } from './types';
import type { PipeClass } from './components';
import type { RunRisk } from './risk';
import { PIPE_CLASSES } from './components';
import type { Station } from './stations';
import type { DripInput } from './wfc';
import type { SupplyRouter } from './steiner';
import { routeSupply } from './steiner';
import type { OpenGround } from './trenches';
import { openGround, openGroundMask, recordTrench, trenchLedger } from './trenches';
import { diggableMask } from './keep-out';
import { reachableMask } from './reach';
import { dist } from './geometry';
import { riskFor } from './risk';

/** Liters/hour in one liter/minute — stations are labeled Lpm, the solver reads Lph. */
const LPH_PER_LPM = 60;

/**
 * Trench raster resolution, meters. Half a meter is the trencher's own
 * granularity, and mainline and laterals both lay on it so a meter of ground
 * opened by one can be recognized as the same meter opened by the other.
 */
export const TRENCH_CELL_M = 0.5;

/** What the mainline is made of: 25 mm buried pipe (components.ts `mainline`). */
export const MAINLINE_PIPE_CLASS: PipeClass = 'mainline';

/**
 * Solenoids one valve box holds. A jumbo rectangular box takes four bodies
 * with room to get a hand around the unions; past that you are stacking valves
 * you will never service.
 */
export const VALVES_PER_BOX = 4;

/** Valve boxes a yard gets, at most — one manifold, or two if it must be split. */
export const MAX_VALVE_BOXES = 2;

/**
 * How far from the tap a valve box may sit, meters. The manifold is serviced
 * standing at the tap with the timer on the wall behind you; further than this
 * and it is not a manifold any more, it is a second headworks.
 */
export const MANIFOLD_NEAR_TAP_M = 6;

/**
 * How far from the tap a valve box must sit AT LEAST, meters. Nobody puts a
 * valve box on top of the spigot: the backflow preventer goes between them,
 * and you need room to get a wrench on both. This is also what keeps the first
 * mainline leg from being a run of zero meters that nothing can be measured
 * against.
 */
export const MANIFOLD_MIN_TAP_M = 1;

/** One valve box: where it is dug in, and which valves live in it. */
export interface ValveBox {
	/** `box-1`, `box-2` — `box-1` is the one the tap's mainline reaches first. */
	id: string;
	/** Center of the box's trench cell, plan meters. */
	at: Vec2;
	cell: { col: number; row: number };
	/** The stations whose solenoids sit in this box, in station order. */
	stationIds: string[];
	/**
	 * True where this box is NOT part of the manifold by the tap but a box of
	 * its own, set over a tee cut into the mainline out where its zone's
	 * planting is (T-022-02, tap-in.ts). A remote box holds one solenoid and
	 * that zone's filter-and-reducer kit, and it is a real station in every
	 * other respect: same glyphs, same timer slot, same program.
	 *
	 * Absent on every manifold box, which is every box this planner placed
	 * before remote stations existed.
	 */
	remote?: boolean;
	/**
	 * How far the water travels along pressurized pipe from the tap to this
	 * box's tee, meters — set on a remote box and nowhere else. It is what the
	 * solenoid's wire has to run, and it is the number the origin note quotes.
	 */
	tapInAtM?: number;
	/**
	 * The box by the tap this station's solenoid WOULD have sat in — set on a
	 * remote box and nowhere else.
	 *
	 * A remote box is a decision, and a decision has to stay askable: this is
	 * what lets anything holding a finished plan re-price the choice against
	 * the control it was actually weighed against, rather than against a
	 * manifold that has already moved.
	 */
	homeBoxId?: string;
}

/** One leg of the mainline, tap → box or box → box. */
export interface MainlineRun {
	/** `tap` or the id of the box this leg leaves from. */
	fromId: string;
	/** The id of the box this leg arrives at. */
	toId: string;
	/** The routed run, or null when no trench gets there (or there is nothing to dig). */
	net: DripNetwork | null;
	/** Ground opened by this leg, meters. Zero when the box sits on the tap's own cell. */
	lengthM: number;
	/**
	 * True where this leg is a BRANCH off the trunk rather than the next
	 * stretch of it: the main carried out to a remote valve box's tee
	 * (T-022-02, tap-in.ts).
	 *
	 * It is still mainline in every way that matters — same class, same trench,
	 * same parts list — but it does not extend the line, so anything measuring
	 * how far along the mainline a point stands has to walk the trunk alone.
	 * Absent on every leg the manifold itself routes.
	 */
	spur?: boolean;
}

/** The manifold: the boxes, the mainline that feeds them, and what to know about it. */
export interface Manifold {
	/** The raster every trench in this yard is laid on. */
	grid: GridSpec;
	/** The diggable cell the mainline leaves the tap from. */
	tapCell: { col: number; row: number };
	/** Center of that cell, plan meters — where the buried run actually starts. */
	tapAt: Vec2;
	/** Where the backflow preventer sits: at the tap end of the first mainline leg. */
	backflowAt: Vec2;
	/** One or two boxes, `box-1` first. */
	boxes: ValveBox[];
	/** The mainline legs, in the order the water takes them. */
	runs: MainlineRun[];
	/** What a person should know about this manifold, in plain words. */
	notes: string[];
}

/** Options `planManifold` takes. */
export interface ManifoldOptions {
	/** Trench raster resolution, meters (default {@link TRENCH_CELL_M}). */
	cellM?: number;
	/** How far from the tap a box may sit, meters (default {@link MANIFOLD_NEAR_TAP_M}). */
	nearTapM?: number;
	/** Solver seed; a new seed is a new mainline route ("reshuffle"). */
	seed?: number;
	/**
	 * The yard's open ground (trenches.ts). The mainline is the first thing
	 * dug, so it usually arrives empty and leaves holding the legs it routed —
	 * which is what every later run reads to find the corridor. Passing one in
	 * is how the yard's networks come to share a trench at all; leaving it out
	 * routes the mainline exactly as T-009-02 did.
	 */
	openGround?: OpenGround;
	/**
	 * Which router lays the mainline (default `steiner`, and nothing shipping
	 * ever asks for anything else). The mainline's terminals are fixed — the
	 * tap at one end, a valve box at the other — so there is no layout to
	 * discover and the deterministic tree is simply the best known route. The
	 * `wfc` setting is here so a test can dig the same yard the old way.
	 */
	router?: SupplyRouter;
	/**
	 * Plan supply runs in the OPEN — on true free-space Euclidean distances —
	 * before validating them on the grid (T-019-01, open-tree.ts). Default true,
	 * and true is the shipping behavior.
	 *
	 * Only a test standing up the pre-T-019-01 control has any business turning
	 * it off. Routing only: no hard rule, no domain and no validator reads it,
	 * and the banded-WFC solver does not read it at all.
	 */
	openRoute?: boolean;
	/**
	 * What a meter of mainline inside a TREE'S RISK DISK costs, as a multiple
	 * of the same meter on ordinary ground (risk.ts). Default
	 * `RISK_COST_FACTOR`, and that is the shipping behavior: the main is
	 * pressurized pipe in a trench, and the trench beside a trunk is the one
	 * somebody has to reopen through roots.
	 *
	 * Only a test standing up the pre-T-023-02 control has any business setting
	 * it to 1. Routing only: no hard rule and no validator reads it.
	 */
	riskFactor?: number;
}

// ---------------------------------------------------------------------------
// The trench raster — shared by the mainline and every lateral
// ---------------------------------------------------------------------------

/** The raster every trench in one yard is laid on. */
export function trenchGrid(yard: Yard, cellM: number = TRENCH_CELL_M): GridSpec {
	return {
		origin: [0, 0],
		cellM,
		cols: Math.max(1, Math.round(yard.size[0] / cellM)),
		rows: Math.max(1, Math.round(yard.size[1] / cellM))
	};
}

/** Center of a trench cell, plan meters. */
export function cellCenter(grid: GridSpec, col: number, row: number): Vec2 {
	return [grid.origin[0] + (col + 0.5) * grid.cellM, grid.origin[1] + (row + 0.5) * grid.cellM];
}

/**
 * The diggable cell nearest a point, as a flat index, or -1 when the whole
 * yard is off limits. Ties go to the lowest index, so the answer never depends
 * on scan order.
 */
export function nearestDiggableCell(grid: GridSpec, passable: Uint8Array, p: Vec2): number {
	let best = -1;
	let bestD = Infinity;
	for (let i = 0; i < passable.length; i++) {
		if (!passable[i]) continue;
		const d = dist(cellCenter(grid, i % grid.cols, (i / grid.cols) | 0), p);
		if (d < bestD - 1e-12) {
			bestD = d;
			best = i;
		}
	}
	return best;
}

// ---------------------------------------------------------------------------
// Where each station's water is wanted
// ---------------------------------------------------------------------------

/**
 * The middle of what a station waters, plan meters — the point a box wants to
 * be near. A sprinkler station is the mean of its heads; a drip station is its
 * network's source cell, which is where its control-zone kit already stands.
 * A station whose members cannot be resolved falls back to the tap, so it
 * pulls the manifold nowhere in particular rather than off the property.
 */
export function stationCentroid(
	station: Station,
	heads: ReadonlyMap<string, SprinklerHead>,
	netByZone: ReadonlyMap<string, DripNetwork>,
	yard: Yard
): Vec2 {
	if (station.headIds && station.headIds.length > 0) {
		let x = 0;
		let y = 0;
		let n = 0;
		for (const id of station.headIds) {
			const head = heads.get(id);
			if (!head) continue;
			x += head.at[0];
			y += head.at[1];
			n++;
		}
		if (n > 0) return [x / n, y / n];
	}
	const net = netByZone.get(station.zoneId);
	if (net) return cellCenter(net.grid, net.source.col, net.source.row);
	return yard.poc;
}

/** Head lookup across every layout, by id. */
function headIndex(sprinklers: readonly SprinklerLayout[]): Map<string, SprinklerHead> {
	const byId = new Map<string, SprinklerHead>();
	for (const layout of sprinklers) for (const head of layout.heads) byId.set(head.id, head);
	return byId;
}

// ---------------------------------------------------------------------------
// Placing the boxes
// ---------------------------------------------------------------------------

/** How many boxes this many valves needs, capped at what a person can service. */
export function valveBoxCount(stationCount: number): number {
	if (stationCount <= 0) return 0;
	return Math.min(MAX_VALVE_BOXES, Math.ceil(stationCount / VALVES_PER_BOX));
}

/**
 * Cells a box may be dug into: diggable, between {@link MANIFOLD_MIN_TAP_M} and
 * `nearTapM` of the tap, and actually reachable by a trench from the tap (an
 * island of open ground behind the house is no use — see reach.ts). Falls back
 * to the nearest diggable cell anywhere when nothing qualifies, so a cramped
 * yard still gets a manifold.
 */
function boxCandidates(
	grid: GridSpec,
	passable: Uint8Array,
	reached: Uint8Array,
	yard: Yard,
	nearTapM: number
): number[] {
	const out: number[] = [];
	for (let i = 0; i < passable.length; i++) {
		if (!passable[i] || !reached[i]) continue;
		const d = dist(cellCenter(grid, i % grid.cols, (i / grid.cols) | 0), yard.poc);
		if (d < MANIFOLD_MIN_TAP_M || d > nearTapM) continue;
		out.push(i);
	}
	if (out.length > 0) return out;
	const near = nearestDiggableCell(grid, passable, yard.poc);
	return near >= 0 ? [near] : [];
}

/**
 * Assign stations to boxes: each valve goes in the box nearest what it waters,
 * and the strongest preferences are honored first so a box that fills up
 * displaces the valves that minded least. A yard with more valves than the
 * boxes hold overflows into the emptier box and says so.
 */
function assignStations(
	stations: readonly Station[],
	centroids: ReadonlyMap<string, Vec2>,
	boxAt: readonly Vec2[]
): string[][] {
	const groups: string[][] = boxAt.map(() => []);
	if (boxAt.length === 1) {
		for (const station of stations) groups[0].push(station.id);
		return groups;
	}

	const order = stations
		.map((station, index) => {
			const at = centroids.get(station.id)!;
			const d = boxAt.map((b) => dist(at, b));
			const pick = d[0] <= d[1] ? 0 : 1;
			return { id: station.id, index, pick, strength: Math.abs(d[0] - d[1]) };
		})
		.sort((a, b) => b.strength - a.strength || a.index - b.index);

	for (const { id, pick } of order) {
		const other = pick === 0 ? 1 : 0;
		if (groups[pick].length < VALVES_PER_BOX) groups[pick].push(id);
		else if (groups[other].length < VALVES_PER_BOX) groups[other].push(id);
		else groups[groups[0].length <= groups[1].length ? 0 : 1].push(id);
	}

	// Put each box's list back in station order, so two runs read the same.
	const rank = new Map(stations.map((s, i) => [s.id, i]));
	for (const group of groups) group.sort((a, b) => rank.get(a)! - rank.get(b)!);
	return groups;
}

/**
 * Pick where the boxes go: the arrangement that opens the least ground.
 *
 * The score is a straight-line ESTIMATE of the whole dig — mainline out to the
 * boxes, plus each station's run home from the box it lands in. Estimating is
 * the point: scoring every candidate by actually routing it would mean
 * thousands of solves to place two boxes, and the solver's own answer never
 * beats the straight line by enough to move the choice. Ties go to the lower
 * cell index, so placement never depends on floating-point luck.
 */
function chooseBoxes(
	grid: GridSpec,
	candidates: readonly number[],
	tapAt: Vec2,
	centroids: readonly Vec2[],
	boxCount: number
): number[] {
	const at = (i: number): Vec2 => cellCenter(grid, i % grid.cols, (i / grid.cols) | 0);

	if (boxCount <= 1) {
		let best = candidates[0];
		let bestCost = Infinity;
		for (const i of candidates) {
			const p = at(i);
			let cost = dist(tapAt, p);
			for (const c of centroids) cost += dist(p, c);
			if (cost < bestCost - 1e-9) {
				bestCost = cost;
				best = i;
			}
		}
		return [best];
	}

	const points = candidates.map(at);
	let bestA = candidates[0];
	let bestB = candidates[candidates.length - 1];
	let bestCost = Infinity;
	for (let ai = 0; ai < candidates.length; ai++) {
		const pa = points[ai];
		const tapLeg = dist(tapAt, pa);
		for (let bi = 0; bi < candidates.length; bi++) {
			if (bi === ai) continue;
			const pb = points[bi];
			let cost = tapLeg + dist(pa, pb);
			if (cost >= bestCost) continue;
			for (const c of centroids) cost += Math.min(dist(pa, c), dist(pb, c));
			if (cost < bestCost - 1e-9) {
				bestCost = cost;
				bestA = candidates[ai];
				bestB = candidates[bi];
			}
		}
	}
	return [bestA, bestB];
}

// ---------------------------------------------------------------------------
// Routing the mainline
// ---------------------------------------------------------------------------

/** The solver input for one leg of mainline: one source, one must-reach cell. */
export function buildMainlineInput(
	grid: GridSpec,
	passable: Uint8Array,
	from: { col: number; row: number },
	to: { col: number; row: number },
	carriedLph: number,
	seed?: number,
	ground?: OpenGround,
	risk?: RunRisk
): DripInput {
	const input: DripInput = {
		zoneId: 'mainline',
		grid,
		passable,
		source: from,
		emitters: [{ col: to.col, row: to.row, lph: carriedLph }],
		maxBands: Math.floor(PIPE_CLASSES[MAINLINE_PIPE_CLASS].maxRunM / grid.cellM),
		emitterLph: 0
	};
	// The trees (T-023-02). The main is pressurized pipe and pressurized pipe is
	// always dug, so every meter of it that ends up inside a risk disk is a
	// meter somebody reopens through a root mat one day.
	if (risk) input.risk = risk;
	if (seed !== undefined) input.seed = seed;
	// The second leg follows the first: box to box is ground the tap leg may
	// already have opened, and there is no reason to dig beside it.
	if (ground) input.openGround = openGroundMask(ground, grid);
	return input;
}

/** Route one leg, or say plainly that there is nothing to dig or no way through. */
function routeLeg(
	grid: GridSpec,
	passable: Uint8Array,
	yard: Yard,
	fromId: string,
	from: { col: number; row: number },
	toId: string,
	to: { col: number; row: number },
	carriedLph: number,
	seed: number | undefined,
	notes: string[],
	ground?: OpenGround,
	router?: SupplyRouter,
	openRoute?: boolean,
	riskFactor?: number
): MainlineRun {
	const risk = riskFor(yard, grid, riskFactor);
	if (from.col === to.col && from.row === to.row) {
		notes.push(
			`The mainline from ${fromId} to ${toId} is nothing to dig — they sit on the same ground.`
		);
		return { fromId, toId, net: null, lengthM: 0 };
	}
	const net = routeSupply(
		buildMainlineInput(grid, passable, from, to, carriedLph, seed, ground, risk),
		{
			tubing: MAINLINE_PIPE_CLASS,
			yard,
			// Box to box is ground the tap leg may already have opened, and the
			// open planner is told so in the same breath the solver is (T-026-03).
			...(ground ? { trenchLines: ground.lines } : {}),
			...(router ? { router } : {}),
			...(openRoute === undefined ? {} : { openRoute })
		}
	);
	if (ground) recordTrench(ground, MAINLINE_LABEL, net);
	if (!net) {
		notes.push(
			`No trench from ${fromId} reaches ${toId} within ` +
				`${PIPE_CLASSES[MAINLINE_PIPE_CLASS].maxRunM} m while staying off the ground that may ` +
				`not be dug. The valves have to go somewhere a pipe can get to.`
		);
		return { fromId, toId, net: null, lengthM: 0 };
	}
	return { fromId, toId, net, lengthM: net.tubingM };
}

// ---------------------------------------------------------------------------
// The whole manifold
// ---------------------------------------------------------------------------

/**
 * Place the valve boxes and route the mainline out to them.
 *
 * The stations come in timer order and stay in it: `box-1` is the box the
 * mainline reaches first, and every list inside is in station order, so the
 * same yard always draws the same manifold.
 */
export function planManifold(
	stations: readonly Station[],
	sprinklers: readonly SprinklerLayout[],
	dripNets: readonly DripNetwork[],
	yard: Yard,
	opts: ManifoldOptions = {}
): Manifold {
	const cellM = opts.cellM ?? TRENCH_CELL_M;
	const grid = trenchGrid(yard, cellM);
	const passable = diggableMask(grid, yard);
	const notes: string[] = [];

	const tapIndex = nearestDiggableCell(grid, passable, yard.poc);
	const tapCell =
		tapIndex >= 0
			? { col: tapIndex % grid.cols, row: (tapIndex / grid.cols) | 0 }
			: { col: 0, row: 0 };
	const tapAt = cellCenter(grid, tapCell.col, tapCell.row);
	if (tapIndex < 0) {
		notes.push(
			'There is no ground in this yard a pipe may be buried in, so no mainline can leave the tap.'
		);
	}

	const empty: Manifold = {
		grid,
		tapCell,
		tapAt,
		backflowAt: tapAt,
		boxes: [],
		runs: [],
		notes
	};
	if (stations.length === 0) {
		notes.push('There are no valves yet, so there is no manifold to put them in.');
		return empty;
	}
	if (tapIndex < 0) return empty;

	const heads = headIndex(sprinklers);
	const netByZone = new Map(dripNets.map((net) => [net.zoneId, net]));
	const centroids = new Map(
		stations.map((s) => [s.id, stationCentroid(s, heads, netByZone, yard)] as const)
	);

	const reached = reachableMask(yard, grid, passable);
	const candidates = boxCandidates(
		grid,
		passable,
		reached,
		yard,
		opts.nearTapM ?? MANIFOLD_NEAR_TAP_M
	);
	if (candidates.length === 0) {
		notes.push('No ground near the tap can be dug, so the valves have nowhere to go.');
		return empty;
	}

	const boxCount = valveBoxCount(stations.length);
	const picked = chooseBoxes(
		grid,
		candidates,
		tapAt,
		stations.map((s) => centroids.get(s.id)!),
		boxCount
	);
	const boxAt = picked.map((i) => cellCenter(grid, i % grid.cols, (i / grid.cols) | 0));
	const groups = assignStations(stations, centroids, boxAt);

	const boxes: ValveBox[] = picked.map((i, k) => ({
		id: `box-${k + 1}`,
		at: boxAt[k],
		cell: { col: i % grid.cols, row: (i / grid.cols) | 0 },
		stationIds: groups[k]
	}));
	for (const box of boxes) {
		if (box.stationIds.length > VALVES_PER_BOX) {
			notes.push(
				`${box.stationIds.length} valves is more than one box holds comfortably — ` +
					`plan on a bigger box at ${box.id}, or a third one.`
			);
		}
	}

	// One valve opens at a time, so the mainline only ever carries the thirstiest
	// station. That is the number a later hydraulic pass should read off it.
	const carriedLph = stations.reduce((most, s) => Math.max(most, s.flowLpm), 0) * LPH_PER_LPM;

	const runs: MainlineRun[] = [
		routeLeg(
			grid,
			passable,
			yard,
			'the tap',
			tapCell,
			boxes[0].id,
			boxes[0].cell,
			carriedLph,
			opts.seed,
			notes,
			opts.openGround,
			opts.router,
			opts.openRoute,
			opts.riskFactor
		)
	];
	if (boxes.length > 1) {
		runs.push(
			routeLeg(
				grid,
				passable,
				yard,
				boxes[0].id,
				boxes[0].cell,
				boxes[1].id,
				boxes[1].cell,
				carriedLph,
				opts.seed,
				notes,
				opts.openGround,
				opts.router,
				opts.openRoute,
				opts.riskFactor
			)
		);
	}

	// The backflow preventer goes on the tap end of the first buried leg — it
	// has to be upstream of every valve, and that is the only place that is.
	return { grid, tapCell, tapAt, backflowAt: tapAt, boxes, runs, notes };
}

// ---------------------------------------------------------------------------
// Asking the manifold things
// ---------------------------------------------------------------------------

/**
 * A manifold with nothing in it, for the moment before a plan has been solved
 * — placing valves means routing pipe, and that is the slow pass. Everything
 * that asks it a question gets the honest "no boxes yet" answer.
 */
export function emptyManifold(yard: Yard): Manifold {
	return {
		grid: trenchGrid(yard),
		tapCell: { col: 0, row: 0 },
		tapAt: yard.poc,
		backflowAt: yard.poc,
		boxes: [],
		runs: [],
		notes: []
	};
}

/** The box a station's solenoid sits in, or null when it has no manifold. */
export function valveBoxOf(manifold: Manifold, stationId: string): ValveBox | null {
	for (const box of manifold.boxes) if (box.stationIds.includes(stationId)) return box;
	return null;
}

/**
 * How far it is from the tap to a station's valve ALONG THE TRENCH, meters —
 * the mainline legs the water, and the wire beside it, actually take to get
 * there.
 *
 * A leg that would not route has no length to add, so it contributes the
 * straight line between its two ends instead: the trench is longer than that,
 * never shorter, so nothing downstream is flattered by a run that failed. A
 * station this manifold has never heard of measures zero — it has no valve
 * here to reach.
 */
export function trenchPathM(manifold: Manifold, stationId: string): number {
	const box = valveBoxOf(manifold, stationId);
	return box ? trenchPathToBoxM(manifold, box) : 0;
}

/**
 * The same measurement for a box you already have in your hand — the trunk
 * legs out to it, or, for a box set over a tee, the pressurized run the water
 * really takes to reach it.
 *
 * A remote box does not sit at the end of the trunk, so walking the trunk to
 * find it would walk past it: what it costs to reach is what tap-in.ts
 * measured when it cut the tee, and that is what it carries.
 */
export function trenchPathToBoxM(manifold: Manifold, box: ValveBox): number {
	if (box.remote) return box.tapInAtM ?? 0;
	let total = 0;
	for (const run of manifold.runs) {
		if (run.spur) continue;
		total +=
			run.lengthM > 0 ? run.lengthM : dist(atOf(manifold, run.fromId), atOf(manifold, run.toId));
		if (run.toId === box.id) return total;
	}
	return total;
}

/** Where a leg's endpoint is: the tap, or one of the boxes. */
function atOf(manifold: Manifold, id: string): Vec2 {
	for (const box of manifold.boxes) if (box.id === id) return box.at;
	return manifold.tapAt;
}

/** Every meter of mainline the manifold lays, all legs together. */
export function mainlineM(manifold: Manifold): number {
	return manifold.runs.reduce((sum, run) => sum + run.lengthM, 0);
}

// ---------------------------------------------------------------------------
// Trench meters — the ground actually opened, counted once
// ---------------------------------------------------------------------------

/**
 * Meters of ground opened by a set of runs laid on the SAME raster, counting a
 * meter shared by two runs once.
 *
 * A trench is an edge between two neighboring cells, so the runs are reduced to
 * their edges and the edges to a set. Networks on a different raster (a drip
 * net has its own grid, and dripline in a bed is not trench anyway) are skipped
 * rather than guessed at.
 */
export function sharedTrenchM(
	grid: GridSpec,
	nets: readonly (DripNetwork | null | undefined)[]
): number {
	const ground = openGround(grid);
	// Nameless: this is the total, and only the ledger in trenches.ts cares
	// which run is in which meter.
	for (const net of nets) recordTrench(ground, 'a run', net);
	return trenchLedger(ground).totalM;
}

/** What the mainline is called when the parts list names who shares a trench. */
export const MAINLINE_LABEL = 'the mainline';

/** What the wire in that same trench is called. */
export const WIRE_LABEL = 'the valve wire';

/** The one sentence the parts list says about trench meters. */
export const TRENCH_SHARED_NOTE = 'pipe and wire share the trench';
