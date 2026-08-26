/**
 * What happens when it breaks: room to work, pipe you can find, and how much
 * of the yard goes off when one thing splits.
 *
 * A plan is not finished when the water lands in the right places. It is
 * finished when somebody can fix it. Three things decide that, and none of
 * them was measured anywhere in this planner before T-023-02:
 *
 * - **Room to work.** Two junctions a hand's width apart cannot both be cut
 *   out and re-made: there is nowhere to get a spade in between them, and a
 *   repair coupling wants pipe either side of it to clamp onto. So no two
 *   junctions on one network stand closer than {@link MIN_JUNCTION_SPACING_M},
 *   which {@link spaceJunctions} enforces where the parts actually exist —
 *   materialization — and {@link validateJunctionSpacing} checks in the same
 *   voice every other validator in this folder speaks: a list of plain
 *   sentences, empty when there is nothing wrong.
 *
 * - **Pipe you can find.** A line that runs down the edge of a path is a line
 *   somebody can find with a probe and a tape in five minutes. A line that
 *   cuts diagonally across a lawn is a line somebody finds with a shovel and
 *   an afternoon. {@link findability} measures which one a run is — the share
 *   of its meters lying within one trench width of a feature edge, which is
 *   the same offset corridor the router already prefers to follow (T-019-01,
 *   freespace.ts `offsetCurve`). It is a REPORT and not a rule: there is no
 *   threshold here, because a yard whose beds are all in the middle cannot
 *   follow edges it has not got.
 *
 * - **Blast radius.** {@link blastRadius} says, for every meter of pipe on the
 *   plan, which valves stop watering if that meter splits. The shape of the
 *   answer is the shape of the plumbing: the mainline is one trunk from the
 *   tap, so a break in its first meters takes the whole yard down, and every
 *   lateral hangs off a valve of its own, so a break in one takes one zone and
 *   no more. The meters at the top — {@link BlastReport.criticalM} — are the ones
 *   worth shortening, and T-022-02's remote valve boxes already shorten them.
 *
 * Everything here READS. Nothing but {@link spaceJunctions} returns a changed
 * thing, and that returns a new system rather than editing the one it was
 * handed.
 *
 * Units follow types.ts: meters, plan-local, y DOWN. Pure and framework-free —
 * no DOM, no `Math.random`; the same plan always reports the same numbers.
 */
import type { DripSystem, Fitting, PipeSegment } from './components';
import { TRENCH_WIDTH_M, offsetCurve } from './freespace';
import { dist, distToRing } from './geometry';
import { isDiggable } from './keep-out';
import { MAINLINE_LABEL } from './manifold';
import { networkPolylines } from './taut';
import type { DripNetwork, IrrigationPlan, Ring, Vec2, Yard } from './types';

// ---------------------------------------------------------------------------
// Room to work
// ---------------------------------------------------------------------------

/**
 * How close two junctions on one network may stand, meters: **0.6**.
 *
 * A shovel's width, and that is exactly the argument. A junction is where a
 * repair happens — a tee weeps at the barb, a cross gets clipped by a fork —
 * and repairing one means opening the ground around it, cutting the fitting
 * out with pipe to spare either side, and clamping a new one in. Two of them
 * inside 0.6 m share one hole, and the second one has no undisturbed pipe left
 * to clamp onto: fixing either means rebuilding both, in a hole you cannot
 * kneel beside.
 *
 * It is deliberately small. This is a floor on servicing, not a spacing
 * policy: nothing here wants junctions spread out, it only wants them not
 * stacked. At 0.6 m the fix is a nudge of a few centimeters down the pipe,
 * which is what {@link spaceJunctions} does and what an installer does without
 * being asked.
 */
export const MIN_JUNCTION_SPACING_M = 0.6;

/** Which fittings are junctions — the ones a repair has to be cut out around. */
const JUNCTION_KINDS = new Set(['tee', 'cross']);

