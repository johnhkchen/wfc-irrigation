/**
 * The wandering line: one continuous coil from the valve, plant to plant, with
 * a button dripper punched in at each.
 *
 * This is how an ornamental bed is actually piped. Nobody lays a header and a
 * comb of strips down a border — a border is fifteen shrubs standing in mulch,
 * and the water between them is water nobody planted anything for. What goes
 * in is one length of 13 mm poly off the valve, walked from plant to plant in
 * whatever order keeps the coil short, curving as it goes, with a dripper
 * punched at every stop. No tees. No elbows. The tubing is the cheap thing and
 * the fittings and the cuts are the dear thing, so a layout that spends tubing
 * to buy no fittings at all is the layout that wins in the yard.
 *
 * So the router here is a TOUR, not a tree:
 *
 * 1. **Measure.** Every leg between two plants — and from the valve's portal to
 *    each of them — is the free-space Euclidean distance (freespace.ts), so the
 *    order is chosen on how far the coil really walks over ground that may be
 *    dug, not on how far it walks around a raster's staircase.
 * 2. **Order.** Nearest-neighbour from the portal, then 2-opt passes until
 *    nothing improves, capped at {@link TWO_OPT_MAX_PASSES} so the answer is
 *    the same every time it is asked for.
 * 3. **Bend.** 13 mm poly sweeps a corner on its own down to about a 0.14 m
 *    radius ({@link minBendRadiusM}); it cannot fold back on itself. A visit
 *    the coil cannot turn through is dropped OUT of the line and reached
 *    instead by a short {@link WANDERING_SPUR_CLASS} spur — the one exception
 *    to "no fittings", and it is counted and said out loud.
 * 4. **Split, only if it must.** One line is the shipped answer. Where that one
 *    line is longer than a ½″ lateral may run, or loses more pressure on its
 *    worst path than the zone's budget allows, the T-016-03 ladder cuts the
 *    tour into the FEWEST branches that pass. Each cut is a tee somebody has
 *    to kneel down and build, so each one is earned and noted.
 * 5. **Rasterize.** Every leg is traced back onto the routing grid by the
 *    T-019-01 mechanism (`traceLegWidening`, open-tree.ts), and those cells are
 *    what `validateNetwork` checks — tree, bands, diggability. The continuous
 *    polyline rides along on `DripNetwork.routes` and is what the parts list,
 *    the installer's score and the drawing all read.
 *
 * Deterministic: no rng, no clock, fixed pass counts, every tie broken by
 * index. Pure and framework-free. Meters, y down, like everything else here.
 */
import { DRIPPER_LPH, MAX_DRIPPERS_PER_PLANT } from './catalog';
import { PIPE_CLASSES } from './components';
import type { PipeClass } from './components';
import { minBendRadiusM, sweepFits, turnBetweenDeg } from './bends';
import { worstPathLossKPa } from './feed-point';
import type { NetworkFlows } from './feed-point';
import { freeAt, freeCost, freeLength, freePath, freeSightline, freeSpaceFor } from './freespace';
import type { FreeSpace } from './freespace';
import { dist, polylineLength } from './geometry';
import { TWIST_COST } from './grain';
import { traceLegWidening } from './open-tree';
import { tautNote } from './taut';
import { isPlantMode, plantsOf } from './plants';
import { E, N, S, W } from './types';
import type {
	DripCell,
	DripNetwork,
	DripRoute,
	GridSpec,
	Hydrozone,
	Plant,
	Vec2,
	Yard
} from './types';
import type { DripInput } from './wfc';

/** What a wandering line is made of — the same ½″ poly every drip run here is. */
export const WANDERING_LINE_CLASS: PipeClass = 'lateral-13mm';

/**
 * What reaches a plant the line itself cannot turn tightly enough to visit:
 * a short length of ¼″ micro tubing off a barb in the line.
 */
export const WANDERING_SPUR_CLASS: PipeClass = 'feeder-6mm';

/**
 * How many 2-opt passes the tour gets before it is called done: **12**.
 *
 * 2-opt converges on a bed of this size in two or three passes — the cap is
 * here so that "to convergence" is a promise the clock can keep and not a
 * hope, and so one input has exactly one tour however slow the machine is.
 */
export const TWO_OPT_MAX_PASSES = 12;

/**
 * The most branches the ladder will cut a tour into before it gives the zone
 * back: **2**.
 *
 * There is only one cut that makes a wandering line shorter, and it is the one
 * T-016-03 calls feeding the middle: bring the supply in at a plant partway
 * along the tour and let the coil run both ways from there. That halves the
 * walk to the far end and costs exactly one tee. Cutting the tour into
 * contiguous thirds does NOT help — three chunks fed off one trunk are the
 * same walk with two more fittings in it — so there is no third rung here, and
 * a tour that cannot hold even mid-fed is handed back to the routers that lay
 * beds by the square meter.
 */
export const MAX_WANDERING_BRANCHES = 2;

/** How this layout reads in the legend, in the plainest words for it. */
export const WANDERING_LEGEND_WORDS = 'drip line, drippers at plants';

/** Float slack for the meter comparisons here. */
const EPS_M = 1e-9;

// Direction indices, N E S W — same order and deltas as wfc.ts (y is down).
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;
const OPP = [2, 3, 0, 1] as const;

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

