/**
 * The orchestrator: yard + zones in, full irrigation plan out.
 *
 * Sprinkler zones get head-to-head lattices. Everything that is SUPPLY — the
 * mainline out to the valve boxes, each station's laterals, and a drip spine
 * running out to scattered plants — is routed deterministically (T-013-02):
 * refined Steiner from steiner.ts, because a supply run's terminals are fixed
 * and there is no layout to discover. What banded WFC would have laid instead
 * is priced once per run and written into that run's notes, information only.
 *
 * The banded-WFC solver keeps the job it is genuinely for: laying the dense
 * emitter FIELD inside a bed, where the serpentine dripline's shape is the
 * whole question and is worth sampling for. A drip zone holding a bed is an
 * emitter field; a drip zone that is only tree wells is a supply spine with
 * bubblers on the end of it, and routes like one.
 *
 * Everything then flows through the one water analysis.
 *
 * The yard is dug in ONE sequence, not network by network in isolation
 * (T-011-03): the mainline first, then the sprinkler valves thirstiest first,
 * then the drip zones — and every run after the first is handed the ground its
 * predecessors opened (trenches.ts) so it can share a trench instead of
 * digging its own a cell away.
 */
import type { DripNetwork, Hydrozone, IrrigationPlan, SprinklerLayout, Yard } from './types';
import type { PortalGate } from './portals';
import type { DripInput } from './wfc';
import { layoutSprinklerZone } from './heads';
import { buildDripInput, pricesFor, scoreFor, scoreTerms, solveDrip } from './wfc';
import type { SupplyRouter } from './steiner';
import { improveSteiner, routeSteiner, routeSupply } from './steiner';
import { routeHeaderStrips } from './strips';
import { analyze } from './analysis';
import { buildStations } from './stations';
import { lateralStations, routeLaterals } from './laterals';
import { planManifold, trenchGrid } from './manifold';
import { openGround, openGroundMask, recordTrench } from './trenches';
import { crossesOnce, planPortals, withoutGate, zoneAreas } from './portals';
import { effectiveSupplyLpm } from './supply';

export interface PlanOptions {
	/** Seed for the drip solver; new seed = new layout ("reshuffle"). */
	seed?: number;
	/**
	 * Which router lays the yard's SUPPLY runs — the mainline, the station
	 * laterals, and any drip spine (default `steiner`).
	 *
	 * Nothing shipping ever sets this. It exists so a test can dig the same
	 * yard WFC-primary, the way the planner did before T-013-02, and measure
	 * the two against each other. The in-bed emitter fields are unaffected:
	 * those are the solver's own job either way.
	 */
	router?: SupplyRouter;
	/**
	 * Whether every supply run is held to ONE way into each piece of the ground
	 * its zone waters (portals.ts, default true — the shipping behavior).
	 *
	 * Only a test standing up the pre-T-016-01 control, where a run crossed onto
	 * the grass wherever the search liked, has any business turning this off.
	 */
	portals?: boolean;
	/**
	 * Whether every station's run has its feed point chosen for the pressure it
	 * saves (feed-choice.ts, default true — the shipping behavior).
	 *
	 * Only a test standing up the pre-T-016-02 control, where a run was fed
	 * wherever the shortest approach happened to land, has any business turning
	 * this off.
	 */
	feedPoint?: boolean;
}

/** What a drip zone's in-bed dripline is made of — the ½″ lateral. */
const DRIP_PIPE_CLASS = 'lateral-13mm';

/**
 * Whether a drip zone's emitters ARE the planting — a bed's in-bed lattice,
 * raised or at grade — rather than a handful of points a spine runs out to.
 *
 * A bed is watered by a field of dripline laid across the whole of it, and the
 * shape of that field is what the banded-WFC solver is for. A zone of tree
 * wells is the other thing: a few fixed terminals with bubblers on them, which
 * is a supply run wearing a drip zone's name.
 */
function isEmitterField(zone: Hydrozone, yard: Yard): boolean {
	return yard.plots.some((plot) => plot.kind === 'bed' && zone.plotIds.includes(plot.id));
}