/** How many nudges {@link spaceJunctions} takes before it gives up. Fixed, so it repeats. */
export const JUNCTION_SPACING_ROUNDS = 32;

/** Float slack, meters. */
const EPS_M = 1e-9;

/**
 * A junction on one network: a tee, a cross, or the valve tap-in where a
 * remote box's solenoid is cut into the mainline (T-022-02).
 */
export interface Junction {
	/** The fitting's own id, or the box id for a valve tap-in. */
	id: string;
	at: Vec2;
	kind: 'tee' | 'cross' | 'valve tap-in';
}

/** Every junction a materialized system carries, in the order it emitted them. */
export function junctionsOf(system: DripSystem): Junction[] {
	const out: Junction[] = [];
	for (const fitting of system.fittings) {
		if (!JUNCTION_KINDS.has(fitting.kind)) continue;
		out.push({ id: fitting.id, at: fitting.at, kind: fitting.kind as 'tee' | 'cross' });
	}
	return out;
}

/**
 * Every junction on the MAINLINE: the valve tap-ins where remote boxes are cut
 * into it (manifold.ts `ValveBox.remote`). The mainline is not materialized
 * into a `DripSystem`, so its junctions are read off the manifold itself.
 */
export function mainlineJunctions(plan: IrrigationPlan): Junction[] {
	const out: Junction[] = [];
	for (const box of plan.manifold.boxes) {
		if (!box.remote) continue;
		out.push({ id: box.id, at: box.at, kind: 'valve tap-in' });
	}
	return out;
}

/**
 * What is wrong with one network's junction spacing, in plain sentences —
 * empty where nothing is.
 *
 * Same shape and same voice as `validateNetwork` (wfc.ts) and
 * `validatePressureDomains` (pressure.ts): the check is what the tests trust,
 * and the thing that produces the geometry is never the thing that grades it.
 */
export function junctionSpacingProblems(label: string, junctions: readonly Junction[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < junctions.length; i++) {
		for (let j = i + 1; j < junctions.length; j++) {
			const apart = dist(junctions[i].at, junctions[j].at);
			if (apart >= MIN_JUNCTION_SPACING_M - EPS_M) continue;
			out.push(
				`${label}: the ${junctions[i].kind} ${junctions[i].id} and the ${junctions[j].kind} ` +
					`${junctions[j].id} stand ${apart.toFixed(2)} m apart, inside the ` +
					`${MIN_JUNCTION_SPACING_M} m a repair needs to get a spade between them`
			);
		}
	}
	return out;
}

/** {@link junctionSpacingProblems} for one materialized system. */
export function validateJunctionSpacing(system: DripSystem): string[] {
	return junctionSpacingProblems(system.zoneId, junctionsOf(system));
}

/** {@link junctionSpacingProblems} over a whole plan: every system, and the mainline. */
export function validatePlanJunctionSpacing(
	plan: IrrigationPlan,
	systems: readonly DripSystem[]
): string[] {
	const out: string[] = [];
	for (const system of systems) out.push(...validateJunctionSpacing(system));
	out.push(...junctionSpacingProblems(MAINLINE_LABEL, mainlineJunctions(plan)));
	return out;
}

/** Are these two points the same point, to within float slack? */
const same = (a: Vec2, b: Vec2): boolean =>
	Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;

/**
 * Nudge stacked junctions apart until each has room to be repaired.
 *
 * The move is the one an installer makes without being told: slide the deeper
 * of the two junctions a few centimeters further along the pipe, directly away
 * from the one it is crowding, and let the runs either side of it take up the
 * difference. Every segment that ended on the old point now ends on the new
 * one, so the network stays exactly as connected as it was and the meters
 * change by the centimeters the fitting moved.
 *
 * Three things it will not do:
 * - move a junction onto ground nobody may dig (`isDiggable`, keep-out.ts) —
 *   a fitting has to be reachable to be worth spacing;
 * - move it far enough to swallow one of its own runs, which would put two
 *   fittings on the same point and solve nothing;
 * - go round for ever: {@link JUNCTION_SPACING_ROUNDS} nudges and it stops,
 *   and whatever is left {@link validateJunctionSpacing} says out loud rather
 *   than hiding.
 *
 * Hands back a new system; the one it was given is untouched.
 */