/**
 * How many button drippers one plant gets: **one**, or **two** where one
 * cannot carry what the plant asks for.
 *
 * The dripper is the catalog's pressure-compensating button
 * ({@link DRIPPER_LPH}), which is what "a 4 Lph emitter" means everywhere else
 * in this planner. A shrub wants exactly one of them and a tree wants the ring
 * of two the low-volume guidance describes; a perennial wants less than one
 * and still gets one, because half a dripper is not a thing you can buy. Two
 * is the ceiling ({@link MAX_DRIPPERS_PER_PLANT}) — a plant thirstier than two
 * buttons wants a bubbler in a basin, which is a different layout.
 */
export function drippersFor(flowLph: number): number {
	if (!(flowLph > 0)) return 1;
	return Math.min(MAX_DRIPPERS_PER_PLANT, Math.max(1, Math.ceil(flowLph / DRIPPER_LPH - 1e-9)));
}

/**
 * A {@link DripInput} that also knows where the plants stand and which yard
 * they stand in — the two things this router needs and the grid cannot say.
 *
 * Built by {@link wanderingInputFor}, never by hand: its `emitters` are the
 * plants' own cells at the flow their drippers put out, which is a different
 * set from the whole-bed lattice every other router is handed, and the two
 * have to be built together or `validateNetwork` will say so.
 */
export interface WanderingInput extends DripInput {
	/** The yard, for `isDiggable` and the plot boundaries a run may follow. */
	yard: Yard;
	/** The plants this line visits, in the order their plots name them. */
	plants: readonly Plant[];
}

/** One plant as this router sees it: where it stands, and what it is given. */
interface Visit {
	/** Position in {@link WanderingInput.plants}. */
	plant: number;
	at: Vec2;
	/** Where a trench may actually start, which is `at` unless `at` is too tight. */
	anchor: Vec2;
	/**
	 * The point the line's legs meet at here: the center of the plant's cell.
	 *
	 * The cell center and not the plant, because the cell center is where every
	 * other layer in this planner puts a dripper — the parts list hangs the
	 * device there, the drawing draws it there, the heatmap splats from there —
	 * and a run whose polyline ended half a cell away from its own device would
	 * read to every one of them as a run ending nowhere.
	 */
	tie: Vec2;
	col: number;
	row: number;
	/** Row-major cell index. */
	cell: number;
	/** Button drippers punched here. */
	drippers: number;
}

/**
 * Turn a zone into the input a wandering line is routed from, or null where a
 * wandering line is not what this zone wants.
 *
 * It refuses, on purpose, in three cases, and each refusal is the selector
 * quietly keeping the layout that IS right for that bed:
 *
 * - **Nothing is planted.** A bed that names no plants is uniform ground and
 *   wants the strips it always got.
 * - **Something in the zone is not a planted bed.** A tree well is one plant
 *   with a bubbler in a basin; a lawn is not drip at all. A line that wandered
 *   through a mixed zone would be answering two questions with one coil.
 * - **Two plants stand in one routing cell.** The raster is what carries the
 *   drippers, and one cell is one dripper — so a planting tighter than the
 *   cell is a planting this router cannot water plant by plant. That is a
 *   vegetable bed, and a vegetable bed wants tape.
 */
export function wanderingInputFor(
	input: DripInput,
	zone: Hydrozone,
	yard: Yard
): WanderingInput | null {
	const { cols, rows, cellM, origin } = input.grid;
	const zonePlots = yard.plots.filter((p) => zone.plotIds.includes(p.id));
	const watered = zonePlots.filter((p) => p.kind === 'bed' || p.kind === 'tree-well');
	if (watered.length === 0) return null;
	if (watered.some((p) => p.kind !== 'bed' || !isPlantMode(p))) return null;

	const plants: Plant[] = [];
	for (const plot of watered) plants.push(...plantsOf(plot));
	if (plants.length === 0) return null;

	const emitterAt = new Map<number, number>();
	for (const plant of plants) {
		const col = Math.floor((plant.at[0] - origin[0]) / cellM);
		const row = Math.floor((plant.at[1] - origin[1]) / cellM);
		if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
		const i = row * cols + col;
		if (!input.passable[i]) return null;
		if (emitterAt.has(i)) return null; // two plants, one cell — see above
		emitterAt.set(i, drippersFor(plant.flowLph) * DRIPPER_LPH);
	}

	const emitters = [...emitterAt.keys()]
		.sort((a, b) => a - b)
		.map((i) => ({ col: i % cols, row: (i / cols) | 0, lph: emitterAt.get(i)! }));

	const out: WanderingInput = { ...input, emitters, plants, yard };
	// The pressure rail is priced at the SMALLEST draw on the line, exactly as
	// `buildDripInput` prices it: every meter of pipe carries at least what the
	// dripper on the end of it takes. The drippers are not the bed lattice the
	// input arrived with, so the rail is re-priced or it would be about a pipe
	// that does not exist.
	if (input.lossRail) {
		const least = Math.min(...emitters.map((e) => e.lph));
		out.lossRail = { ...input.lossRail, cls: WANDERING_LINE_CLASS, flowLph: least };
	}
	return out;
}

/** True where this network is a wandering line rather than anything else. */
export function isWanderingLine(net: DripNetwork): boolean {
	return net.wanderingLine !== undefined;
}

/**
 * The input a shipped network was really routed from — which is not the same
 * input for every router any more.
 *
 * A wandering line is laid off a different demand from the one `buildDripInput`
 * describes: drippers at the plants rather than a lattice of outlets over the
 * whole bed. So anything asking "does this network answer its input?" —
 * `validateNetwork` above all — has to be handed the input the router actually
 * used, and this is the one place that decision is made. Everything that is not
 * a wandering line gets the input it always got.
 */
