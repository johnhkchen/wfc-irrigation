/**
 * The hose zone: the service tier below buried pipe.
 *
 * Everything else in this folder plans PIPE, and pipe is buried. That is what
 * makes a slab a wall (islands.ts): there are no diggable cells across a
 * driveway, so a run leaving the bib on one side has no route to the pocket of
 * dirt on the other, and T-025-01 refuses that pocket out loud.
 *
 * A hose is not pipe. It travels OVERLAND — across the concrete, over the
 * lawn, round the corner of the house — and hangs back on its hook when the
 * watering is done. So a patch no trench will ever reach can still be watered
 * honestly, off a bib within hose reach, through a hose-end battery timer,
 * into a drip kit staked into the patch. This module is where that tier is
 * decided and specified.
 *
 * Two questions, and they are different:
 *
 * - **Can a hose get there?** Reach is the shortest WALKABLE path, not a
 *   straight line and not a diggable one. Walkable is everything but buildings
 *   and walls: concrete counts, lawn counts, a bed counts. The same clearance
 *   the free space keeps off un-diggable ground is kept off a wall here, so a
 *   hose is not routed through a gap it does not fit down.
 * - **Is a hose the right answer?** Yes where there is no other — an island
 *   with no tap, inside reach of a bib. And yes on an island that HAS a bib
 *   but is too small to be worth opening the ground for: under
 *   {@link HOSE_SMALL_AREA_M2} of planting wanting under
 *   {@link HOSE_SMALL_LITERS_PER_WEEK}, where a kit beats trenching on the
 *   installer's own cost model (laying.ts, passes.ts). Islands failing both
 *   stay refused exactly as T-025-01 refused them.
 *
 * A hose zone that applies is a plan object and not a shrug: a bought hose
 * length, a timer, a kit sized to the patch, a schedule off the same soil
 * clock every other zone is scheduled from, and parts-list lines for all of
 * it. The water it puts down is planned by the ordinary planner, off a VIRTUAL
 * TAP standing where the hose lands ({@link hoseTap}) — which is why the
 * heatmap, the audit, the stations and the program need no new code to see it:
 * the far end of a hose is a tap on that patch, and the planner already knows
 * what to do with a tap.
 *
 * Pure, framework-free TS. Meters, y down; volume liters, depth mm (types.ts).
 */
import type { BomLine } from './bom';
import { HOSE_END_TIMER, HOSE_END_TIMER_ITEM, hoseEndTimerSpecLine } from './components';
import { TARGET_MM_PER_WEEK } from './catalog';
import type { FreePath, FreeSpace } from './freespace';
import { freeAt, freePath, freeSpaceFor } from './freespace';
import { ringArea } from './geometry';
import type { Island, IslandMap } from './islands';
import { portionsOn } from './islands';
import { DIG_COST_PER_M, SURFACE_COST_PER_M, TEE_IN_ASSEMBLY } from './laying';
import { MIN_MACHINE_PASS_M, PASS_SETUP_COST, SHORT_PASS_FACTOR } from './passes';
import { plantsOf } from './plants';
import { defaultProgram } from './soilclock';
import { yardTaps } from './supply';
import type { Hydrozone, IrrigationPlan, Plot, Tap, Vec2, Yard } from './types';

// ---------------------------------------------------------------------------
// How far a hose goes
// ---------------------------------------------------------------------------

/**
 * How long the garden hose on the hook is, meters: **7.6** — 25 ft, the
 * default length a hose is sold and coiled at, and the one a hose reel by a
 * bib holds. A yard that keeps a longer one says so on
 * {@link Yard.hoseLengthM}; nothing here assumes a person will go and buy one.
 *
 * It is a REACH and not a budget: the run has to fit inside it walked, hook to
 * patch, or the patch is out of reach and stays refused.
 */
export const HOSE_LENGTH_M = 7.6;

/**
 * The lengths a garden hose is actually sold in, meters — 25, 50, 75 and 100
 * ft. A run of 3.1 m does not buy 3.1 m of hose; it buys the 25 ft coil, which
 * is what the parts list has to say.
 */
export const HOSE_SOLD_LENGTHS_M: readonly number[] = [7.6, 15.2, 22.9, 30.5];

/** What this yard's hose is, meters. */
export function hoseLengthM(yard: Yard): number {
	const named = yard.hoseLengthM;
	return named !== undefined && named > 0 ? named : HOSE_LENGTH_M;
}

/** The coil you buy for a run of `pathM` meters: the first sold length that holds it. */
export function boughtHoseM(pathM: number, yard: Yard): number {
	for (const sold of HOSE_SOLD_LENGTHS_M) if (sold >= pathM - 1e-9) return sold;
	return hoseLengthM(yard);
}