export function buildPlan(yard: Yard, zones: Hydrozone[], opts: PlanOptions = {}): IrrigationPlan {
	const sprinklers: SprinklerLayout[] = [];
	const dripZones: Hydrozone[] = [];
	for (const zone of zones) {
		if (zone.plotIds.length === 0) continue;
		if (zone.method === 'drip') dripZones.push(zone);
		else sprinklers.push(layoutSprinklerZone(zone, yard));
	}

	// The drip zones are routed LAST, because a drip line should be the one
	// following corridors rather than the one choosing them. But the valves
	// have to be cut and boxed before anything can be routed at all, and a drip
	// zone's valves are cut off its own network — so the drip zones are solved
	// once here, cold, purely to answer "how many valves, and where". Those
	// first networks are thrown away below unless the sharing pass would change
	// the valve cut, which nothing downstream would survive.
	const coldDrip: DripNetwork[] = [];
	for (const zone of dripZones) {
		const net = routeDripZone(zone, yard, buildDripInput(zone, yard, { seed: opts.seed }), opts);
		if (net) coldDrip.push(net);
		// An unsolvable zone simply produces no network; analyze() notes that it waters nothing.
	}

	// Laterals need to know which heads share a valve, so the stations are cut
	// here and routed here. They are cheap and fully determined by the layout —
	// a caller that wants the stations themselves calls buildStations and gets
	// the same answer.
	const stations = buildStations(sprinklers, coldDrip, effectiveSupplyLpm(yard), opts.seed ?? 1);

	// One record of open ground for the whole yard, on the trench raster, filled
	// in the order the trencher would actually work.
	const ground = openGround(trenchGrid(yard));

	// The manifold comes before the laterals, not after: a station's run opens
	// at the valve box its own solenoid sits in, so the boxes have to be placed
	// and the mainline routed before there is anywhere for a lateral to start.
	const manifold = planManifold(stations, sprinklers, coldDrip, yard, {
		seed: opts.seed,
		openGround: ground,
		...(opts.router ? { router: opts.router } : {})
	});
	const laterals = routeLaterals(lateralStations(stations, sprinklers), yard, {
		seed: opts.seed,
		manifold,
		openGround: ground,
		zones,
		...(opts.portals === false ? { portals: false } : {}),
		...(opts.feedPoint === false ? { feedPoint: false } : {}),
		...(opts.router ? { router: opts.router } : {})
	});

	// Now the drip, over ground the pipe crews have already opened.
	const dripNets: DripNetwork[] = [];
	for (const zone of dripZones) {
		const input = buildDripInput(zone, yard, { seed: opts.seed });
		input.openGround = openGroundMask(ground, input.grid);
		const net = routeDripZone(zone, yard, input, opts);
		if (net) {
			recordTrench(ground, `the ${zone.id} drip line`, net);
			dripNets.push(net);
		}
	}

	// The valves were cut off the cold networks and the boxes placed for those
	// valves. If routing over shared ground moved the cut — a different number
	// of drip valves, or different names — the manifold in hand is a manifold
	// for valves that no longer exist, and the honest answer is to ship the
	// cold networks instead. The sharing is worth having; it is not worth a
	// plan whose parts disagree with each other.
	const shipped = sameValveCut(sprinklers, coldDrip, dripNets, yard, opts) ? dripNets : coldDrip;

	const report = analyze(yard, zones, sprinklers, shipped);
	return { yard, zones, sprinklers, dripNets: shipped, laterals, manifold, report };
}

/**
 * Lay one drip zone: best-of-three for an emitter field, the deterministic
 * router for a spine.
 *
 * Either way the network comes back saying which router laid it and how much
 * tubing that took, so a person reading the plan never has to guess.
 */
function routeDripZone(
	zone: Hydrozone,
	yard: Yard,
	input: DripInput,
	opts: PlanOptions
): DripNetwork | null {
	// One way in (T-016-01): a drip zone's supply crosses onto the ground it
	// waters once, at a cell chosen before anything is routed.
	const areas = zoneAreas(input.grid, input.passable, yard, zone.plotIds);
	const gate = areas.count > 0 && opts.portals !== false ? planPortals(input, areas) : null;
	if (gate) input.portals = gate;

	if (!isEmitterField(zone, yard)) {
		const spine = (i: DripInput): DripNetwork | null =>
			routeSupply(i, {
				tubing: `${DRIP_PIPE_CLASS} drip spine`,
				...(opts.router ? { router: opts.router } : {})
			});
		// routeSupply reads the gate off the input and decides for itself whether
		// this spine has to be held to it.
		return spine(input);
	}
	const best = routeEmitterField(input, gate);
	if (!best) return null;
	if (gate && crossesOnce(best.net, gate)) best.net.notes.push(...gate.notes);
	best.net.notes.push(
		`router: ${best.name} — ${best.net.tubingM.toFixed(2)} m of ${DRIP_PIPE_CLASS} dripline. ` +
			`This zone's emitters are the bed itself, so the shape of the field is the question, and ` +
			`three routers answer it before one ships.`
	);
	return best.net;
}