export function inputBehind(
	net: DripNetwork,
	base: DripInput,
	zone: Hydrozone,
	yard: Yard
): DripInput {
	if (!isWanderingLine(net)) return base;
	return wanderingInputFor(base, zone, yard) ?? base;
}

// ---------------------------------------------------------------------------
// The tour
// ---------------------------------------------------------------------------

/**
 * The order the coil visits the plants in: nearest-neighbour from the portal,
 * then 2-opt to convergence.
 *
 * `costs` is a square matrix over `1 + plants` points with the portal at index
 * 0, holding free-space Euclidean meters. The answer is the plant indices
 * (0-based over the plants alone) in visit order.
 *
 * Nearest-neighbour is what a person does — stand at the valve, walk to the
 * nearest plant, then the nearest one you have not done — and 2-opt is what
 * takes the crossings out of it: any two legs that cross can be swapped for
 * two that do not, and the coil gets shorter every time. Passes run until one
 * changes nothing, capped at {@link TWO_OPT_MAX_PASSES}. Every improvement is
 * taken in index order and only when it is strictly better by more than float
 * slack, so one matrix has exactly one tour.
 *
 * `points` — the portal and the plants, same indexing as the matrix — turns
 * the objective into the INSTALLER's: meters plus {@link TWIST_COST} for every
 * degree the coil turns at a stop. Two staggered rows are the reason it
 * exists: visiting them alternately (a zigzag of near-right angles at every
 * plant) can tie or barely beat the serpentine on meters, and a tie on meters
 * is no tie at all to the person pinning the line — the serpentine is one
 * straight pull per row. Priced with the turns in it, serpentine wins because
 * it is genuinely cheaper to lay, which is the T-021-02 rule: turning is a
 * real installer cost, bearing is not. Without `points` the objective is plain
 * meters, exactly as it always was.
 */
export function wanderingTour(costs: readonly Float64Array[], points?: readonly Vec2[]): number[] {
	const n = costs.length - 1;
	if (n <= 0) return [];
	const at = (a: number, b: number): number => costs[a][b];

	// -- Nearest neighbour, portal first.
	const used = new Uint8Array(n);
	const tour: number[] = [];
	let here = 0;
	for (let step = 0; step < n; step++) {
		let best = -1;
		let bestD = Infinity;
		for (let k = 0; k < n; k++) {
			if (used[k]) continue;
			const d = at(here, k + 1);
			if (d < bestD - EPS_M) {
				bestD = d;
				best = k;
			}
		}
		if (best < 0) break;
		used[best] = 1;
		tour.push(best);
		here = best + 1;
	}
	if (tour.length < n) return tour; // something unreachable; the caller refuses

	// -- 2-opt. The line is OPEN: it starts at the portal and stops at the last
	//    plant, so reversing a tail is a real move and there is no closing leg
	//    to pay for. With `points` in hand the accept test is the whole tour's
	//    installer cost — meters plus the turn charge — because a reversal
	//    changes the turns at its two splice points, and an edge-only delta
	//    cannot see them.
	const node = (i: number): number => (i < 0 ? 0 : tour[i] + 1);
	const turnCost = (): number => {
		if (!points) return 0;
		let degrees = 0;
		for (let i = 0; i < n - 1; i++) {
			const a = points[node(i - 1)];
			const b = points[node(i)];
			const c = points[node(i + 1)];
			const ux = b[0] - a[0];
			const uy = b[1] - a[1];
			const vx = c[0] - b[0];
			const vy = c[1] - b[1];
			const lu = Math.hypot(ux, uy);
			const lv = Math.hypot(vx, vy);
			if (lu < EPS_M || lv < EPS_M) continue;
			const cos = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)));
			degrees += (Math.acos(cos) * 180) / Math.PI;
		}
		return TWIST_COST * degrees;
	};
	const tourCost = (): number => {
		let m = 0;
		for (let i = 0; i < n; i++) m += at(node(i - 1), node(i));
		return m + turnCost();
	};
	const reverse = (i: number, j: number): void => {
		for (let a = i, b = j; a < b; a++, b--) {
			const t = tour[a];
			tour[a] = tour[b];
			tour[b] = t;
		}
	};
	let standing = tourCost();
	for (let pass = 0; pass < TWO_OPT_MAX_PASSES; pass++) {
		let improved = false;
		for (let i = 0; i < n - 1; i++) {
			for (let j = i + 1; j < n; j++) {
				reverse(i, j);
				const trial = tourCost();
				if (trial < standing - EPS_M) {
					standing = trial;
					improved = true;
				} else {
					reverse(i, j);
				}
			}
		}
		if (!improved) break;
	}
	return tour;
}

// ---------------------------------------------------------------------------
// Anchors and legs
// ---------------------------------------------------------------------------

/** How far from a plant an anchor may be nudged to find ground a trench fits in. */
const ANCHOR_REACH_CELLS = 1;

/**
 * A point a run may actually start or finish at: the plant itself where a
 * trench fits there, else the nearest clear ground within a cell of it.
 *
 * The same call open-tree.ts makes for a tree well, and for the same reason —
 * a plant may stand closer to a wall than half a trench, and refusing the
 * whole bed over the last twenty centimeters into the shrub would be the wrong
 * answer. The cell the validator checks is unchanged either way.
 */