/**
 * How far a drip supply line may run OVERLAND from a bib, meters: **30**.
 *
 * Drip is not a trench's prisoner: 13 mm poly lies on grade, crosses a slab
 * pinned at the edges, and is how a real greenhouse conversion waters the far
 * pocket. The ceiling is hydraulic, not legal — at a hose-end timer's regulated
 * pressure and a kit's few liters a minute, thirty meters of 13 mm line loses
 * only a few kPa (`frictionLossKPa`, hydraulic-audit.ts), which the regulator's
 * own budget absorbs; much past it a fatter line or a real trench is the honest
 * answer. It is a reach for a PERMANENT line, which is why it is allowed to be
 * longer than the {@link HOSE_LENGTH_M} a person is willing to walk out and
 * coil back twice a week.
 */
export const OVERLAND_DRIP_MAX_M = 30;

/** What the parts list buys the overland supply line under. */
export const OVERLAND_TUBE_ITEM = '13 mm poly supply line';

/**
 * The yard as a person carrying a hose end sees it: buildings and walls, and
 * nothing else in the way.
 *
 * A hose crosses concrete, crosses lawn, and lies through a bed — none of that
 * stops it, and none of it may stop the search. The only thing that does is a
 * wall: `structure` ground is the one kind you cannot walk a hose over. So the
 * walkable yard keeps the structure plots and drops every other plot and every
 * standalone keep-out, and {@link freeSpaceFor} cuts its free space from
 * exactly those rings.
 *
 * Dropping the other plots costs nothing a hose cares about. The visibility
 * graph still carries every obstacle corner, which is what a shortest path is
 * made of; what goes with the plots is their offset curves, which exist to
 * make a TRENCH prefer running beside a bed edge. A hose has no such
 * preference, which is why {@link walkableSpace} also prices every meter at
 * face value.
 */
export function walkableYard(yard: Yard): Yard {
	return {
		...yard,
		plots: yard.plots.filter((plot) => plot.kind === 'structure'),
		keepOuts: []
	};
}

/**
 * How finely hose reach is sampled, meters: **0.5** — the same raster the
 * trenches are laid on, so "a hose fits down there" and "a trench fits down
 * there" are asked at the same resolution and can never disagree about a gap.
 */
export const HOSE_CELL_M = 0.5;

/** The free space a hose is routed over: walkable ground, every meter at par. */
export function walkableSpace(yard: Yard, cellM: number = HOSE_CELL_M): FreeSpace {
	return freeSpaceFor(walkableYard(yard), { cellM, edgeFollowFactor: 1 });
}

/** How far off a bib on a wall we will look for ground to stand the hose end on, meters. */
const SNAP_LIMIT_M = 1;

/** How many ways out of a bib are tried, per ring — 16 is every 22.5 degrees. */
const SNAP_DIRECTIONS = 16;

/**
 * Walkable ground at or beside `p`.
 *
 * A hose bib is screwed to the house, which means the point somebody wrote
 * down for it is often ON the wall and therefore inside the one obstacle a
 * hose has. That is a fact about where taps live and not a reason to refuse
 * the patch, so the hose end is stood on the nearest walkable ground within
 * {@link SNAP_LIMIT_M} — searched ring by ring outward, sixteen ways round
 * each ring, first hit wins, so the answer never depends on anything but the
 * geometry. Null where a bib is walled in on every side inside a meter.
 */
export function walkableNear(fs: FreeSpace, p: Vec2): Vec2 | null {
	if (freeAt(fs, p)) return p;
	const step = fs.sampleM;
	const rings = Math.max(1, Math.ceil(SNAP_LIMIT_M / step));
	for (let ring = 1; ring <= rings; ring++) {
		const r = ring * step;
		for (let k = 0; k < SNAP_DIRECTIONS; k++) {
			const a = (2 * Math.PI * k) / SNAP_DIRECTIONS;
			const q: Vec2 = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
			if (freeAt(fs, q)) return q;
		}
	}
	return null;
}

/** What a hose run from a bib to a patch is, on the ground. */
export interface HoseReach {
	/** The bib it hangs off. */
	bib: Tap;
	/** Its index in `yardTaps(yard)`. */
	bibIndex: number;
	/** Where the hose leaves from — the bib, or the walkable ground beside it. */
	from: Vec2;
	/** Where the hose end lands on the patch. */
	landing: Vec2;
	/** The walk itself, `from` first and `landing` last. */
	path: Vec2[];
	/** True meters walked, including the step off the wall. */
	pathM: number;
}

/**
 * The shortest WALKABLE run from a point to a point, meters and polyline —
 * everything but buildings and walls, concrete included, at the free space's
 * own clearance. Null where a wall stands between them with no way round.
 */
export function hoseReach(
	yard: Yard,
	from: Vec2,
	to: Vec2,
	cellM: number = HOSE_CELL_M
): FreePath | null {
	const fs = walkableSpace(yard, cellM);
	const a = walkableNear(fs, from);
	const b = walkableNear(fs, to);
	if (!a || !b) return null;
	const found = freePath(fs, a, b);
	if (!found) return null;
	// The steps off the wall at either end are real meters of hose, so they are
	// charged rather than quietly rounded away.
	const strayM =
		Math.hypot(a[0] - from[0], a[1] - from[1]) + Math.hypot(b[0] - to[0], b[1] - to[1]);
	return {
		points: [from, ...found.points, to],
		lengthM: found.lengthM + strayM,
		costM: found.costM + strayM
	};
}