/**
 * The three layouts a bed can have, priced, and the cheapest one shipped.
 *
 * A bed is the one place in this codebase where the shape is genuinely open,
 * so it is the one place worth asking more than once. Header-and-strips
 * (strips.ts) generates the layout a person would lay. Banded WFC (wfc.ts)
 * samples the space and keeps its own best. Refined Steiner (steiner.ts)
 * optimizes cell by cell from a greedy tree. They answer differently, and
 * which one is cheapest to install is not something to guess at in advance —
 * so all three run and {@link scoreFor} settles it.
 *
 * Ties go to the first-named, which is header-and-strips: when two layouts
 * cost the same, the one a person can walk down and count is the better plan.
 * Every candidate's score is written into the shipped network's notes, so a
 * reader can see what it beat and by how much.
 */
function routeEmitterField(
	input: DripInput,
	gate: PortalGate | null
): { name: string; net: DripNetwork } | null {
	// Every candidate is laid FREE — none of the three is asked to route around
	// a portal it was never going to use — and then held to the rule after the
	// fact: a layout that walks into the bed twice is not on the shortlist. The
	// deterministic router is the one that can be TOLD where to cross, so where
	// the free three all walk in twice it lays a fourth candidate under the
	// gate. If even that empties the shortlist, the rule gives way rather than
	// the bed going unwatered.
	const free = withoutGate(input);
	const greedy = routeSteiner(free);
	const candidates: Array<{ name: string; net: DripNetwork | null }> = [
		{ name: 'header-and-strips', net: routeHeaderStrips(free) },
		{ name: 'banded WFC', net: solveDrip(free) },
		{ name: 'refined Steiner', net: greedy ? improveSteiner(greedy, free) : null }
	];

	const obeys = (net: DripNetwork): boolean => !gate || crossesOnce(net, gate);
	let eligible = candidates.filter((c) => c.net && obeys(c.net));
	if (gate && eligible.length === 0) {
		const gatedGreedy = routeSteiner(input);
		const gated = gatedGreedy ? improveSteiner(gatedGreedy, input) : null;
		if (gated) {
			candidates.push({ name: 'refined Steiner, one way in', net: gated });
			eligible = [candidates[candidates.length - 1]];
		}
	}
	const shortlist = eligible.length > 0 ? eligible : candidates;

	let best: { name: string; net: DripNetwork } | null = null;
	let bestScore = Infinity;
	const priced: string[] = [];
	for (const c of shortlist) {
		if (!c.net) {
			priced.push(`${c.name} refused the zone`);
			continue;
		}
		const score = scoreFor(input, c.net);
		priced.push(`${c.name} ${score.toFixed(2)}`);
		if (score < bestScore - 1e-9) {
			best = { name: c.name, net: c.net };
			bestScore = score;
		}
	}
	if (!best) return null;

	best.net.notes.push(
		`in-bed candidates: ${priced.join(', ')} — ${best.name} ships at ${bestScore.toFixed(2)} ` +
			`(${scoreTerms(pricesFor(input))})`
	);
	return best;
}

/** Whether two sets of drip networks cut the same valves, by id and in order. */
function sameValveCut(
	sprinklers: readonly SprinklerLayout[],
	cold: readonly DripNetwork[],
	shared: readonly DripNetwork[],
	yard: Yard,
	opts: PlanOptions
): boolean {
	if (cold.length !== shared.length) return false;
	const ids = (nets: readonly DripNetwork[]): string =>
		buildStations([...sprinklers], [...nets], effectiveSupplyLpm(yard), opts.seed ?? 1)
			.map((station) => station.id)
			.join(' ');
	return ids(cold) === ids(shared);
}