function anchorFor(fs: FreeSpace, p: Vec2, cellM: number): Vec2 | null {
	if (freeAt(fs, p)) return p;
	const step = cellM / 4;
	for (let ring = 1; ring <= ANCHOR_REACH_CELLS * 4; ring++) {
		for (let k = 0; k < 8; k++) {
			const a = (k * Math.PI) / 4;
			const q: Vec2 = [p[0] + Math.cos(a) * ring * step, p[1] + Math.sin(a) * ring * step];
			if (freeAt(fs, q)) return q;
		}
	}
	return null;
}

/** The row-major index of the cell a point falls in, or -1 off the grid. */
function cellIndexOf(grid: GridSpec, p: Vec2, cols: number, rows: number): number {
	const col = Math.floor((p[0] - grid.origin[0]) / grid.cellM);
	const row = Math.floor((p[1] - grid.origin[1]) / grid.cellM);
	if (col < 0 || col >= cols || row < 0 || row >= rows) return -1;
	return row * cols + col;
}

const centerOf = (grid: GridSpec, col: number, row: number): Vec2 => [
	grid.origin[0] + (col + 0.5) * grid.cellM,
	grid.origin[1] + (row + 0.5) * grid.cellM
];

/**
 * Take the jogs out of one leg.
 *
 * A free-space path bends at the corners of whatever is in the way, and where
 * two obstacles stand close together it can put two near-right-angle corners a
 * few centimeters apart. That is a staircase, and poly cannot lay a staircase
 * without fittings (bends.ts) — so a corner whose short leg is under a cell is
 * dropped wherever the pipe can see straight past it. Only where the pipe can:
 * `freeSightline` is the same oracle the path was planned against, so nothing
 * here ever cuts a corner through ground a trench may not open.
 *
 * The two ends never move — they are what the leg before and after join to.
 */
function unjog(fs: FreeSpace, points: readonly Vec2[], cellM: number): Vec2[] {
	if (points.length < 3) return points.map((p) => [p[0], p[1]] as Vec2);
	let line = points.map((p) => [p[0], p[1]] as Vec2);
	for (let pass = 0; pass < 2; pass++) {
		const out: Vec2[] = [line[0]];
		for (let i = 1; i + 1 < line.length; i++) {
			const a = out[out.length - 1];
			const b = line[i];
			const c = line[i + 1];
			const short = Math.min(dist(a, b), dist(b, c)) <= cellM + EPS_M;
			if (short && freeSightline(fs, a, c)) continue;
			out.push(b);
		}
		out.push(line[line.length - 1]);
		if (out.length === line.length) return out;
		line = out;
	}
	return line;
}

/** One continuous run of the line, portal end first. */
interface Leg {
	points: Vec2[];
}

/**
 * Join a sequence of points into one polyline by the free-space path between
 * each consecutive pair, and say where along it each of them landed.
 *
 * Null where any pair has no run of open ground joining them at all.
 */
function stitch(
	fs: FreeSpace,
	points: readonly Vec2[]
): { line: Vec2[]; vertexAt: number[] } | null {
	const line: Vec2[] = [points[0]];
	const vertexAt: number[] = [0];
	for (let i = 1; i < points.length; i++) {
		const path = freePath(fs, points[i - 1], points[i]);
		if (!path) return null;
		for (let k = 1; k < path.points.length; k++) line.push(path.points[k]);
		vertexAt.push(line.length - 1);
	}
	return { line, vertexAt };
}

// ---------------------------------------------------------------------------
// Tight visits
// ---------------------------------------------------------------------------

/**
 * How many rounds of "drop the tight visits and look again" the line takes.
 *
 * Dropping a visit straightens the line, which can only ever make the corners
 * around it gentler — so a second round is a courtesy and a third has never
 * had anything to say. Fixed, so the answer repeats.
 */
const TIGHT_ROUNDS = 2;

/**
 * Which visits along one branch the coil cannot actually turn through.
 *
 * A corner in 13 mm poly is swept, not plumbed: the pipe leaves the straight
 * `r * tan(turn / 2)` before the corner and rejoins it the same distance after
 * ({@link sweepFits}), and each leg has its own other end to serve, so the
 * sweep may claim at most half of the shorter one. At the 0.14 m minimum
 * radius that lets the line turn through better than 150° on a meter-long leg
 * — which is to say it lets the line do almost anything except fold back on
 * itself. The visits it cannot make are the hairpins, and they come off the
 * line and go on a spur.
 */
function tightVisits(line: readonly Vec2[], vertexAt: readonly number[]): number[] {
	const tight: number[] = [];
	// vertexAt[0] is the portal and the last is the end of the run; neither is
	// a corner the line has to turn through.
	for (let m = 1; m + 1 < vertexAt.length; m++) {
		const i = vertexAt[m];
		if (i <= 0 || i + 1 >= line.length) continue;
		const inbound: Vec2 = [line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]];
		const outbound: Vec2 = [line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]];
		const legIn = Math.hypot(inbound[0], inbound[1]);
		const legOut = Math.hypot(outbound[0], outbound[1]);
		if (legIn < EPS_M || legOut < EPS_M) continue;
		const turn = turnBetweenDeg(inbound, outbound);
		if (!sweepFits(WANDERING_LINE_CLASS, turn, legIn, legOut)) tight.push(m - 1);
	}
	return tight;
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

/** One run of the coil: where it starts, and the visits it walks through. */
interface Branch {
	/** The visit the run leaves from, or null for the portal itself. */
	from: number | null;
	/** The visits it stops at, in order. */
	seq: number[];
	/** Pipe already walked before this run starts, meters — 0 off the portal. */
	preM: number;
}