/** Center of a cell on the island raster, plan meters. */
function centerOf(map: IslandMap, index: number): Vec2 {
	const { grid } = map;
	const col = index % grid.cols;
	const row = (index / grid.cols) | 0;
	return [grid.origin[0] + (col + 0.5) * grid.cellM, grid.origin[1] + (row + 0.5) * grid.cellM];
}

/**
 * The shortest hose run onto one island, over every bib on the yard.
 *
 * The landing point is a cell of the island itself, because that is the ground
 * the kit is staked into. Cells are tried in ascending STRAIGHT-LINE order
 * from the bib and the walk stops as soon as the next candidate's straight
 * line is already longer than the best walk found — a walk is never shorter
 * than the line it spans, so what comes back is the true shortest and not a
 * sampled guess. Ties fall to the lower cell index and then the lower bib
 * index, so one yard has one answer.
 *
 * Null where no bib reaches the island at all — which is the ordinary answer
 * for a patch across the far side of the property.
 */
export function reachIsland(
	map: IslandMap,
	yard: Yard,
	island: Island,
	limitM: number = hoseLengthM(yard),
	cellM: number = HOSE_CELL_M
): HoseReach | null {
	const taps = yardTaps(yard);
	const fs = walkableSpace(yard, cellM);
	const cells: number[] = [];
	for (let i = 0; i < map.at.length; i++) if (map.at[i] === island.index) cells.push(i);

	let best: HoseReach | null = null;
	for (let t = 0; t < taps.length; t++) {
		const bib = taps[t];
		const from = walkableNear(fs, bib.at);
		if (!from) continue;
		const strayM = Math.hypot(from[0] - bib.at[0], from[1] - bib.at[1]);
		const order = cells
			.map((i) => {
				const at = centerOf(map, i);
				return { i, at, straightM: Math.hypot(at[0] - from[0], at[1] - from[1]) };
			})
			.sort((a, b) => a.straightM - b.straightM || a.i - b.i);

		for (const candidate of order) {
			const ceiling = best ? best.pathM : limitM;
			if (candidate.straightM + strayM > ceiling + 1e-9) break;
			const stand = walkableNear(fs, candidate.at);
			if (!stand) continue;
			const walk = freePath(fs, from, stand);
			if (!walk) continue;
			const pathM =
				walk.lengthM + strayM + Math.hypot(stand[0] - candidate.at[0], stand[1] - candidate.at[1]);
			if (pathM > limitM + 1e-9) continue;
			if (best && pathM >= best.pathM - 1e-9) continue;
			best = {
				bib,
				bibIndex: t,
				from: bib.at,
				landing: candidate.at,
				path: [bib.at, ...walk.points, candidate.at],
				pathM
			};
		}
	}
	return best;
}

// ---------------------------------------------------------------------------
// What the patch wants
// ---------------------------------------------------------------------------

/**
 * How much planting an island carries before it is too big for a kit, square
 * meters: **8**.
 *
 * Roughly a strip a meter wide and eight long, or the bed between a path and a
 * fence — the size of patch a boxed drip kit is sold for and a person waters
 * with a watering can when the kit is not there. Above it the ground is worth
 * opening properly and the trade-offs below stop being one-sided.
 */
export const HOSE_SMALL_AREA_M2 = 8;

/**
 * How much water an island may want a week before it is too thirsty for a kit,
 * liters: **60**.
 *
 * Area alone is not the question — eight square meters of lawn drinks twice
 * what eight of shrub bed does. Sixty liters a week is about what one outlet
 * of a hose-end timer comfortably delivers in the short runs a battery valve
 * is set for, and it is the ceiling the kit's own 13 mm header is sized
 * around. Past it the patch wants a valve, not a timer on a hook.
 */
export const HOSE_SMALL_LITERS_PER_WEEK = 60;

/** What one island's planting comes to: its ground and what that ground drinks. */
export interface PatchDemand {
	/** Planted square meters on this island. */
	areaM2: number;
	/** What those meters want a week, liters — area times its kind's target depth. */
	litersPerWeek: number;
	/** Plants named on the patch, 0 where nobody named any. */
	plants: number;
}

/**
 * What an island's zones ask for.
 *
 * Depth targets are the same `TARGET_MM_PER_WEEK` the water report grades
 * against (catalog.ts), and a millimeter over a square meter is a liter, so
 * the liters here and the liters in the report are the same arithmetic asked
 * before and after the plan exists.
 */
