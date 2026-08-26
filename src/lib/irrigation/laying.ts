/**
 * What a meter costs to lay, and why no two meters cost the same.
 *
 * Every score in this codebase used to quote pipe in plain meters: one meter
 * of tubing, one unit of cost, wherever it went. An installer has never
 * believed that. Three meters of the same ½″ poly can be three completely
 * different mornings:
 *
 * - **surface** — dripline uncoiled down a bed, stapled every couple of
 *   meters, mulch raked back over it. Minutes of work and no spade.
 * - **dig** — a trench opened, pipe laid in the bottom, backfilled and
 *   trodden down. The ordinary price of putting a pressurized line anywhere.
 * - **sleeve** — the same trench plus a length of conduit and the business of
 *   pulling the line through it, because the run is going under a lawn that
 *   gets aerated, under a path, or under the lip of a slab. The dearest meter
 *   in the yard.
 *
 * This module is the one place that decides which of the three a given run of
 * pipe is, so the score, the parts list and the tests can never disagree about
 * it. {@link layingContext} answers it for one straight run; {@link
 * layingMeters} cuts a set of runs into short pieces and tallies the meters by
 * context, which is the number a person quoting the job actually wants.
 *
 * Units follow types.ts: meters, plan-local, y down. Pure and framework-free —
 * no DOM, no `Math.random`.
 */
import type { PipeClass } from './components';
import { pressureDomainOf } from './components';
import { lerp, pointInRing } from './geometry';
import { RISK_COST_FACTOR, insideRisk, paysRisk, treeRiskDisks } from './risk';
import type { PlotKind, Vec2, Yard } from './types';

/**
 * How a meter of pipe gets into the ground. Three, and no more — an installer
 * quoting a job puts every meter of it in one of these three buckets.
 */
export type LayingContext = 'dig' | 'sleeve' | 'surface';

/**
 * What a TRENCHED meter costs, as a multiple of plain tubing-laying: **3**.
 *
 * A meter of trench is a spade or a walk-behind trencher through sod, spoil
 * thrown to one side, pipe bedded in the bottom, backfill, and the ground trod
 * back down so nobody turns an ankle on it next spring. Against simply
 * uncoiling the same meter of poly on top of the dirt, that is roughly three
 * times the work — which is why nobody trenches what they can lay on grade,
 * and why a score that charged both the same could never see the difference.
 */
export const DIG_COST_PER_M = 3;

/**
 * What a SLEEVED meter costs, as a multiple of plain tubing-laying: **6**.
 *
 * Everything the trench costs, and then the sleeve: a length of conduit cut to
 * the crossing, fed through the hole, the line pushed or pulled down it, and
 * both ends made off. It is double the plain dig because it is the dig plus a
 * second trade's worth of fiddling, and because the crossings it buys — under
 * a lawn somebody aerates, under a path, under the lip of a slab — are exactly
 * the places you cannot come back and do again cheaply. The dearest meter on
 * the plan, and priced so a router will go a long way round to avoid one.
 */
export const SLEEVE_COST_PER_M = 6;

/**
 * What a meter laid ON GRADE costs, as a multiple of plain tubing-laying:
 * **0.3**.
 *
 * Dripline inside a bed is not installed so much as unrolled: walk the row,
 * uncoil, push a staple in every couple of meters, rake the mulch back. No
 * spade touches the ground. It is well under the "plain tubing-laying" unit
 * because that unit already carried a share of getting the pipe to where it
 * lies; the last meters inside the bed cost almost nothing but the tubing.
 * Small on purpose: it is what makes "run it overland through the bed" a real
 * alternative to "put it in the trench", which is the choice T-022-02 has to
 * make.
 */
export const SURFACE_COST_PER_M = 0.3;

/**
 * What cutting a new take-off into a live line costs, in meters-equivalent of
 * plain tubing-laying: **25**.
 *
 * Not a tee ({@link TEE_COST} in wfc.ts, which is a barb worked into drip
 * poly). This is the assembly: shut the water down, cut the charged main,
 * work in a tee, set a valve box over it, plumb the kit inside it, and prove
 * it does not weep before the hole is closed. It is a lump — it costs the same
 * whether the run leaving it is two meters or forty — which is precisely what
 * makes it decide things: at 25 m-equivalent it is worth roughly eight meters
 * of trench, so a second tap-in has to save that much digging before it earns
 * its place.
 *
 * Nothing spends it yet. T-022-01 puts the price on the shelf beside the three
 * per-meter costs it will be weighed against; T-022-02 is the ticket that
 * decides where a plan taps in, and it is the one that will spend it.
 */
export const TEE_IN_ASSEMBLY = 25;