/**
 * Cut one tour into `k` runs.
 *
 * `k` is 1 or 2 and nothing else ({@link MAX_WANDERING_BRANCHES} says why).
 * One is the whole tour walked from the portal. Two is the tour fed in the
 * MIDDLE: the supply comes in at one plant partway along and the coil runs
 * both ways from it, which is the one cut that makes the far end nearer. The
 * plant it comes in at is chosen to make the LONGER of the two halves as short
 * as it can be — there is no point balancing a walk nobody takes — and ties go
 * to the earlier plant, so one tour has one cut.
 *
 * `tourLegM` and `fromPortal` are the walk as the ROUTER prices it, grain and
 * all, because that is what "the longer half" should mean to it; `portalM` is
 * the same supply leg in true meters, which is what the branch carries as
 * `preM` for every hydraulic rail downstream.
 */
function branchesOf(
	tour: readonly number[],
	tourLegM: readonly number[],
	fromPortal: readonly number[],
	portalM: readonly number[],
	k: number
): Branch[] {
	const n = tour.length;
	if (k <= 1 || n < 3) return [{ from: null, seq: [...tour], preM: 0 }];

	// Walking backward from t[j] to t[0], and forward from t[j] to t[n-1].
	const back: number[] = new Array(n).fill(0);
	for (let j = 1; j < n; j++) back[j] = back[j - 1] + tourLegM[j];
	const forward: number[] = new Array(n).fill(0);
	for (let j = n - 2; j >= 0; j--) forward[j] = forward[j + 1] + tourLegM[j + 1];

	let cut = 1;
	let best = Infinity;
	for (let j = 1; j < n - 1; j++) {
		const supply = fromPortal[tour[j]];
		const worst = supply + Math.max(back[j], forward[j]);
		if (worst < best - EPS_M) {
			best = worst;
			cut = j;
		}
	}
	const supplyM = portalM[tour[cut]];
	return [
		{ from: null, seq: [tour[cut], ...tour.slice(0, cut).reverse()], preM: 0 },
		{ from: tour[cut], seq: tour.slice(cut + 1), preM: supplyM }
	];
}

// ---------------------------------------------------------------------------
// The router
// ---------------------------------------------------------------------------

/** What one candidate layout came out as, before it is judged. */
interface Candidate {
	net: DripNetwork;
	/** Longest walk from the portal to the end of any branch, meters. */
	longestRunM: number;
	spurs: number;
	earnedTees: number;
}

/**
 * Lay one planted bed as a wandering line: a deterministic tour of its plants
 * from the zone's portal, with a button dripper at each.
 *
 * Null wherever the line cannot be honoured — a plant no trench reaches, a leg
 * no chain of passable cells can follow, a tour that stays too long or loses
 * too much pressure even split into {@link MAX_WANDERING_BRANCHES}. The caller
 * falls back to the other routers, which is what it did before this existed.
 */