export function patchDemand(map: IslandMap, yard: Yard, island: Island): PatchDemand {
	const plotById = new Map(yard.plots.map((plot) => [plot.id, plot]));
	const seen = new Set<string>();
	const plots: Plot[] = [];
	for (const portion of portionsOn(map, island.id)) {
		for (const plotId of portion.zone.plotIds) {
			if (seen.has(plotId)) continue;
			seen.add(plotId);
			const plot = plotById.get(plotId);
			if (plot) plots.push(plot);
		}
	}
	let areaM2 = 0;
	let litersPerWeek = 0;
	let plants = 0;
	for (const plot of plots) {
		const area = ringArea(plot.ring);
		areaM2 += area;
		litersPerWeek += area * TARGET_MM_PER_WEEK[plot.kind];
		plants += plantsOf(plot).length;
	}
	return { areaM2, litersPerWeek, plants };
}

/** Is this patch small enough that a kit is even on the table? */
export function isSmallPatch(demand: PatchDemand): boolean {
	return (
		demand.areaM2 <= HOSE_SMALL_AREA_M2 + 1e-9 &&
		demand.litersPerWeek <= HOSE_SMALL_LITERS_PER_WEEK + 1e-9
	);
}

// ---------------------------------------------------------------------------
// Kit against trench
// ---------------------------------------------------------------------------

/**
 * What standing a hose kit up costs before a meter of anything is laid, in
 * meters-equivalent of plain tubing-laying (laying.ts): **2**.
 *
 * Carry the box out, screw the timer onto the bib, unroll the header down the
 * patch, push the stakes in, punch the drippers where the plants are. No
 * spade, no valve box, no wire, no water shut off. Half a trench setup
 * (`PASS_SETUP_COST` = 4) is the honest ratio: a setup is a machine walked
 * over, backed square and sighted down a string line, and this is a person
 * with a mallet.
 */
export const HOSE_KIT_SETUP = 2;

/** Both sides of the "kit or trench?" sum, in meters-equivalent, with their parts. */
export interface KitVsTrench {
	/** Hose bought, on grade, plus the kit setup. */
	kitCostM: number;
	/** The coil the run buys, meters. */
	boughtHoseM: number;
	/** The tee-in assembly, the trench meters, and the setups they are cut in. */
	trenchCostM: number;
	/** Diggable meters from this island's own tap to the patch. Infinity where there is no route. */
	trenchM: number;
	/** True where the kit is the cheaper of the two. */
	kitWins: boolean;
}

/**
 * Price a hose kit against opening the ground, on the installer's own model.
 *
 * The kit is a coil of hose lying on the grass and a box of tubing staked into
 * the bed: every meter of it is `SURFACE_COST_PER_M` (T-022-01), and the lump
 * is {@link HOSE_KIT_SETUP}.
 *
 * The trench is what it always is: a take-off cut into the live line with a
 * valve box over it ({@link TEE_IN_ASSEMBLY}, 25), the meters of ditch from
 * the tap to the patch at `DIG_COST_PER_M`, and the setup the machine is
 * walked over for (`PASS_SETUP_COST`, T-024-01) — doubled on the meters where
 * the cut is too short to machine at all and somebody digs it by hand
 * (`SHORT_PASS_FACTOR`).
 *
 * The trench meters are the DIGGABLE shortest path, not the walkable one: a
 * trench is what this is pricing. Where there is no diggable route the trench
 * side is `Infinity`, which is the arithmetic form of "pipe is impossible".
 */
export function kitVsTrench(
	yard: Yard,
	pathM: number,
	tapAt: Vec2 | null,
	landing: Vec2,
	cellM: number = HOSE_CELL_M
): KitVsTrench {
	const bought = boughtHoseM(pathM, yard);
	const kitCostM = bought * SURFACE_COST_PER_M + HOSE_KIT_SETUP;

	let trenchM = Infinity;
	if (tapAt) {
		const fs = freeSpaceFor(yard, { cellM });
		trenchM =
			freeAt(fs, tapAt) && freeAt(fs, landing)
				? (freePath(fs, tapAt, landing)?.lengthM ?? Infinity)
				: Infinity;
	}
	const machineFactor = trenchM < MIN_MACHINE_PASS_M ? SHORT_PASS_FACTOR : 1;
	const trenchCostM = Number.isFinite(trenchM)
		? TEE_IN_ASSEMBLY + trenchM * DIG_COST_PER_M * machineFactor + PASS_SETUP_COST
		: Infinity;

	return { kitCostM, boughtHoseM: bought, trenchCostM, trenchM, kitWins: kitCostM < trenchCostM };
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

/** Why an island is on the hose (or overland-drip) tier. */
export type HoseWhy =
	/** No tap stands on it and no trench ever will — but a bib is within reach. */
	| 'no-tap'
	/** It has its own bib and is too small to be worth opening the ground for. */
	| 'too-small'
	/**
	 * No tap, past hose reach — but inside {@link OVERLAND_DRIP_MAX_M} of a bib
	 * by walkable ground, so a PERMANENT 13 mm line runs overland instead of a
	 * hose: same battery timer on the bib, same kit staked into the patch, and
	 * nothing to hook up because the line never comes back inside.
	 */
	| 'no-tap-overland';

/** One island watered off a hose: where the hose runs, why, and what that costs. */
export interface HoseRun extends HoseReach {
	islandId: string;
	why: HoseWhy;
	/** The coil bought for it, meters — a sold length, never the walk itself. */
	boughtHoseM: number;
	demand: PatchDemand;
	/** Both sides of the sum the note quotes. */
	sums: KitVsTrench;
	/** The whole thing in plain words, arithmetic included. */
	note: string;
}

/** One decimal is as honest as a tape measure gets, for prose. */
const say = (n: number): string => (Math.round(n * 10) / 10).toString();

/** A whole number of meters-equivalent — the unit nobody quotes in decimals. */
const round = (n: number): string => Math.round(n).toString();

/**
 * Which way this bib faces from the middle of the yard: "east bib", "north
 * bib". y is DOWN, so smaller y is north.
 */
export function bibWord(yard: Yard, tap: Tap): string {
	const dx = tap.at[0] - yard.size[0] / 2;
	const dy = tap.at[1] - yard.size[1] / 2;
	const where =
		Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'west' : 'east') : dy < 0 ? 'north' : 'south';
	return `${where} ${tap.kind === 'main-tap' ? 'tap' : 'bib'}`;
}