export function spaceJunctions(system: DripSystem, yard: Yard): DripSystem {
	const junctions = junctionsOf(system);
	if (junctions.length < 2) return system;

	const fittings: Fitting[] = system.fittings.map((f) => ({ ...f }));
	const segments: PipeSegment[] = system.segments.map((s) => ({ ...s }));
	const byId = new Map(fittings.map((f) => [f.id, f]));
	let moved = false;

	for (let round = 0; round < JUNCTION_SPACING_ROUNDS; round++) {
		const live = junctionsOf({ ...system, fittings });
		// The tightest pair first, so a nudge always answers the worst complaint.
		let worst: { a: Junction; b: Junction; apart: number } | null = null;
		for (let i = 0; i < live.length; i++) {
			for (let j = i + 1; j < live.length; j++) {
				const apart = dist(live[i].at, live[j].at);
				if (apart >= MIN_JUNCTION_SPACING_M - EPS_M) continue;
				if (!worst || apart < worst.apart) worst = { a: live[i], b: live[j], apart };
			}
		}
		if (!worst) break;

		// The deeper of the two moves: materialization emits junctions in the
		// order water reaches them, so the later id is the downstream one, and
		// moving downstream lengthens the run that already had to get there
		// rather than shortening the one feeding it.
		const deficit = MIN_JUNCTION_SPACING_M - worst.apart + 1e-6;
		// The whole deficit down the pipe, and where that will not go, half of it
		// down each — one fitting slid one way and its neighbour the other, which
		// is the same move made from both ends. A junction with a short run on
		// one side has nowhere to take the whole nudge and refuses it outright;
		// splitting it asks each side for only what it can give, and two
		// half-nudges buy exactly the spacing one whole one would have. Nothing
		// here can ever bring two fittings CLOSER: every move is directly away
		// from the fitting being crowded and every refusal leaves the pair as it
		// was.
		const took =
			nudge(worst.b, worst.a, deficit, byId, segments, yard) ||
			nudge(worst.a, worst.b, deficit, byId, segments, yard) ||
			[
				nudge(worst.b, worst.a, deficit / 2, byId, segments, yard),
				nudge(worst.a, worst.b, deficit / 2, byId, segments, yard)
			].every(Boolean);
		if (!took) break;
		moved = true;
	}

	if (!moved) return system;
	return { ...system, fittings, segments };
}

/**
 * Slide one junction directly away from another by `byM`, carrying every
 * segment end that sits on it. False where the move would land on ground
 * nobody may dig, or would eat a whole run.
 */
function nudge(
	move: Junction,
	from: Junction,
	byM: number,
	byId: Map<string, Fitting>,
	segments: PipeSegment[],
	yard: Yard
): boolean {
	const fitting = byId.get(move.id);
	if (!fitting) return false;
	const dx = move.at[0] - from.at[0];
	const dy = move.at[1] - from.at[1];
	const away = Math.hypot(dx, dy);
	if (!(away > EPS_M)) return false;
	const to: Vec2 = [move.at[0] + (dx / away) * byM, move.at[1] + (dy / away) * byM];
	if (!isDiggable(to, yard)) return false;

	const touched = segments.filter((s) => same(s.from, move.at) || same(s.to, move.at));
	if (touched.length === 0) return false;
	for (const segment of touched) {
		const other = same(segment.from, move.at) ? segment.to : segment.from;
		if (dist(other, to) < byM) return false; // this run would vanish into the joint
	}
	for (const segment of touched) {
		if (same(segment.from, move.at)) segment.from = to;
		if (same(segment.to, move.at)) segment.to = to;
		segment.lengthM = dist(segment.from, segment.to);
	}
	fitting.at = to;
	return true;
}