/** What a meter in each context costs, as a multiple of plain tubing-laying. */
export const LAYING_COST_PER_M: Readonly<Record<LayingContext, number>> = {
	dig: DIG_COST_PER_M,
	sleeve: SLEEVE_COST_PER_M,
	surface: SURFACE_COST_PER_M
} as const;

/** Plain words for a context, for a parts list a person reads. */
export const LAYING_WORDS: Readonly<Record<LayingContext, string>> = {
	dig: 'dig',
	sleeve: 'sleeve',
	surface: 'lay on grade'
} as const;

/**
 * How finely a run is read against the yard, meters: **0.5**.
 *
 * The same raster every trench in the yard is laid on (`TRENCH_CELL_M`,
 * manifold.ts) and the same one the grain is found on (`GRAIN_CELL_M`,
 * grain.ts) — written out here rather than imported, because manifold reaches
 * the routers and the routers reach this, and a module that prices meters and
 * imports one of them closes a cycle. A test pins the three together.
 *
 * It is both the piece length {@link layingMeters} cuts a long run into and
 * the width of the band around a slab edge that counts as "at the edge", and
 * those want to be the same number: a crossing resolved to half a meter is
 * sleeved for about the half meter either side of it that a real sleeve
 * overhangs by.
 */
export const LAYING_CELL_M = 0.5;

/** Plots a run lies IN rather than under: the ground that is planted. */
const PLANTED_KINDS: ReadonlySet<PlotKind> = new Set<PlotKind>(['bed', 'tree-well']);

/** Plots a run has to go UNDER, sleeved: hard standing you cannot re-open. */
const HARDSCAPE_KINDS: ReadonlySet<PlotKind> = new Set<PlotKind>(['structure', 'paving']);

/**
 * One straight run of pipe, as much of it as this module needs: what it is
 * made of and where it goes. `PipeSegment` (components.ts) is one of these, so
 * the parts list can hand its segments straight over.
 */
export interface LaidRun {
	class: PipeClass;
	/** Upstream end, plan meters. */
	from: Vec2;
	/** Downstream end, plan meters. */
	to: Vec2;
}

/**
 * How ONE straight run of pipe gets into the ground.
 *
 * Read at the run's midpoint, which is why this wants short runs: a leg long
 * enough to start in a bed and finish under a path has no single honest
 * answer, and {@link layingMeters} is the function that cuts such a leg into
 * pieces short enough that the midpoint tells the truth about each. Ask this
 * directly only about a piece you already know is short — a cell-to-cell step,
 * a materialized segment inside one plot — or when "the ground under the
 * middle of this run" is genuinely the question.
 *
 * The rules, in the order they are asked:
 *
 * 1. **Pressurized pipe is always dug.** The mainline and the ¾″ sprinkler
 *    lateral hold line pressure and live below frost and below a spade; there
 *    is no such thing as a mainline lying on the mulch, so geometry never gets
 *    a say (components.ts `pressureDomain`).
 * 2. **Hard standing means the surface.** A low-pressure line crosses a walk
 *    or a patio ON GRADE, pinned at the edges, because nothing has to be dug
 *    for it (keep-out.ts `isLayable`, which is the same rule read as
 *    passability). Inside a `structure` or `paving` plot the answer is the
 *    surface; the dirt beside its edge is ordinary dirt again.
 * 3. **Lawn means a sleeve too.** A lawn is mown, aerated and spiked, and a
 *    bare line under it is a line somebody will eventually put a fork through.
 * 4. **A bed or a tree well means the surface.** This is the dripline's own
 *    ground: uncoil it, staple it, mulch over it.
 * 5. **Anything else is dug.** Ground belonging to no plot is open dirt, and
 *    pipe crossing open dirt with nothing planted over it goes in a trench —
 *    the ordinary price, and the one this score charged everywhere before.
 */
export function layingContext(segment: LaidRun, yard: Yard): LayingContext {
	if (pressureDomainOf(segment.class) === 'pressurized') return 'dig';
	const at = lerp(segment.from, segment.to, 0.5);
	let planted = false;
	for (const plot of yard.plots) {
		// Low-pressure line over UNFLAGGED hard standing lies ON it — drip tube
		// crosses a walk on grade, pinned at the edges, because nothing has to
		// be dug for it (keep-out.ts `isLayable`). A plot somebody flagged
		// keep-out is different ground: nothing of ours lies on it at all, and
		// a run already routed clear of it never asks this question.
		if (HARDSCAPE_KINDS.has(plot.kind) && pointInRing(at, plot.ring)) return 'surface';
		if (plot.kind === 'lawn' && pointInRing(at, plot.ring)) return 'sleeve';
		if (PLANTED_KINDS.has(plot.kind) && pointInRing(at, plot.ring)) planted = true;
	}
	return planted ? 'surface' : 'dig';
}