/**
 * How the stations and the program views name this zone: `east bib — hose
 * zone, manual hookup`.
 *
 * "Manual hookup" is the part a person has to be told: nothing about this zone
 * is wired, and the hose is on a hook when it is not in the patch. The timer
 * runs on its own clock at the bib whether or not anybody is home; hooking the
 * hose up is the one thing that is not automatic.
 */
export function hoseStationLabel(yard: Yard, run: HoseRun): string {
	// An overland line never comes back inside: the timer runs it like any other
	// zone, so "manual hookup" would be telling a person to do a chore that
	// does not exist.
	if (run.why === 'no-tap-overland')
		return `${bibWord(yard, run.bib)} — drip line over the slab, on its own timer`;
	return `${bibWord(yard, run.bib)} — hose zone, manual hookup`;
}

/**
 * Should this island be watered off a hose, and on what grounds?
 *
 * Two ways in, asked in this order:
 *
 * 1. **No tap.** An island carrying planting and no tap of its own has no
 *    system at any price — that is T-025-01's refusal. If a bib is within hose
 *    reach of it, the hose tier is not a compromise but the only honest plan
 *    there is, and it applies whatever the patch's size.
 * 2. **Too small to trench.** An island that HAS a bib but carries under
 *    {@link HOSE_SMALL_AREA_M2} of planting wanting under
 *    {@link HOSE_SMALL_LITERS_PER_WEEK} is weighed: kit against trench, on the
 *    installer's own numbers ({@link kitVsTrench}). The kit has to actually
 *    win — it is not assumed to.
 *
 * Null on everything else, and an island failing (1) with no bib in reach
 * stays refused exactly as it was.
 */
export function hoseRunFor(map: IslandMap, yard: Yard, island: Island): HoseRun | null {
	const taps = yardTaps(yard);
	const own = island.tapIndexes.length > 0 ? taps[island.tapIndexes[0]] : null;
	const demand = patchDemand(map, yard, island);
	const small = isSmallPatch(demand);
	if (own && !small) return null;

	// Past the hose there is still the overland drip line (T-025 follow-up):
	// a tapless patch a hose cannot reach is asked again at
	// {@link OVERLAND_DRIP_MAX_M}, because 13 mm poly pinned across the slab is
	// a real installation, not a chore. An island with its own bib never needs
	// it — its line does not have to cross anything.
	let reach = reachIsland(map, yard, island);
	let overland = false;
	if (!reach && !own) {
		reach = reachIsland(map, yard, island, OVERLAND_DRIP_MAX_M);
		overland = reach !== null;
	}
	if (!reach) return null;

	const sums = kitVsTrench(yard, reach.pathM, own ? own.at : null, reach.landing);
	if (own && !sums.kitWins) return null;

	const why: HoseWhy = own ? 'too-small' : overland ? 'no-tap-overland' : 'no-tap';
	const run: HoseRun = {
		...reach,
		islandId: island.id,
		why,
		// A hose is bought as a coil; supply line is bought by the meter.
		boughtHoseM: overland ? Math.ceil(reach.pathM) : sums.boughtHoseM,
		demand,
		sums,
		note: ''
	};
	run.note = hoseNote(yard, run);
	return run;
}

/** Every island of a yard that lands on the hose tier, in island order. */
export function hoseRuns(map: IslandMap, yard: Yard): HoseRun[] {
	const out: HoseRun[] = [];
	for (const island of map.list) {
		if (portionsOn(map, island.id).length === 0) continue;
		const run = hoseRunFor(map, yard, island);
		if (run) out.push(run);
	}
	return out;
}