// ---------------------------------------------------------------------------
// Pipe you can find
// ---------------------------------------------------------------------------

/**
 * How far off a feature edge a run may lie and still count as following it:
 * **one trench width** ({@link TRENCH_WIDTH_M}), measured against the offset
 * corridor the router prefers (freespace.ts `offsetCurve`, one `EDGE_OFFSET_M`
 * outside the boundary).
 *
 * A trench is that wide, so a run inside this band shares ground with the
 * corridor a person would probe along. Wider and "follows the path" would stop
 * meaning anything; narrower and a run laid a hand's width off the corridor,
 * for a reason as small as a keep-out corner, would read as wandering.
 */
export const FINDABLE_OF_EDGE_M = TRENCH_WIDTH_M;

/** How finely a run is read against the feature edges, meters. */
export const FINDABILITY_SAMPLE_M = 0.25;

/** How findable one network's pipe is, and what it follows. */
export interface Findability {
	/** The network: {@link MAINLINE_LABEL}, a station id, or a drip zone id. */
	id: string;
	/** What it lays altogether, meters. */
	totalM: number;
	/** How many of those meters lie within {@link FINDABLE_OF_EDGE_M} of a feature edge. */
	alongM: number;
	/** `alongM / totalM`, 0 where there is nothing laid. */
	fraction: number;
	/** The feature it follows for most of that, where there is one. */
	feature: { plotId: string; name: string; meanOffsetM: number } | null;
}

/** One yard's offset corridors, cut once — this is asked per sample point. */
const CURVE_CACHE = new WeakMap<
	Yard,
	{ plotId: string; name: string; ring: Ring; curve: Ring }[]
>();

function curvesOf(yard: Yard): { plotId: string; name: string; ring: Ring; curve: Ring }[] {
	const seen = CURVE_CACHE.get(yard);
	if (seen) return seen;
	const cut = yard.plots.map((plot) => ({
		plotId: plot.id,
		name: plot.name.toLowerCase(),
		ring: plot.ring,
		curve: offsetCurve(plot.ring)
	}));
	CURVE_CACHE.set(yard, cut);
	return cut;
}

/**
 * How much of a run lies where somebody could find it — its taut meters read
 * against the yard's feature edges, sampled at {@link FINDABILITY_SAMPLE_M}.
 *
 * The feature named is the one taking the most of those meters, and the offset
 * quoted is the mean distance from that feature's own boundary, because "at
 * 0.2 m off the front walk" is what a person paces out. Ties fall to the
 * earlier plot, which is yard order.
 */
export function findability(id: string, lines: readonly Vec2[][], yard: Yard): Findability {
	const curves = curvesOf(yard);
	let totalM = 0;
	let alongM = 0;
	const tally = new Map<string, { name: string; m: number; offsetSum: number }>();
	for (const line of lines) {
		for (let i = 1; i < line.length; i++) {
			const a = line[i - 1];
			const b = line[i];
			const legM = dist(a, b);
			if (!(legM > 0)) continue;
			const pieces = Math.max(1, Math.ceil(legM / FINDABILITY_SAMPLE_M));
			const pieceM = legM / pieces;
			for (let k = 0; k < pieces; k++) {
				const t = (k + 0.5) / pieces;
				const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
				totalM += pieceM;
				let best: (typeof curves)[number] | null = null;
				let bestD = Infinity;
				for (const curve of curves) {
					const d = distToRing(p, curve.curve);
					if (d < bestD - EPS_M) {
						bestD = d;
						best = curve;
					}
				}
				if (!best || bestD > FINDABLE_OF_EDGE_M) continue;
				alongM += pieceM;
				const seen = tally.get(best.plotId) ?? { name: best.name, m: 0, offsetSum: 0 };
				seen.m += pieceM;
				seen.offsetSum += distToRing(p, best.ring) * pieceM;
				tally.set(best.plotId, seen);
			}
		}
	}
	let feature: Findability['feature'] = null;
	let bestM = 0;
	for (const [plotId, seen] of tally) {
		if (seen.m <= bestM + EPS_M) continue;
		bestM = seen.m;
		feature = { plotId, name: seen.name, meanOffsetM: seen.offsetSum / seen.m };
	}
	return { id, totalM, alongM, fraction: totalM > 0 ? alongM / totalM : 0, feature };
}

