/**
 * Zone unification: spotting neighboring zones that are really one valve group.
 *
 * A yard often ends up with two zones that want exactly the same thing — the
 * front lawn and the back lawn, both spray, both 30 mm a week, and their edges
 * a stride apart across the side path. Nothing about that pair needs two
 * valves. Two valves means two solenoids, two wire runs back to the timer, two
 * lines on the schedule, and a plan that reads as more complicated than the
 * yard actually is.
 *
 * Three things have to line up before this module will suggest uniting zones:
 *
 * - **Same method.** Spray and drip put water down at rates an order of
 *   magnitude apart; one valve cannot serve both.
 * - **Same tier.** Area-weighted `targetMmPerWeek` within {@link TIER_TOLERANCE}
 *   — the same number analysis.ts scores a zone's depth against.
 * - **Adjacent.** Some plot of one within {@link ADJACENCY_M} of some plot of
 *   the other. Zones at opposite ends of the property share a schedule but not
 *   a trench, and uniting them buys nothing but a longer lateral.
 *
 * And one thing that vetoes it outright: a `lowWater` zone (dry-down natives,
 * succulents — plants for which steady dampness is harm) never unites with a
 * steady-moisture zone, however well the numbers match. Matching weekly
 * millimeters is not matching how those millimeters want to arrive.
 *
 * Splitting for capacity is not this module's business. A united zone still
 * becomes several stations when the tap cannot feed it in one go — that is
 * stations.ts, and it happens after this.
 *
 * Units follow types.ts: meters, mm/week. Pure and framework-free — no DOM, no
 * `Math.random`; the same zones always give the same suggestions, in the same
 * order.
 */
import { TARGET_MM_PER_WEEK } from './catalog';
import { WIRE_SLACK_M } from './electrical';
import { dist, distToRing, ringArea } from './geometry';
import type { Hydrozone, Plot, Regimen, Vec2, WateringMethod, Yard } from './types';

/**
 * How close two zones' plots have to come before they count as neighbors,
 * meters. Two meters is a side path, a mow strip, a stepping-stone run — the
 * width of the things that split a yard by accident rather than on purpose.
 */
export const ADJACENCY_M = 2;

/**
 * How far two zones' area-weighted targets may differ and still count as the
 * same watering tier: 10%, relative to the larger of the two. Wider than this
 * and one of them ends up wrong every week.
 */
export const TIER_TOLERANCE = 0.1;

/** Two zones the planner thinks are really one. */
export interface MergeSuggestion {
	/**
	 * The zones to unite, in the order they appear in the zone list. The first
	 * is the keeper: applying the merge keeps its id, its color and its name.
	 */
	zoneIds: string[];
	/** Their shared watering method. */
	method: WateringMethod;
	/** The area-weighted target the united zone would carry, mm/week. */
	targetMmPerWeek: number;
	/** Valves the merge does away with — one per zone folded in. */
	valvesSaved: number;
	/** Solenoids it does away with; one per valve. */
	solenoidsSaved: number;
	/**
	 * Wire it does away with, meters: the runs back to the timer that the
	 * folded-in zones' valves would have needed, measured the way
	 * electrical.ts measures them.
	 */
	wireSavedM: number;
	/** What to tell the gardener, in plain words. */
	rationale: string;
}

/** Area-weighted watering target over a zone's plots, mm/week — analysis.ts's number. */
function zoneTarget(zone: Hydrozone, plotById: Map<string, Plot>): number {
	let areaSum = 0;
	let targetSum = 0;
	for (const pid of zone.plotIds) {
		const plot = plotById.get(pid);
		if (!plot) continue;
		const a = ringArea(plot.ring);
		areaSum += a;
		targetSum += a * TARGET_MM_PER_WEEK[plot.kind];
	}
	return areaSum > 0 ? targetSum / areaSum : 0;
}

/** Same watering tier: within {@link TIER_TOLERANCE} of each other. */
function sameTier(a: number, b: number): boolean {
	const scale = Math.max(a, b);
	if (scale <= 0) return a === b;
	return Math.abs(a - b) <= scale * TIER_TOLERANCE + 1e-9;
}

/** Absent means steady-moisture: only an explicit flag makes a zone dry-down. */
const isLowWater = (zone: Hydrozone): boolean => zone.lowWater === true;

/**
 * How close two plots come, meters — the smaller of the two ring-to-vertex
 * distances, so a plot tucked inside a notch of the other measures across the
 * notch rather than around it. Zero when they touch or overlap.
 */
function plotGapM(a: Plot, b: Plot): number {
	let d = Infinity;
	for (const v of a.ring) d = Math.min(d, distToRing(v, b.ring));
	for (const v of b.ring) d = Math.min(d, distToRing(v, a.ring));
	return d;
}

/** Do any two plots of these zones come within {@link ADJACENCY_M} of each other? */
function zonesAdjacent(a: Hydrozone, b: Hydrozone, plotById: Map<string, Plot>): boolean {
	for (const pa of a.plotIds) {
		const plotA = plotById.get(pa);
		if (!plotA) continue;
		for (const pb of b.plotIds) {
			const plotB = plotById.get(pb);
			if (!plotB) continue;
			if (plotGapM(plotA, plotB) <= ADJACENCY_M) return true;
		}
	}
	return false;
}

/**
 * Where this zone's valve sits, near enough for a wire estimate: the point of
 * its ground closest to the point of connection. electrical.ts puts a valve at
 * the near end of the run it feeds (the nearest head, or the drip source),
 * which is this point give or take a lattice step.
 */