/**
 * The hose tier said out loud, with the arithmetic that decided it.
 *
 * A person reading a plan that puts a patch on a hose is owed two things: why
 * the pipe is not coming, and what the numbers were. Both notes carry the
 * meters and, where a sum was done, both sides of it.
 */
export function hoseNote(yard: Yard, run: HoseRun): string {
	const bib = bibWord(yard, run.bib);
	const hose = `${say(run.pathM)} m of hose from the ${bib}, inside the ${say(hoseLengthM(yard))} m a garden hose gives`;
	if (run.why === 'no-tap') {
		return (
			`No pipe reaches this patch — the slab is in the way. But it is ${hose}, ` +
			`so it is watered off the ${bib}: a battery timer on the bib and a drip kit staked into the patch.`
		);
	}
	if (run.why === 'no-tap-overland') {
		return (
			`No trench reaches this patch — the slab is in the way — and at ${say(run.pathM)} m it is past ` +
			`the ${say(hoseLengthM(yard))} m a garden hose gives. But drip line runs overland: ` +
			`${say(run.boughtHoseM)} m of 13 mm poly on grade from the ${bib}, pinned at the slab edges, ` +
			`a battery timer on the bib and the kit staked into the patch — inside the ` +
			`${OVERLAND_DRIP_MAX_M} m a regulated drip line carries.`
		);
	}
	const { sums, demand } = run;
	return (
		`A kit beats trenching here: ${say(sums.boughtHoseM)} m of hose on grade plus the kit comes to ` +
		`${round(sums.kitCostM)} m-equivalent, against ${round(sums.trenchCostM)} for the trench — ` +
		`${TEE_IN_ASSEMBLY} to cut the take-off in, ${say(sums.trenchM)} m of ditch, and ${PASS_SETUP_COST} to set the machine down. ` +
		`The patch is ${say(demand.areaM2)} m² wanting ${say(demand.litersPerWeek)} L a week, ` +
		`inside the ${HOSE_SMALL_AREA_M2} m² / ${HOSE_SMALL_LITERS_PER_WEEK} L rule. It is ${hose}.`
	);
}

// ---------------------------------------------------------------------------
// The kit
// ---------------------------------------------------------------------------

/**
 * The sizes a boxed drip kit is sold in, by how many plants it feeds.
 *
 * A kit is a header of 13 mm poly, a coil of ¼″ feeder, a bag of drippers, a
 * bag of stakes and a pressure-reducing washer, and the number on the box is
 * the dripper count. These are the ordinary shelf sizes; a patch rounds UP to
 * one, because half a kit is not a thing you can buy.
 */
export const HOSE_KIT_PLANT_SIZES: readonly number[] = [10, 25, 50, 100];

/**
 * How many drippers a square meter of unplanted patch is kitted for: **2**.
 *
 * Where nobody has said where the plants are, the kit is sized off the ground
 * instead — two outlets per square meter is the spacing a 13 mm header at
 * roughly 0.5 m intervals lands on, which is what the boxed kits assume of a
 * bed with no plan drawn on it.
 */
export const HOSE_KIT_DRIPPERS_PER_M2 = 2;

/** A boxed drip kit, sized to the patch it is going into. */
export interface HoseKit {
	/** Outlets the box holds — a size off {@link HOSE_KIT_PLANT_SIZES}. */
	size: number;
	/** Whether the patch's plants or its square meters set that size. */
	sizedBy: 'plants' | 'area';
	/** What it is sized against: the plant count, or the drippers the area implies. */
	outlets: number;
	/** How the parts list specifies it. */
	spec: string;
}

/** The item the parts list buys a kit under. */
export const HOSE_KIT_ITEM = 'drip kit';

/** The item the parts list buys the hose under. */
export const HOSE_ITEM = 'garden hose';

/**
 * Size the kit for a patch: by its plants where somebody named them, by its
 * square meters where nobody did, rounded up to a box you can buy.
 */
export function hoseKitFor(demand: PatchDemand): HoseKit {
	const sizedBy: HoseKit['sizedBy'] = demand.plants > 0 ? 'plants' : 'area';
	const outlets =
		sizedBy === 'plants'
			? demand.plants
			: Math.max(1, Math.ceil(demand.areaM2 * HOSE_KIT_DRIPPERS_PER_M2));
	const size =
		HOSE_KIT_PLANT_SIZES.find((s) => s >= outlets) ??
		HOSE_KIT_PLANT_SIZES[HOSE_KIT_PLANT_SIZES.length - 1];
	const because =
		sizedBy === 'plants'
			? `${demand.plants} ${demand.plants === 1 ? 'plant' : 'plants'} on the patch`
			: `${say(demand.areaM2)} m² of patch at ${HOSE_KIT_DRIPPERS_PER_M2} outlets a square meter`;
	return {
		size,
		sizedBy,
		outlets,
		spec: `${size}-outlet kit — 13 mm header, ¼″ feeders, drippers, stakes and a pressure-reducing washer (${because})`
	};
}