/** {@link findability} for one solved network. */
export function networkFindability(id: string, net: DripNetwork, yard: Yard): Findability {
	return findability(id, networkPolylines(net), yard);
}

/**
 * Every network on a plan, read for findability: the mainline as one line (it
 * is one run of pipe however many legs it was dug in), then each sprinkler
 * station, then each drip zone — plan order throughout.
 */
export function planFindability(plan: IrrigationPlan): Findability[] {
	const out: Findability[] = [];
	const mainLines: Vec2[][] = [];
	for (const run of plan.manifold.runs) {
		if (run.net) mainLines.push(...networkPolylines(run.net));
	}
	if (mainLines.length > 0) out.push(findability(MAINLINE_LABEL, mainLines, plan.yard));
	for (const lateral of plan.laterals) {
		if (lateral.net) out.push(networkFindability(lateral.stationId, lateral.net, plan.yard));
	}
	for (const net of plan.dripNets) out.push(networkFindability(net.zoneId, net, plan.yard));
	return out;
}

/** How findable a run is, in installer words. */
export function findabilityNote(f: Findability): string {
	if (f.totalM <= 0) return `${f.id} lays nothing to find`;
	if (!f.feature || f.alongM <= 0)
		return (
			`${f.id} follows nothing — none of its ${f.totalM.toFixed(1)} m runs within ` +
			`${FINDABLE_OF_EDGE_M} m of a bed, path or wall, so finding it means finding the plan`
		);
	return (
		`${f.id} follows the ${f.feature.name} at ${f.feature.meanOffsetM.toFixed(1)} m for ` +
		`${Math.round(f.fraction * 100)}% of its run`
	);
}

// ---------------------------------------------------------------------------
// Blast radius
// ---------------------------------------------------------------------------

/** One piece of pipe, and what stops watering when it splits. */
export interface SegmentBlast {
	/** The network it belongs to: {@link MAINLINE_LABEL}, a station id, a drip zone id. */
	networkId: string;
	from: Vec2;
	to: Vec2;
	lengthM: number;
	/**
	 * How far along the mainline TRUNK this piece starts, meters — set on trunk
	 * pipe and nowhere else, so "the first 4.2 m" is a thing that can be said.
	 */
	alongM?: number;
	/**
	 * True where this piece is the BRANCH out to a remote valve box rather than
	 * the trunk itself (manifold.ts `MainlineRun.spur`). It is mainline in every
	 * way that matters, but it does not extend the line, so anything reading
	 * "how far along the main is this?" has to walk the trunk alone.
	 */
	spur?: boolean;
	/** The stations that stop, ascending by id. */
	stationIds: string[];
	/** The zones those stations water, ascending, each named once. */
	zoneIds: string[];
}

/** What one plan's plumbing costs when it breaks, piece by piece. */
export interface BlastReport {
	segments: SegmentBlast[];
	/** Every station on the plan, ascending by id. */
	stationIds: string[];
	/**
	 * The CRITICAL METERS: pipe whose break stops every station on the plan —
	 * the mainline from the tap to the first thing that branches off it.
	 * Shorter is better, and T-022-02's remote valve boxes are what shorten it.
	 */
	criticalM: number;
	/** The most zones any one piece of NON-mainline pipe takes down. */
	worstLateralZones: number;
}