function valvePoint(zone: Hydrozone, plotById: Map<string, Plot>, poc: Vec2): Vec2 | null {
	let best: Vec2 | null = null;
	let bestD = Infinity;
	for (const pid of zone.plotIds) {
		const plot = plotById.get(pid);
		if (!plot) continue;
		for (const v of plot.ring) {
			const d = dist(v, poc);
			if (d < bestD) {
				bestD = d;
				best = v;
			}
		}
	}
	return best;
}

/**
 * The wire this zone's own valve costs, meters: straight from the point of
 * connection plus the splice slack, exactly as electrical.ts measures it (this
 * prototype routes the mainline trench straight, and the wire rides in it).
 */
function wireRunM(zone: Hydrozone, plotById: Map<string, Plot>, poc: Vec2): number {
	const at = valvePoint(zone, plotById, poc);
	return at ? dist(poc, at) + WIRE_SLACK_M : 0;
}

/** "A and B", "A, B and C" — a list a person would say out loud. */
function nameList(names: string[]): string {
	if (names.length <= 1) return names[0] ?? '';
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function rationaleFor(zones: Hydrozone[], wireSavedM: number): string {
	const saved = zones.length - 1;
	const valves =
		saved === 1
			? 'a valve, a solenoid'
			: `${plural(saved, 'valve', 'valves')}, ${plural(saved, 'solenoid', 'solenoids')}`;
	return `${nameList(zones.map((z) => z.name))} want the same water — one valve group saves ${valves}, and ~${Math.round(wireSavedM)} m of wire.`;
}

/** Everything that has to be true of a pair before they can share a valve. */
function compatible(
	a: Hydrozone,
	b: Hydrozone,
	plotById: Map<string, Plot>,
	targets: Map<string, number>
): boolean {
	if (a.method !== b.method) return false;
	if (isLowWater(a) !== isLowWater(b)) return false;
	if (!sameTier(targets.get(a.id) ?? 0, targets.get(b.id) ?? 0)) return false;
	return zonesAdjacent(a, b, plotById);
}

/**
 * Which zones this yard would be better off uniting.
 *
 * Groups are grown in zone order: each zone joins the first group every member
 * of which it is compatible with, or starts a group of its own. Requiring
 * compatibility with EVERY member, not just one, is what keeps a group honest
 * — tier equality is a tolerance, not an equivalence, so a chain of zones each
 * within 10% of the next can drift well past 10% end to end. Groups of one are
 * not suggestions and are dropped.
 *
 * Zones with no plots have no ground, so nothing to be adjacent to and nothing
 * to unite; they never appear in a suggestion.
 */
export function suggestZoneMerges(zones: Hydrozone[], yard: Yard): MergeSuggestion[] {
	const plotById = new Map(yard.plots.map((p) => [p.id, p]));
	const candidates = zones.filter((z) => z.plotIds.some((id) => plotById.has(id)));

	const targets = new Map<string, number>();
	for (const zone of candidates) targets.set(zone.id, zoneTarget(zone, plotById));

	const groups: Hydrozone[][] = [];
	for (const zone of candidates) {
		const group = groups.find((g) => g.every((m) => compatible(m, zone, plotById, targets)));
		if (group) group.push(zone);
		else groups.push([zone]);
	}

	return groups
		.filter((g) => g.length > 1)
		.map((group) => {
			const wireSavedM = group
				.slice(1)
				.reduce((sum, zone) => sum + wireRunM(zone, plotById, yard.poc), 0);
			const merged: Hydrozone = { ...group[0], plotIds: group.flatMap((z) => z.plotIds) };
			return {
				zoneIds: group.map((z) => z.id),
				method: group[0].method,
				targetMmPerWeek: zoneTarget(merged, plotById),
				valvesSaved: group.length - 1,
				solenoidsSaved: group.length - 1,
				wireSavedM,
				rationale: rationaleFor(group, wireSavedM)
			};
		});
}

/**
 * Which regimen the united zone keeps: the longer one, measured as minutes on
 * the ground in a week (minutes × runs). Merging must never leave a plot drier
 * than it was, so the longer schedule wins; ties go to the longer single run,
 * then to the earlier zone.
 */
export function longerRegimen(zones: Hydrozone[]): Regimen {
	let best = zones[0].regimen;
	for (const zone of zones.slice(1)) {
		const weekly = zone.regimen.minutes * zone.regimen.runsPerWeek;
		const bestWeekly = best.minutes * best.runsPerWeek;
		if (weekly > bestWeekly || (weekly === bestWeekly && zone.regimen.minutes > best.minutes)) {
			best = zone.regimen;
		}
	}
	return { ...best };
}

/**
 * Carry out a merge: the zone list with the suggestion's zones united into the
 * first one it names.
 *
 * The keeper holds on to its id — and so to its color, because a zone's color
 * follows the zone and is never repainted — its name, and its method. It takes
 * on the union of everyone's plots, in the order the zones were listed, and the
 * longest of their schedules. The folded-in zones leave the list; every other
 * zone stays exactly where it was.
 *
 * A suggestion naming a zone this list no longer has shrinks to the zones it
 * still names; fewer than two of those left is nothing to do, and the list
 * comes back unchanged.
 */
export function mergeZones(zones: Hydrozone[], suggestion: MergeSuggestion): Hydrozone[] {
	const group = suggestion.zoneIds
		.map((id) => zones.find((z) => z.id === id))
		.filter((z) => z !== undefined);
	if (group.length < 2) return zones;

	const keeper = group[0];
	const folded = new Set(group.slice(1).map((z) => z.id));
	const plotIds: string[] = [];
	for (const zone of group) {
		for (const plotId of zone.plotIds) if (!plotIds.includes(plotId)) plotIds.push(plotId);
	}
	const united: Hydrozone = { ...keeper, plotIds, regimen: longerRegimen(group) };

	return zones.filter((z) => !folded.has(z.id)).map((z) => (z.id === keeper.id ? united : z));
}