// ---------------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------------

/** Weekday names, Sunday first — index is the 0–6 day the soil clock counts in. */
const DAY_WORDS: readonly string[] = [
	'Sundays',
	'Mondays',
	'Tuesdays',
	'Wednesdays',
	'Thursdays',
	'Fridays',
	'Saturdays'
];

/** `Sundays and Wednesdays`, `Sundays, Tuesdays and Thursdays`. */
function listWords(words: readonly string[]): string {
	if (words.length === 0) return 'never';
	if (words.length === 1) return words[0];
	return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** When one hose zone runs, and for how long. */
export interface HoseSchedule {
	zoneId: string;
	/** Days of the week it runs, 0 = Sunday, ascending. */
	days: number[];
	/** Minutes the timer holds the outlet open each time. */
	minutes: number;
	/** What to set on the dial: `water Sundays and Wednesdays, 45 minutes on the kit`. */
	words: string;
}

/**
 * What to set the timer to, off the SAME soil clock every other zone is
 * scheduled from.
 *
 * `defaultProgram` (soilclock.ts) is what spreads a zone's runs across the
 * week, and nothing here second-guesses it: a hose zone waters on the days the
 * soil clock says its regimen wants, for the minutes its regimen names. The
 * only thing that differs is where you set it — a dial on the bib rather than
 * a controller on the wall.
 */
export function hoseSchedule(zones: readonly Hydrozone[]): HoseSchedule[] {
	const runs = defaultProgram([...zones]);
	const byZone = new Map<string, number[]>();
	for (const run of runs) {
		const held = byZone.get(run.zoneId);
		if (held) held.push(run.day);
		else byZone.set(run.zoneId, [run.day]);
	}
	return zones.map((zone) => {
		const days = (byZone.get(zone.id) ?? []).slice().sort((a, b) => a - b);
		return {
			zoneId: zone.id,
			days,
			minutes: zone.regimen.minutes,
			words: `water ${listWords(days.map((d) => DAY_WORDS[d]))}, ${zone.regimen.minutes} minutes on the kit`
		};
	});
}

// ---------------------------------------------------------------------------
// The parts
// ---------------------------------------------------------------------------

/**
 * What a hose zone costs at the counter: the coil, the timer on the bib, and
 * the boxed kit.
 *
 * Three lines and no more. There is no pipe to buy by the meter, no fittings
 * to count and no trench to open — that is the whole point of the tier, and a
 * parts list that quietly grew a trench line would be saying otherwise.
 */
export function hoseBom(run: HoseRun, kit: HoseKit): BomLine[] {
	return [
		run.why === 'no-tap-overland'
			? {
					category: 'device' as const,
					item: OVERLAND_TUBE_ITEM,
					spec: `${say(run.boughtHoseM)} m on grade from the bib to the patch, pinned at the slab edges — not buried; the run measures ${say(run.pathM)} m overland`,
					quantity: 1,
					unit: 'each' as const
				}
			: {
					category: 'device' as const,
					item: HOSE_ITEM,
					spec: `${say(run.boughtHoseM)} m (${Math.round(run.boughtHoseM * 3.28084)} ft) coil, ¾″ GHT — the run measures ${say(run.pathM)} m overland`,
					quantity: 1,
					unit: 'each' as const
				},
		{
			category: 'device',
			item: HOSE_END_TIMER_ITEM,
			spec: hoseEndTimerSpecLine(),
			quantity: 1,
			unit: 'each'
		},
		{
			category: 'device',
			item: HOSE_KIT_ITEM,
			spec: kit.spec,
			quantity: 1,
			unit: 'each'
		}
	];
}

// ---------------------------------------------------------------------------
// The zone as a plan object
// ---------------------------------------------------------------------------

/**
 * The tap the planner is handed for a hose zone: the hose END, standing on the
 * patch.
 *
 * This is the whole trick, and it is not a fiction. Water arrives on that
 * patch at that point, at the bib's flow, through a timer whose body caps what
 * one outlet passes ({@link HOSE_END_TIMER}`.maxFlowLpm`). A tap is exactly
 * what that is — so the ordinary planner lays the patch off it, and the water
 * report, the audit, the stations and the program all see a normal system on
 * normal ground with no new code at all.
 *
 * Flow is the smaller of what the bib gives and what the timer passes; a hose
 * is short enough at these lengths that its own friction is inside the design
 * cushion the supply already holds back (supply.ts).
 */
export function hoseTap(run: HoseRun): Tap {
	return {
		at: run.landing,
		kind: 'hose-bib',
		flowLpm: Math.min(run.bib.flowLpm, HOSE_END_TIMER.maxFlowLpm),
		pressureKPa: Math.min(run.bib.pressureKPa, HOSE_END_TIMER.maxKPa)
	};
}

/** One patch watered off a hose, whole: the run, the parts, and what to set. */
export interface HoseZone {
	/** `island-1`, `island-2` (islands.ts). */
	islandId: string;
	run: HoseRun;
	/** The tap the patch was planned off — the hose end, on the patch. */
	tap: Tap;
	kit: HoseKit;
	schedule: HoseSchedule[];
	bom: BomLine[];
	/** How the station and program views name it. */
	label: string;
	/** What a person should know, in plain words. */
	notes: string[];
}

/** Everything about one hose zone, worked out from its run and its zones. */
export function hoseZoneFor(yard: Yard, run: HoseRun, zones: readonly Hydrozone[]): HoseZone {
	const kit = hoseKitFor(run.demand);
	const schedule = hoseSchedule(zones);
	return {
		islandId: run.islandId,
		run,
		tap: hoseTap(run),
		kit,
		schedule,
		bom: hoseBom(run, kit),
		label: hoseStationLabel(yard, run),
		notes: [run.note, ...schedule.map((s) => s.words)]
	};
}

/** Every hose zone on a finished plan, in island order. Empty on an ordinary yard. */
export function planHoseZones(systems: readonly { hose?: HoseZone }[]): HoseZone[] {
	return systems
		.map((system) => system.hose)
		.filter((hose): hose is HoseZone => hose !== undefined);
}

// ---------------------------------------------------------------------------
// The zone list, grouped by the bib it hangs off
// ---------------------------------------------------------------------------

/** Every zone hanging off one tap, piped and hosed, said in one phrase. */
export interface BibGroup {
	/** The tap this group is fed from; null on the patches with no water at all. */
	bib: Tap | null;
	/** How a person names it: "east bib", "west tap", or "no bib". */
	word: string;
	/** Every plan-level zone in the group, in plan order. */
	zones: Hydrozone[];
	/** The zones of it that are on a hose rather than on pipe. */
	hose: HoseZone[];
	/** True on the group of patches no tap reaches. */
	refused: boolean;
	/** The phrase itself: `east bib — 2 zones`, `west bib — hose zone`. */
	label: string;
}

/** `1 zone`, `2 zones` — the count with its noun. One hose zone is just “hose zone”. */
const zoneWords = (n: number, what = 'zone'): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * The plan's zones grouped by the tap that waters them: `east bib — 2 zones ·
 * west bib — hose zone`.
 *
 * On a partitioned lot "which zones are there?" is the wrong question and
 * "which zones come off which bib?" is the right one — they are separate
 * systems on separate ground, and a person standing at one bib can only act on
 * the zones it feeds. A hose zone is listed under the bib the hose SCREWS ONTO
 * rather than the hose end it was planned off, because that is the tap
 * somebody turns.
 *
 * The patches with no water are their own group at the end, counted as
 * refused, so a zone list never quietly loses one.
 *
 * A yard with one system comes back as a single group, so a caller need not
 * know which kind of yard it is holding.
 */
export function zonesByBib(plan: IrrigationPlan): BibGroup[] {
	const groups: BibGroup[] = [];
	const byKey = new Map<string, BibGroup>();
	const key = (tap: Tap | null): string => (tap ? `${tap.at[0]},${tap.at[1]}` : 'none');
	const group = (tap: Tap | null): BibGroup => {
		const k = key(tap);
		const held = byKey.get(k);
		if (held) return held;
		const made: BibGroup = {
			bib: tap,
			word: tap ? bibWord(plan.yard, tap) : 'no bib',
			zones: [],
			hose: [],
			refused: tap === null,
			label: ''
		};
		byKey.set(k, made);
		groups.push(made);
		return made;
	};

	/** Zones of each group that are on a hose rather than on pipe. */
	const hosed = new Map<BibGroup, number>();

	if (!plan.systems) {
		const [main] = yardTaps(plan.yard);
		group(main ?? null).zones.push(...plan.zones);
	} else {
		for (const system of plan.systems) {
			// The hose hangs off the bib at the wall, not off its own end.
			const tap = system.hose ? system.hose.run.bib : system.tap;
			const held = group(tap);
			held.zones.push(...system.zones);
			if (system.hose) {
				held.hose.push(system.hose);
				hosed.set(held, (hosed.get(held) ?? 0) + system.zones.length);
			}
		}
	}

	for (const held of groups) {
		const piped = held.zones.length - (hosed.get(held) ?? 0);
		const parts: string[] = [];
		if (held.refused) parts.push(`${zoneWords(held.zones.length)} refused`);
		else if (piped > 0) parts.push(zoneWords(piped));
		if (held.hose.length === 1) parts.push('hose zone');
		else if (held.hose.length > 1) parts.push(zoneWords(held.hose.length, 'hose zone'));
		held.label = `${held.word} — ${parts.join(', ')}`;
	}
	return groups;
}

/** {@link zonesByBib} as the one line a zone list is headed with. */
export function zonesByBibLine(plan: IrrigationPlan): string {
	return zonesByBib(plan)
		.map((group) => group.label)
		.join(' · ');
}