/** A network's polylines as straight pieces, in the order they are laid. */
function piecesOf(net: DripNetwork): { from: Vec2; to: Vec2; lengthM: number }[] {
	const out: { from: Vec2; to: Vec2; lengthM: number }[] = [];
	for (const line of networkPolylines(net)) {
		for (let i = 1; i < line.length; i++)
			out.push({ from: line[i - 1], to: line[i], lengthM: dist(line[i - 1], line[i]) });
	}
	return out;
}

const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

/**
 * For every piece of pipe on a plan, which valves stop watering if it breaks.
 *
 * The answer follows the plumbing and nothing else:
 *
 * - **The mainline is one trunk.** Everything downstream of a break on it goes
 *   off — every box further along, and every remote box teed in past that
 *   point. So a break in its first meters takes the whole yard, which is what
 *   {@link BlastReport.criticalM} counts.
 * - **A spur is one box's.** The leg out to a remote valve box (T-022-02)
 *   feeds that box and nothing else.
 * - **A lateral or a drip run is one valve's.** It hangs downstream of its own
 *   solenoid, so however badly it breaks it takes its own station's zone and
 *   no other. That is not an assumption — it is what having a valve per
 *   station means, and the tests assert it rather than trusting it.
 */
export function blastRadius(plan: IrrigationPlan): BlastReport {
	const stations = plan.stations ?? [];
	const stationIds = sorted(stations.map((s) => s.id));
	const zoneOf = new Map(stations.map((s) => [s.id, s.zoneId]));
	const zonesFor = (ids: readonly string[]): string[] =>
		sorted(ids.map((id) => zoneOf.get(id)).filter((z): z is string => z !== undefined));

	const boxOfStation = new Map<string, string>();
	for (const box of plan.manifold.boxes)
		for (const id of box.stationIds) boxOfStation.set(id, box.id);

	// The trunk, leg by leg in the order the water takes them, and how far along
	// it each box stands. A remote box hangs off a tee at `tapInAtM` less the
	// spur that reaches it, which is where the trunk is actually cut.
	const trunk = plan.manifold.runs.filter((run) => !run.spur && run.net);
	const spurs = plan.manifold.runs.filter((run) => run.spur && run.net);
	const boxAlongM = new Map<string, number>();
	let walked = 0;
	for (const run of trunk) {
		walked += run.lengthM;
		boxAlongM.set(run.toId, walked);
	}
	for (const run of spurs) {
		const box = plan.manifold.boxes.find((b) => b.id === run.toId);
		const teeAtM = Math.max(0, (box?.tapInAtM ?? run.lengthM) - run.lengthM);
		boxAlongM.set(run.toId, teeAtM);
	}

	/** The stations a break `atM` along the trunk takes down. */
	const downstreamOf = (atM: number): string[] =>
		stations
			.filter((s) => {
				const box = boxOfStation.get(s.id);
				if (box === undefined) return true; // a valve nothing places is fed off the trunk
				return (boxAlongM.get(box) ?? 0) >= atM - EPS_M;
			})
			.map((s) => s.id);

	const segments: SegmentBlast[] = [];
	let criticalM = 0;

	let alongM = 0;
	for (const run of trunk) {
		for (const piece of piecesOf(run.net!)) {
			const ids = sorted(downstreamOf(alongM));
			segments.push({
				networkId: MAINLINE_LABEL,
				...piece,
				alongM,
				stationIds: ids,
				zoneIds: zonesFor(ids)
			});
			if (ids.length === stationIds.length && stationIds.length > 0) criticalM += piece.lengthM;
			alongM += piece.lengthM;
		}
	}
	for (const run of spurs) {
		const box = plan.manifold.boxes.find((b) => b.id === run.toId);
		const ids = sorted(box?.stationIds ?? []);
		for (const piece of piecesOf(run.net!))
			segments.push({
				networkId: MAINLINE_LABEL,
				...piece,
				alongM: boxAlongM.get(run.toId) ?? 0,
				spur: true,
				stationIds: ids,
				zoneIds: zonesFor(ids)
			});
	}

	let worstLateralZones = 0;
	for (const lateral of plan.laterals) {
		if (!lateral.net) continue;
		const ids = [lateral.stationId];
		const zoneIds = zonesFor(ids);
		worstLateralZones = Math.max(worstLateralZones, zoneIds.length || 1);
		for (const piece of piecesOf(lateral.net))
			segments.push({ networkId: lateral.stationId, ...piece, stationIds: ids, zoneIds });
	}
	for (const net of plan.dripNets) {
		const ids = sorted(stations.filter((s) => s.zoneId === net.zoneId).map((s) => s.id));
		const zoneIds = ids.length > 0 ? zonesFor(ids) : [net.zoneId];
		worstLateralZones = Math.max(worstLateralZones, zoneIds.length);
		for (const piece of piecesOf(net))
			segments.push({ networkId: net.zoneId, ...piece, stationIds: ids, zoneIds });
	}

	return { segments, stationIds, criticalM, worstLateralZones };
}