export function routeWanderingLine(input: WanderingInput): DripNetwork | null {
	const { grid, passable, yard } = input;
	const { cols, rows, cellM } = grid;
	if (input.plants.length === 0 || input.emitters.length === 0) return null;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;
	if (!inGrid(input.source.col, input.source.row)) return null;
	const srcI = input.source.row * cols + input.source.col;
	if (!passable[srcI]) return null;

	const fs = freeSpaceFor(yard, {
		cellM,
		...(input.surfaceCross === true ? { surfaceCross: true } : {}),
		...(input.grainWeight === undefined ? {} : { grainWeight: input.grainWeight })
	});
	const sourceAt = centerOf(grid, input.source.col, input.source.row);
	const sourceAnchor = anchorFor(fs, sourceAt, cellM);
	if (!sourceAnchor) return null;

	// -- The visits, in the order the plants were named, one per cell.
	const visits: Visit[] = [];
	const seen = new Set<number>();
	for (let p = 0; p < input.plants.length; p++) {
		const plant = input.plants[p];
		const col = Math.floor((plant.at[0] - grid.origin[0]) / cellM);
		const row = Math.floor((plant.at[1] - grid.origin[1]) / cellM);
		if (!inGrid(col, row)) return null;
		const cell = row * cols + col;
		if (!passable[cell] || seen.has(cell)) return null;
		seen.add(cell);
		const anchor = anchorFor(fs, plant.at, cellM);
		if (!anchor) return null;
		visits.push({
			plant: p,
			at: plant.at,
			anchor,
			tie: centerOf(grid, col, row),
			col,
			row,
			cell,
			drippers: drippersFor(plant.flowLph)
		});
	}
	// Cell order, so one bed is one line however its plots happened to list it.
	visits.sort((a, b) => a.cell - b.cell);

	// -- Every leg measured on the free-space metric, twice over.
	//
	// `costs` is what the tour is CHOSEN by: free-space meters with the grain
	// charged on them (T-021-02), so a hop that cuts across the ground's own
	// direction has to beat a slightly longer one that goes with it. `lengthM`
	// is the same hop's true meters, which is what the pipe accounting below
	// spends — a coil is bought by the meter whatever the router preferred.
	const n = visits.length;
	const costs: Float64Array[] = [];
	const lengthM: Float64Array[] = [];
	for (let i = 0; i <= n; i++) {
		costs.push(new Float64Array(n + 1));
		lengthM.push(new Float64Array(n + 1));
	}
	const pointOf = (i: number): Vec2 => (i === 0 ? sourceAnchor : visits[i - 1].anchor);
	for (let i = 0; i <= n; i++) {
		for (let j = i + 1; j <= n; j++) {
			const d = freeLength(fs, pointOf(i), pointOf(j));
			if (!Number.isFinite(d)) return null; // nothing joins these two at all
			const c = freeCost(fs, pointOf(i), pointOf(j));
			costs[i][j] = c;
			costs[j][i] = c;
			lengthM[i][j] = d;
			lengthM[j][i] = d;
		}
	}

	// The anchors ride along so the tour pays for its turns: two staggered rows
	// come out serpentine — one straight pull per row — instead of the zigzag
	// that ties them on meters and loses on the pinning.
	const tour = wanderingTour(
		costs,
		Array.from({ length: n + 1 }, (_, i) => pointOf(i))
	);
	if (tour.length !== n) return null;

	// legM[i] is the walk INTO tour[i]: from the portal for the first, from the
	// plant before it for the rest.
	const legM: number[] = [];
	for (let i = 0; i < n; i++) legM.push(costs[i === 0 ? 0 : tour[i - 1] + 1][tour[i] + 1]);
	const fromPortal = visits.map((_, k) => costs[0][k + 1]);
	// What the supply leg into a mid-tour feed really lays, in meters — the cut
	// is BALANCED on the grain-weighted walk above, but `preM` is pipe already
	// walked and every rail downstream reads it as meters.
	const portalM = visits.map((_, k) => lengthM[0][k + 1]);

	// -- One line if one line passes; otherwise the fewest branches that do.
	const flows: NetworkFlows = { cls: WANDERING_LINE_CLASS };
	const maxRunM = PIPE_CLASSES[WANDERING_LINE_CLASS].maxRunM;
	const budgetKPa = input.lossRail?.budgetKPa ?? Infinity;
	const tried: string[] = [];
	for (let k = 1; k <= Math.min(MAX_WANDERING_BRANCHES, n); k++) {
		const candidate = layBranches(
			input,
			fs,
			sourceAnchor,
			visits,
			branchesOf(tour, legM, fromPortal, portalM, k)
		);
		if (!candidate) {
			tried.push(
				`${k} ${k === 1 ? 'line' : 'branches'}: too long — the raster could not carry it inside ` +
					`the ${input.maxBands}-band ceiling, or the ground in the way would not take it`
			);
			continue;
		}
		const lossKPa = worstPathLossKPa(candidate.net, flows);
		const runOk = candidate.longestRunM <= maxRunM + EPS_M;
		const lossOk = lossKPa <= budgetKPa + EPS_M;
		if (runOk && lossOk) {
			finish(candidate, tried, lossKPa, budgetKPa, maxRunM);
			return candidate.net;
		}
		tried.push(
			`${k} ${k === 1 ? 'line' : 'branches'}: longest run ${candidate.longestRunM.toFixed(1)} m ` +
				`of ${maxRunM} m allowed, worst path loses ${lossKPa.toFixed(1)} kPa of ` +
				`${Number.isFinite(budgetKPa) ? `${budgetKPa.toFixed(0)} kPa` : 'no stated budget'} — ` +
				`${runOk ? '' : 'too long'}${!runOk && !lossOk ? ' and ' : ''}${lossOk ? '' : 'too much pressure gone'}`
		);
	}
	return null;
}

/**
 * Lay one candidate: the branches as continuous polylines, the tight visits as
 * spurs off them, and the whole thing traced back onto the routing grid.
 *
 * The grid is the validator here, not the router — exactly as in open-tree.ts.
 * The cells carry the tree, the bands and the diggability; the polylines are
 * what actually gets built.
 */