/**
 * What one meter of a given run costs, as a multiple of plain tubing-laying.
 *
 * The ground it goes into decides most of it ({@link layingContext}), and then
 * the trees decide the rest: a meter of PRESSURIZED pipe whose middle falls
 * inside a tree's risk disk is charged {@link RISK_COST_FACTOR} on top,
 * because that is the meter somebody has to find and reopen through a root mat
 * (risk.ts, which also says at length why drip tubing is exempt).
 */
export function layingCostPerM(segment: LaidRun, yard: Yard): number {
	const perM = LAYING_COST_PER_M[layingContext(segment, yard)];
	if (!paysRisk(segment.class)) return perM;
	const disks = treeRiskDisks(yard);
	if (disks.length === 0) return perM;
	return insideRisk(disks, lerp(segment.from, segment.to, 0.5)) ? perM * RISK_COST_FACTOR : perM;
}

/** Meters of pipe by how they get into the ground. Always all three keys. */
export interface LayingMeters {
	dig: number;
	sleeve: number;
	surface: number;
}

/** An empty tally — the identity {@link addLaying} adds onto. */
export const noLayingMeters = (): LayingMeters => ({ dig: 0, sleeve: 0, surface: 0 });

/** Every meter in a tally, whatever it cost. */
export const layingTotalM = (m: LayingMeters): number => m.dig + m.sleeve + m.surface;

/** What a tally costs, in meters-equivalent of plain tubing-laying. */
export const layingCostM = (m: LayingMeters): number =>
	m.dig * DIG_COST_PER_M + m.sleeve * SLEEVE_COST_PER_M + m.surface * SURFACE_COST_PER_M;

/** Add one tally into another, in place, and hand the first one back. */
export function addLaying(into: LayingMeters, more: LayingMeters): LayingMeters {
	into.dig += more.dig;
	into.sleeve += more.sleeve;
	into.surface += more.surface;
	return into;
}

/**
 * Meters by context over a set of straight runs.
 *
 * Every run is cut into pieces no longer than {@link LAYING_CELL_M} and each
 * piece is priced by {@link layingContext} at its own midpoint, so a leg that
 * leaves a bed and crosses a path is billed as the bed meters and the path
 * meters it really is rather than as whichever end it happened to start at.
 *
 * The tally PARTITIONS the meters it was given: `layingTotalM` of the answer
 * is the summed `lengthM` of the runs, to floating-point. That is what lets
 * the parts list say "dig 34 m, sleeve 6 m, lay 28 m on grade" beside the
 * meters-by-class and have the two columns agree.
 */
/** Local, so this module leans on geometry.ts for shapes and not for arithmetic. */
const sub = (a: Vec2, b: Vec2): [number, number] => [a[0] - b[0], a[1] - b[1]];

export function layingMeters(
	segments: Iterable<LaidRun & { lengthM?: number }>,
	yard: Yard
): LayingMeters {
	const tally = noLayingMeters();
	for (const segment of segments) {
		const spanM = segment.lengthM ?? Math.hypot(...sub(segment.to, segment.from));
		if (!(spanM > 0)) continue;
		const pieces = Math.max(1, Math.ceil(spanM / LAYING_CELL_M));
		const pieceM = spanM / pieces;
		for (let i = 0; i < pieces; i++) {
			const piece: LaidRun = {
				class: segment.class,
				from: lerp(segment.from, segment.to, i / pieces),
				to: lerp(segment.from, segment.to, (i + 1) / pieces)
			};
			tally[layingContext(piece, yard)] += pieceM;
		}
	}
	return tally;
}

/**
 * Meters by context along a polyline — the same walk as {@link layingMeters},
 * for a run that is still a line rather than a list of segments. This is how a
 * score reads the taut polylines it prices (taut.ts).
 */
export function polylineLaying(line: readonly Vec2[], cls: PipeClass, yard: Yard): LayingMeters {
	const runs: LaidRun[] = [];
	for (let i = 1; i < line.length; i++) runs.push({ class: cls, from: line[i - 1], to: line[i] });
	return layingMeters(runs, yard);
}

/** How many meters this tally shows in a context — zero reads as zero. */
const say = (m: number): string => `${m.toFixed(1)} m`;

/**
 * A tally in the words an installer would use: `dig 34.0 m, sleeve 6.0 m, lay
 * 28.0 m on grade`. Contexts with no meters are left out; a tally with nothing
 * in it at all reads `nothing to lay`.
 */
export function layingNote(m: LayingMeters): string {
	const parts: string[] = [];
	if (m.dig > 0) parts.push(`dig ${say(m.dig)}`);
	if (m.sleeve > 0) parts.push(`sleeve ${say(m.sleeve)}`);
	if (m.surface > 0) parts.push(`lay ${say(m.surface)} on grade`);
	return parts.length > 0 ? parts.join(', ') : 'nothing to lay';
}