/** One island's blast radius, and which island it is. */
export interface IslandBlast {
	/** `island-1`, `island-2` (islands.ts), or `MAINLINE_LABEL`'s yard when there is one system. */
	islandId: string;
	/** Null where the island has planting and no tap — there is no pipe to break. */
	report: BlastReport | null;
}

/**
 * The blast radius PER ISLAND, which on a partitioned lot is the only honest
 * way to ask it.
 *
 * {@link BlastReport.criticalM} counts pipe whose break stops every station on
 * the plan it was given. Hand it a two-island yard whole and the answer is
 * zero meters — not because the plumbing is resilient but because no one pipe
 * was ever going to stop both bibs, which tells a person nothing they can act
 * on. Asked of each island alone it says the true thing: how much of THIS
 * patch's main takes THIS patch down.
 *
 * A yard with one system comes back as one entry, so a caller need not know
 * which kind of yard it is holding.
 */
export function blastRadiusByIsland(plan: IrrigationPlan): IslandBlast[] {
	if (!plan.systems) return [{ islandId: 'island-1', report: blastRadius(plan) }];
	return plan.systems.map((system) => ({
		islandId: system.islandId,
		report: system.plan ? blastRadius(system.plan) : null
	}));
}

/**
 * Every island's blast radius in one sentence each, prefixed by which patch it
 * is about. One island returns the plain line and no prefix.
 */
export function blastRadiusLines(plan: IrrigationPlan): string[] {
	const byIsland = blastRadiusByIsland(plan);
	if (byIsland.length === 1) return [blastRadiusLine(byIsland[0].report ?? emptyBlast())];
	return byIsland.map(({ islandId, report }) =>
		report === null
			? `${islandId}: no water reaches this patch, so there is no pipe on it to break.`
			: `${islandId}: ${blastRadiusLine(report)}`
	);
}

/** The report of a system that was never built. */
function emptyBlast(): BlastReport {
	return { segments: [], stationIds: [], criticalM: 0, worstLateralZones: 0 };
}

/**
 * The blast radius in one sentence a person reads — the line the walk-through
 * gains per plan.
 *
 * "A break in the first 4.2 m of mainline takes the whole yard down; past the
 * first valve box, one zone at most."
 */
export function blastRadiusLine(report: BlastReport): string {
	if (report.segments.length === 0)
		return 'There is no pipe on this plan yet, so nothing to break.';
	const worst =
		report.worstLateralZones === 1
			? 'one zone at most'
			: `${report.worstLateralZones} zones at most`;
	if (report.criticalM <= 0)
		return (
			`No single meter of pipe takes the whole yard down — every break past the tap stops ` +
			`${worst}.`
		);
	return (
		`A break in the first ${report.criticalM.toFixed(1)} m of mainline takes the whole yard ` +
		`down; past the first valve box, ${worst}.`
	);
}