function layBranches(
	input: WanderingInput,
	fs: FreeSpace,
	sourceAnchor: Vec2,
	visits: readonly Visit[],
	branches: readonly Branch[]
): Candidate | null {
	const { grid, passable } = input;
	const { cols, rows, cellM } = grid;
	const srcI = input.source.row * cols + input.source.col;

	const legs: Leg[] = [];
	// Which legs make up one junction-to-junction RUN, in order.
	//
	// `networkRuns` (taut.ts) cuts a solved network at its junctions and dead
	// ends, and `plannedRun` matches a planned polyline to one of those runs by
	// the cells its two ends fall in. So the routes this router publishes have
	// to be cut the same way, or the drawing and the parts list would quietly
	// fall back to the raster staircase instead of reading the curve that was
	// planned. A run therefore ends where a branch takes off — and with one
	// branch, which is the shipped case, the whole coil is one route and draws
	// as one continuous curve.
	const runs: number[][] = [];
	const junctions = new Set(branches.map((b) => b.from).filter((v): v is number => v !== null));
	const spurVisits: number[] = [];
	let longestBranchM = 0;

	for (const branch of branches) {
		const head = branch.from === null ? sourceAnchor : visits[branch.from].anchor;
		const headCell =
			branch.from === null
				? { col: input.source.col, row: input.source.row }
				: { col: visits[branch.from].col, row: visits[branch.from].row };
		let seq = [...branch.seq];
		if (seq.length === 0) continue;
		let stitched = stitch(fs, [head, ...seq.map((v) => visits[v].anchor)]);
		if (!stitched) return null;
		for (let round = 0; round < TIGHT_ROUNDS; round++) {
			const tight = tightVisits(stitched.line, stitched.vertexAt);
			if (tight.length === 0) break;
			const drop = new Set(tight);
			const kept = seq.filter((_, i) => !drop.has(i));
			// A branch whose every visit is a hairpin has nothing left to hang a
			// spur off, so it keeps the corners it has and the bend rules charge
			// them as fittings, honestly, downstream.
			if (kept.length === 0) break;
			for (const t of tight) spurVisits.push(seq[t]);
			seq = kept;
			const next = stitch(fs, [head, ...seq.map((v) => visits[v].anchor)]);
			if (!next) return null;
			stitched = next;
		}

		// Every leg starts exactly where the one before it stopped, so the pipe
		// graph downstream joins end to end and the whole run reads as one curve.
		// The joint is the plant itself wherever a trench fits there, and the
		// cell center only where it does not — see {@link Visit.tie}.
		let from =
			branch.from === null ? centerOf(grid, headCell.col, headCell.row) : visits[branch.from].tie;
		let branchM = branch.preM;
		let run: number[] = [];
		for (let m = 1; m < stitched.vertexAt.length; m++) {
			const visit = visits[seq[m - 1]];
			const to = visit.tie;
			const slice = stitched.line.slice(stitched.vertexAt[m - 1], stitched.vertexAt[m] + 1);
			const raw = slice.length >= 2 ? slice.map((p) => [p[0], p[1]] as Vec2) : [from, to];
			raw[0] = from;
			raw[raw.length - 1] = to;
			const points = unjog(fs, raw, cellM);
			legs.push({ points });
			run.push(legs.length - 1);
			from = to;
			if (junctions.has(seq[m - 1])) {
				runs.push(run);
				run = [];
			}
			branchM += polylineLength(points);
		}
		if (run.length > 0) runs.push(run);
		if (branchM > longestBranchM) longestBranchM = branchM;
	}

	// -- Trace every leg onto the raster and hang its cells off the tree.
	const band = new Int32Array(cols * rows).fill(-1);
	const parent = new Int32Array(cols * rows).fill(-1);
	const inTree = new Uint8Array(cols * rows);
	inTree[srcI] = 1;
	band[srcI] = 0;
	const laid: number[] = [srcI];
	const routes: DripRoute[] = [];
	let tautM = 0;

	// A tour is a SIMPLE path, and the raster has to carry it as one. So a leg is
	// traced over ground no earlier leg has taken — every laid cell but the one
	// the leg STARTS at is closed to it. That one exception is the whole tee
	// story: a run only ever starts on laid pipe where the ladder deliberately
	// fed the middle, so the degree-3 cells in the finished raster are exactly
	// the tees that were earned, and there is no other way for one to appear.
	//
	// A leg with no such chain is a refusal, not a re-trace. Letting it fold back
	// into the line would buy a fitting nobody asked for and quietly break the
	// one promise this layout makes.
	const fresh = new Uint8Array(passable.length);
	const lay = (points: Vec2[]): boolean => {
		fresh.set(passable);
		for (const i of laid) fresh[i] = 0;
		const startI = cellIndexOf(grid, points[0], cols, rows);
		if (startI >= 0) fresh[startI] = passable[startI];
		const chain = traceLegWidening(points, grid, fresh, null);
		if (!chain || !inTree[chain[0]]) return false;
		let at = chain[0];
		for (let k = 1; k < chain.length; k++) {
			const i = chain[k];
			if (inTree[i]) {
				at = i;
				continue;
			}
			inTree[i] = 1;
			laid.push(i);
			parent[i] = at;
			band[i] = band[at] + 1;
			if (band[i] > input.maxBands) return false;
			at = i;
		}
		tautM += polylineLength(points);
		return true;
	};

	/** One run's legs joined into the single polyline it really is. */
	const publish = (points: Vec2[]): void => {
		const from = cellIndexOf(grid, points[0], cols, rows);
		const to = cellIndexOf(grid, points[points.length - 1], cols, rows);
		if (from < 0 || to < 0) return;
		routes.push({
			from: { col: from % cols, row: (from / cols) | 0 },
			to: { col: to % cols, row: (to / cols) | 0 },
			points
		});
	};

	for (const leg of legs) if (!lay(leg.points)) return null;
	for (const run of runs) {
		const points: Vec2[] = [...legs[run[0]].points];
		for (let k = 1; k < run.length; k++) points.push(...legs[run[k]].points.slice(1));
		publish(points);
	}

	// -- The spurs: a barb in the line and a short length of micro tubing to the
	//    plant the coil could not turn into.
	let longestSpurM = 0;
	for (const v of spurVisits) {
		const visit = visits[v];
		let bestCell = -1;
		let bestD = Infinity;
		for (const i of laid) {
			const d = dist(centerOf(grid, i % cols, (i / cols) | 0), visit.at);
			if (d < bestD - EPS_M) {
				bestD = d;
				bestCell = i;
			}
		}
		if (bestCell < 0) return null;
		const tail = anchorFor(fs, centerOf(grid, bestCell % cols, (bestCell / cols) | 0), cellM);
		if (!tail) return null;
		const path = freePath(fs, tail, visit.anchor);
		if (!path) return null;
		const points = path.points.map((p) => [p[0], p[1]] as Vec2);
		points[0] = centerOf(grid, bestCell % cols, (bestCell / cols) | 0);
		points[points.length - 1] = centerOf(grid, visit.col, visit.row);
		if (points.length < 2) return null;
		const spurM = polylineLength(points);
		if (spurM > PIPE_CLASSES[WANDERING_SPUR_CLASS].maxRunM + EPS_M) return null;
		if (!lay(points)) return null;
		publish(points);
		if (spurM > longestSpurM) longestSpurM = spurM;
	}

	// -- The network the validator reads.
	const emitterFlag = new Uint8Array(cols * rows);
	const emitterLph = new Float64Array(cols * rows);
	for (const e of input.emitters) {
		const i = e.row * cols + e.col;
		if (!inTree[i]) return null; // a plant the trace never reached
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}

	const conn = new Uint8Array(cols * rows);
	for (const i of laid) {
		const p = parent[i];
		if (p < 0) continue;
		const pc = p % cols,
			pr = (p / cols) | 0;
		let joined = false;
		for (let d = 0; d < 4; d++) {
			if ((pr + DR[d]) * cols + (pc + DC[d]) !== i) continue;
			conn[p] |= DIR_BITS[d];
			conn[i] |= DIR_BITS[OPP[d]];
			joined = true;
			break;
		}
		if (!joined) return null; // a parent that is not a neighbour is not a tree
	}

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0,
		deepest = 0,
		drippers = 0;
	for (const i of [...laid].sort((a, b) => a - b)) {
		const mask = conn[i];
		if (mask === 0) return null; // a cell with nothing joined to it is not pipe
		const deg = popc4(mask);
		bits += deg;
		if (deg === 2 && mask !== (N | S) && mask !== (E | W)) elbows++;
		else if (deg === 3) tees++;
		else if (deg === 4) crosses++;
		if (band[i] > deepest) deepest = band[i];
		if (emitterFlag[i] === 1)
			drippers += Math.round((emitterLph[i] || input.emitterLph) / DRIPPER_LPH);
		cells.push({
			col: i % cols,
			row: (i / cols) | 0,
			connections: mask,
			band: band[i],
			emitter: emitterFlag[i] === 1,
			...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
		});
	}
	if (cells.length < 2) return null;
	// The invariant the whole layout rests on: the only junctions in it are the
	// ones the ladder paid for. Anything else is a bug, and a bug that shipped a
	// fitting is a bug that shipped a leak.
	if (tees !== branches.length - 1 || crosses !== 0) return null;

	const net: DripNetwork = {
		zoneId: input.zoneId,
		grid,
		source: { col: input.source.col, row: input.source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM: (bits / 2) * cellM,
		tautM,
		routes,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: [],
		wanderingLine: {
			visits: visits.length - spurVisits.length,
			drippers,
			spurs: spurVisits.length,
			branches: branches.length,
			earnedTees: branches.length - 1
		}
	};
	return {
		net,
		longestRunM: longestBranchM + longestSpurM,
		spurs: spurVisits.length,
		earnedTees: branches.length - 1
	};
}

/** The notes the shipped line carries — what it is, and what it had to buy. */
function finish(
	candidate: Candidate,
	tried: readonly string[],
	lossKPa: number,
	budgetKPa: number,
	maxRunM: number
): void {
	const net = candidate.net;
	const facts = net.wanderingLine!;
	const notes = net.notes;
	notes.push(
		`${facts.branches === 1 ? 'one wandering line' : `${facts.branches} wandering lines off one middle feed`}: ` +
			`${facts.visits} plants visited in order off the portal, ` +
			`${facts.drippers} button drippers punched in, ${net.tautM!.toFixed(2)} m of ` +
			`${WANDERING_LINE_CLASS} laid, longest run ${candidate.longestRunM.toFixed(1)} m of ` +
			`${maxRunM} m allowed`
	);
	notes.push(
		`the order is nearest-neighbour off the portal then 2-opt to convergence (at most ` +
			`${TWO_OPT_MAX_PASSES} passes), every leg measured on free-space Euclidean meters over ` +
			`ground that may be dug — so the coil is short in the yard, not on the raster`
	);
	notes.push(
		facts.spurs === 0
			? `every plant is on the line itself: no visit turned tighter than ` +
					`${WANDERING_LINE_CLASS} sweeps at its ${minBendRadiusM(WANDERING_LINE_CLASS).toFixed(2)} m ` +
					`minimum bend radius`
			: `${facts.spurs} plant${facts.spurs === 1 ? '' : 's'} sat at a corner the line cannot ` +
					`bend through and ${facts.spurs === 1 ? 'is' : 'are'} reached by a short ` +
					`${WANDERING_SPUR_CLASS} spur instead — the one exception to a line with no fittings in it`
	);
	notes.push(
		facts.earnedTees === 0
			? 'zero tees and zero crosses: tubing is the cheap thing and fittings are the dear ' +
					'thing, so the line spends the one to buy none of the other'
			: `${facts.earnedTees} tee${facts.earnedTees === 1 ? '' : 's'} earned: one line would not ` +
					`hold — ${tried.join('; ')} — so the tour is cut into ${facts.branches} branches, ` +
					`which is the fewest that pass`
	);
	if (Number.isFinite(budgetKPa)) {
		notes.push(
			`worst path loses ${lossKPa.toFixed(1)} kPa of the ${budgetKPa.toFixed(0)} kPa this zone ` +
				`has to spend`
		);
	}
	notes.push(tautNote(net.tautM!, net.tubingM));
	notes.push(
		'the grid is the validator here, not the router: the cells carry the tree, the bands and ' +
			'the diggability, and the polyline is what gets built'
	);
	notes.push('deterministic: no rng, no sampling, no restarts — one input, one layout');
}
