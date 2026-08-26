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
import type {
	DripNetwork,
	Hydrozone,
	IrrigationPlan,
	IslandSystem,
	SprinklerLayout,
	Tap,
	Vec2,
	Yard
} from './types';
import type { PortalGate } from './portals';
import type { DripInput } from './wfc';
import { layoutSprinklerZone } from './heads';
import { buildDripInput, pricesFor, scoreFor, scoreTerms, solveDrip } from './wfc';
import type { SupplyRouter } from './steiner';
import { improveSteiner, routeSteiner, routeSupply } from './steiner';
import { routeHeaderStrips } from './strips';
import { inputBehind, routeWanderingLine, wanderingInputFor } from './wandering';
import { analyze } from './analysis';
import type { Station } from './stations';
import { buildStations } from './stations';
import type { LateralNetwork } from './laterals';
import { LATERAL_PIPE_CLASS, buildLateralInput, lateralStations, routeLaterals } from './laterals';
import type { Remediation } from './remediate';
import { remediateDrip, remediateLateral } from './remediate';
import type { Manifold } from './manifold';
import { planManifold, trenchGrid } from './manifold';
import { yardGrainField } from './grain';
import { rectRing } from './geometry';
import type { OpenGround } from './trenches';
import { openGround, openGroundMask, recordTrench } from './trenches';
import { crossesOnce, planPortals, withoutGate, zoneAreas } from './portals';
import type { OriginChoice } from './tap-in';
import { applyOrigin, chooseOrigin, tapIntoMainline } from './tap-in';
import { effectiveSupplyLpm, tapPressureKPa, yardAtTap, yardTaps } from './supply';
import type { Island, IslandMap } from './islands';
import { assertIslandBound, islandsOf, noWaterNote, portionsOn } from './islands';
import { hoseRunFor, hoseZoneFor, planHoseZones } from './hose';
import { LPH_PER_LPM } from './hydraulic-flow';
import type { Profiler } from './profile';
import { NOOP_PROFILER } from './profile';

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
	 * What a meter of PRESSURIZED pipe inside a tree's risk disk costs this
	 * plan, as a multiple of the same meter on ordinary ground (risk.ts).
	 * Default `RISK_COST_FACTOR`, and that is the shipping behavior — the
	 * mainline and the sprinkler laterals sweep round a trunk where sweeping
	 * round is short and go under it, knowingly and in the notes, where it is
	 * not. Drip is exempt whatever this says: it lies on the bed.
	 *
	 * Only a test standing up the pre-T-023-02 control has any business setting
	 * it to 1. Routing only: no hard rule and no validator reads it.
	 */
	riskFactor?: number;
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
	/**
	 * Whether each drip zone's supply is allowed to open from a tee cut into
	 * the mainline out where its planting is, rather than always from the
	 * manifold by the tap (tap-in.ts, default true — the shipping behavior).
	 *
	 * Only a test standing up the pre-T-022-02 control, where every drip run
	 * started at the headworks however far the bed was, has any business
	 * turning this off.
	 */
	tapIn?: boolean;
	/**
	 * Where the planner's time goes (profile.ts). Hand one in and every stage
	 * below names itself: the heads, each zone's routing, the ladder's rungs,
	 * the parts, the audit and the water report. Default {@link NOOP_PROFILER},
	 * which measures nothing and costs nothing — and either way the plan that
	 * comes back is the same plan, because nothing here reads a clock to
	 * decide anything.
	 */
	profiler?: Profiler;
}

/** What a drip zone's in-bed dripline is made of — the ½″ lateral. */
const DRIP_PIPE_CLASS = 'lateral-13mm';

/**
 * How many times the yard is laid, audited and remediated before the ladder
 * gives up and refuses what is left: **6**.
 *
 * Only rung 3 costs a pass — re-feeding and upsizing are settled inside the
 * pass that found the fault. So this is a cap on how many times a zone's valves
 * may be cut, and every cut costs one full re-lay of the yard, which is why
 * there is a cap at all. A yard still starving after five cuts is not a yard a
 * bigger budget fixes; it is a yard that needs a second supply line, which is
 * what the refusal note says.
 */
export const REMEDIATION_PASSES = 6;

/**
 * This zone's valve cut with one station replaced by the two halves the ladder
 * cut it into — the shape stations.ts reads back as {@link StationSplits}.
 */
function valveCutFor(
	stations: readonly Station[],
	stationId: string,
	halves: readonly string[][]
): string[][] {
	const cut: string[][] = [];
	for (const station of stations) {
		if (station.zoneId !== stations.find((s) => s.id === stationId)?.zoneId) continue;
		if (station.id === stationId) cut.push(...halves.map((half) => [...half]));
		else cut.push([...(station.headIds ?? [])]);
	}
	return cut;
}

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

/**
 * A plain-English name per zone for span names — "fence bed", not "z-bed".
 *
 * Two zones that answer to the same name would share one span node and add
 * their time together, which is a lie about both, so a repeated name carries
 * its zone id along to keep them apart.
 */
function zoneLabels(zones: readonly Hydrozone[]): (zone: Hydrozone) => string {
	const seen = new Map<string, number>();
	for (const zone of zones) {
		const name = plainName(zone);
		seen.set(name, (seen.get(name) ?? 0) + 1);
	}
	return (zone: Hydrozone): string => {
		const name = plainName(zone);
		return (seen.get(name) ?? 0) > 1 ? `${name} (${zone.id})` : name;
	};
}

/** The zone's own name, lowercased at the front the way a sentence reads. */
function plainName(zone: Hydrozone): string {
	const name = zone.name.trim() || zone.id;
	return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * A part of the plan that has settled, handed out at the seam where it did.
 *
 * Every one of these is a WHOLE snapshot of the thing it names — every head in
 * the yard, every run of pipe — never a zone halfway through being routed. A
 * caller painting these as they arrive can hang them straight on the screen.
 */
export type PlanCommit =
	| { kind: 'heads'; sprinklers: SprinklerLayout[] }
	| { kind: 'pipes'; stations: Station[]; manifold: Manifold; laterals: LateralNetwork[] }
	| {
			kind: 'drip';
			dripNets: DripNetwork[];
			/**
			 * The manifold again, because the drip is what finishes it: a zone
			 * that tees into the mainline puts a box in the ground out where its
			 * planting is, and until every drip zone has chosen its origin the
			 * boxes shipped with `pipes` are only the ones by the tap (T-022-02).
			 */
			manifold: Manifold;
	  }
	| { kind: 'report'; plan: IrrigationPlan };

/** One seam in the run of the planner, where a caller may take the thread back. */
export interface PlanStep {
	/** The stage that just closed, by the name `profile.ts` gives it. */
	span: string;
	/** What settled here, or null when the seam only marks a place to breathe. */
	commit: PlanCommit | null;
}

/**
 * The whole plan, laid out as it always was, but stopping at every stage
 * boundary so a caller can do something between them.
 *
 * This is `buildPlan`'s body verbatim, with `yield` written into the seams the
 * profiler already names — so the two cannot drift and the chunked plan IS the
 * one-shot plan. Nothing here is async, nothing here reads a clock, and
 * nothing here decides anything off the yields: drain it in a `while` loop and
 * you have `buildPlan` back exactly (which is what `buildPlan` does).
 *
 * The seams that carry a {@link PlanCommit} are the ones worth painting; the
 * rest are per-zone breathing room, so a yard of eight zones does not hold the
 * main thread for the whole of its routing.
 */
export function* planSteps(
	yard: Yard,
	zones: Hydrozone[],
	opts: PlanOptions = {}
): Generator<PlanStep, IrrigationPlan> {
	const profiler = opts.profiler ?? NOOP_PROFILER;
	const label = zoneLabels(zones);
	// Find the grain before anything is laid (grain.ts). Found once here, inside
	// the span tree so what it costs is on the record, and memoized per yard —
	// every free space cut below and every bed input built reads this same
	// field rather than computing its own (T-021-02).
	const endGrain = profiler.start('find the grain');
	yardGrainField(yard);
	endGrain();
	const sprinklers: SprinklerLayout[] = [];
	const dripZones: Hydrozone[] = [];
	for (const zone of zones) {
		if (zone.plotIds.length === 0) continue;
		if (zone.method === 'drip') dripZones.push(zone);
		else {
			const end = profiler.start(`lay heads: ${label(zone)}`);
			sprinklers.push(layoutSprinklerZone(zone, yard));
			end();
			yield { span: `lay heads: ${label(zone)}`, commit: null };
		}
	}
	yield { span: 'the heads', commit: { kind: 'heads', sprinklers: [...sprinklers] } };

	// The drip zones are routed LAST, because a drip line should be the one
	// following corridors rather than the one choosing them. But the valves
	// have to be cut and boxed before anything can be routed at all, and a drip
	// zone's valves are cut off its own network — so the drip zones are solved
	// once here, cold, purely to answer "how many valves, and where". Those
	// first networks are thrown away below unless the sharing pass would change
	// the valve cut, which nothing downstream would survive.
	const coldDrip: DripNetwork[] = [];
	const coldFixes: Remediation[] = [];
	for (const zone of dripZones) {
		const end = profiler.start(`route, first look: ${label(zone)}`);
		const net = routeDripZone(
			zone,
			yard,
			buildDripInput(zone, yard, { seed: opts.seed }),
			opts,
			// Cold: nothing has been dug yet at first look, and this network is
			// thrown away below unless the valve cut moves. An empty record says
			// exactly that, and keeps the first look on the price list it has
			// always been on.
			openGround(trenchGrid(yard)),
			coldFixes,
			profiler
		);
		end();
		if (net) coldDrip.push(net);
		// An unsolvable zone simply produces no network; analyze() notes that it waters nothing.
		yield { span: `route, first look: ${label(zone)}`, commit: null };
	}

	// Route, audit, remediate, repeat (T-016-03). Every pass cuts the stations,
	// places the valves, routes the mainline and lays the laterals; then every
	// run is audited and, where it fails, walked up the ladder in remediate.ts.
	// Rungs 1 and 2 fix a run in place and the pass keeps its answer. Rung 3
	// cuts a valve in two, which moves a valve box and therefore the mainline —
	// so that answer is a CUT, and the whole yard is laid again around it.
	const inletKPa = tapPressureKPa(yard);
	const lateralOpts = {
		seed: opts.seed,
		zones,
		...(opts.portals === false ? { portals: false } : {}),
		...(opts.feedPoint === false ? { feedPoint: false } : {}),
		...(opts.router ? { router: opts.router } : {}),
		...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute }),
		...(opts.riskFactor === undefined ? {} : { riskFactor: opts.riskFactor })
	};
	let splits: Map<string, string[][]> = new Map();
	// Written by every pass and read after the last one. The loop below always
	// runs at least once, which is what the definite-assignment marks say.
	let stations!: Station[];
	let ground!: OpenGround;
	let manifold!: Manifold;
	let laterals!: LateralNetwork[];
	// Every rung the ladder actually climbed, over every pass — a station that
	// passed its audit leaves nothing behind, and a station that was split
	// leaves the split and then whatever its two halves needed next pass.
	const remediations: Remediation[] = [];
	for (let pass = 0; ; pass++) {
		// One record of open ground for the whole yard, on the trench raster,
		// filled in the order the trencher would actually work. A fresh one per
		// pass: a pass that re-cuts a valve digs a different yard.
		ground = openGround(trenchGrid(yard));

		// Laterals need to know which heads share a valve, so the stations are
		// cut here and routed here. They are cheap and fully determined by the
		// layout, plus whatever the ladder has already decided about this zone's
		// valves — a caller that wants the stations themselves reads
		// `IrrigationPlan.stations` rather than cutting its own.
		const endCut = profiler.start('cut the valves');
		stations = buildStations(sprinklers, coldDrip, effectiveSupplyLpm(yard), opts.seed ?? 1, {
			splits
		});
		endCut();

		// The manifold comes before the laterals, not after: a station's run
		// opens at the valve box its own solenoid sits in, so the boxes have to
		// be placed and the mainline routed before there is anywhere for a
		// lateral to start.
		const endManifold = profiler.start('place the boxes and route the mainline');
		manifold = planManifold(stations, sprinklers, coldDrip, yard, {
			seed: opts.seed,
			openGround: ground,
			...(opts.router ? { router: opts.router } : {}),
			...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute }),
			...(opts.riskFactor === undefined ? {} : { riskFactor: opts.riskFactor })
		});
		endManifold();
		const resolved = lateralStations(stations, sprinklers);
		const endLaterals = profiler.start('lay the laterals');
		laterals = routeLaterals(resolved, yard, { ...lateralOpts, manifold, openGround: ground });
		endLaterals();
		yield { span: 'lay the laterals', commit: null };

		const canSplit = pass + 1 < REMEDIATION_PASSES;
		const next = new Map(splits);
		let cutAValve = false;
		for (let k = 0; k < laterals.length; k++) {
			const lateral = laterals[k];
			const endLadder = profiler.start(`walk the ladder: ${lateral.stationId}`);
			const fix = remediateLateral(lateral, yard, {
				input: buildLateralInput(resolved[k], yard, {
					...lateralOpts,
					manifold,
					openGround: ground
				}),
				inletKPa,
				route: {
					tubing: LATERAL_PIPE_CLASS,
					// The ladder re-lays a run, so it plans against the same opened
					// ground the first attempt did (T-026-03).
					trenchLines: ground.lines,
					...(opts.router ? { router: opts.router } : {})
				},
				canSplit,
				pass,
				profiler
			});
			endLadder();
			yield { span: `walk the ladder: ${lateral.stationId}`, commit: null };
			if (fix.rung !== 'as-laid') remediations.push(fix);
			if (fix.splitInto) {
				next.set(lateral.zoneId, valveCutFor(stations, lateral.stationId, fix.splitInto));
				cutAValve = true;
				continue;
			}
			laterals[k] = { ...lateral, net: fix.net, notes: [...lateral.notes, ...fix.notes] };
		}
		if (!cutAValve) break;
		splits = next;
	}
	yield {
		span: 'the pipes',
		commit: {
			kind: 'pipes',
			stations: [...stations],
			manifold,
			laterals: [...laterals]
		}
	};

	// Now the drip, over ground the pipe crews have already opened.
	const dripNets: DripNetwork[] = [];
	const sharedFixes: Remediation[] = [];
	// The manifold as the sprinkler crews left it — every valve in a box by the
	// tap. Kept so the yard can be handed back unchanged if the shared-ground
	// drip turns out not to be what ships.
	const boxedManifold = manifold;
	// Where each drip zone's supply opens from (T-022-02, tap-in.ts): the valve
	// box its solenoid sits in, or a tee cut into the pressurized line out where
	// the planting is. Priced before anything is routed, because the answer
	// decides what gets routed — and where it says "tee", the main is carried
	// out and the box set over it BEFORE the drip leaves it.
	const origins: OriginChoice[] = [];
	for (const zone of dripZones) {
		const end = profiler.start(`route: ${label(zone)}`);
		const input = buildDripInput(zone, yard, { seed: opts.seed });
		const choice = chooseDripOrigin(zone, yard, manifold, stations, opts);
		if (choice) {
			origins.push(choice);
			if (choice.remote) manifold = tapIn(manifold, yard, choice, stations, ground, opts);
			applyOrigin(input, originAt(manifold, choice));
		}
		// After the tee, not before: a spur is trench the drip may share.
		input.openGround = openGroundMask(ground, input.grid);
		const net = routeDripZone(zone, yard, input, opts, ground, sharedFixes, profiler);
		if (net && choice) net.notes.push(...choice.notes);
		end();
		if (net) {
			recordTrench(ground, `the ${zone.id} drip line`, net);
			dripNets.push(net);
		}
		yield { span: `route: ${label(zone)}`, commit: null };
	}

	// The valves were cut off the cold networks and the boxes placed for those
	// valves. If routing over shared ground moved the cut — a different number
	// of drip valves, or different names — the manifold in hand is a manifold
	// for valves that no longer exist, and the honest answer is to ship the
	// cold networks instead. The sharing is worth having; it is not worth a
	// plan whose parts disagree with each other.
	const sharing = sameValveCut(sprinklers, coldDrip, dripNets, yard, opts, splits);
	const shipped = sharing ? dripNets : coldDrip;
	// The tees stay cut only where the shared-ground drip is what ships: the
	// cold networks were laid before any origin was chosen, so a box set for a
	// run nobody kept would be a box in the ground feeding nothing.
	if (!sharing) manifold = boxedManifold;
	yield { span: 'the drip', commit: { kind: 'drip', dripNets: [...shipped], manifold } };

	const endGrid = profiler.start('the water report');
	const report = analyze(yard, zones, sprinklers, shipped);
	endGrid();
	const plan: IrrigationPlan = {
		yard,
		zones,
		sprinklers,
		dripNets: shipped,
		laterals,
		manifold,
		stations,
		remediations: [...remediations, ...(sharing ? sharedFixes : coldFixes)],
		report
	};
	yield { span: 'the water report', commit: { kind: 'report', plan } };
	return plan;
}

/**
 * The plan, in one go: {@link planSteps} drained without stopping anywhere.
 *
 * Everything that plans a yard off the main thread — every test, every script —
 * goes through here. The staged path in the app drives the same generator one
 * step at a time, so "chunked" and "one-shot" are the same run of the same
 * code and come back with the same plan.
 */
function drain(yard: Yard, zones: Hydrozone[], opts: PlanOptions): IrrigationPlan {
	const steps = planSteps(yard, zones, opts);
	let step = steps.next();
	while (!step.done) step = steps.next();
	return step.value;
}

/**
 * The whole property, planned.
 *
 * On the ordinary yard — every zone and the tap on one connected piece of
 * diggable ground — this is {@link planSteps} drained and nothing else, which
 * is what it has always been and what keeps every yard planned before islands
 * existed exactly the plan it was.
 *
 * On a concrete-partitioned lot it is not one system but several. Pipe cannot
 * cross a slab and neither can wire, so each ISLAND of diggable ground
 * (islands.ts) is planned on its own, off its own bib, and the answers are
 * carried side by side on {@link IrrigationPlan.systems}. Nothing is shared
 * between them, and nothing needs to be prevented from crossing: the routers
 * walk diggable cells, and there are no diggable cells between the islands.
 * `assertIslandBound` re-asks that of every finished system anyway.
 */
export function buildPlan(yard: Yard, zones: Hydrozone[], opts: PlanOptions = {}): IrrigationPlan {
	const map = islandsOf(trenchGrid(yard), yard, zones);
	return oneSystem(map) ? drain(yard, zones, opts) : planIslands(yard, zones, opts, map);
}

/**
 * Is this yard one system after all?
 *
 * Yes when every zone stands on one island AND the main tap stands on that
 * same island — which is the whole ordinary world, including a yard whose
 * driveway cuts a corner of unplanted ground off the rest. Anything else has
 * to be planned patch by patch: two planted islands, or one planted island the
 * main tap cannot reach.
 */
function oneSystem(map: IslandMap): boolean {
	const zoned = new Set(map.portions.map((portion) => portion.islandId));
	if (zoned.size !== 1) return false;
	const [only] = [...zoned];
	return map.tapIslands[0] === only;
}

/**
 * Which tap feeds an island: its main tap where it has one, its first bib
 * otherwise, and nothing where it has neither.
 *
 * The main tap wins because that is where the backflow preventer and the
 * timer already are — a system built off it needs no second headworks.
 */
function tapForIsland(island: Island, taps: readonly Tap[]): { tap: Tap; index: number } | null {
	let first: { tap: Tap; index: number } | null = null;
	for (const index of island.tapIndexes) {
		const tap = taps[index];
		if (tap.kind === 'main-tap') return { tap, index };
		if (!first) first = { tap, index };
	}
	return first;
}

/** Every point of pipe a system laid, so the island bound can be re-asked of it. */
function laidPoints(plan: IrrigationPlan): Vec2[] {
	const out: Vec2[] = [];
	const walk = (net: DripNetwork | null): void => {
		if (!net) return;
		const { origin, cellM } = net.grid;
		for (const cell of net.cells)
			out.push([origin[0] + (cell.col + 0.5) * cellM, origin[1] + (cell.row + 0.5) * cellM]);
	};
	for (const run of plan.manifold.runs) walk(run.net);
	for (const lateral of plan.laterals) walk(lateral.net);
	for (const net of plan.dripNets) walk(net);
	return out;
}

/**
 * Plan a partitioned lot: one independent system per island that has planting.
 *
 * Each island is handed the yard as ITS tap sees it (`yardAtTap`) and only the
 * zones that fall on it, then run through the same orchestration every yard
 * goes through. The ground is untouched — same plots, same keep-outs — because
 * the ground is exactly what makes the systems independent.
 *
 * An island with planting and no tap gets no system at all. It is not an error
 * and it is not silently dropped: it comes back with `plan: null` and a note
 * naming the nearest water and how far off it is, and its zones stay in the
 * yard's zone list so the water report shows them for what they are, unwatered.
 */
function planIslands(
	yard: Yard,
	zones: Hydrozone[],
	opts: PlanOptions,
	map: IslandMap
): IrrigationPlan {
	const taps = yardTaps(yard);
	const mainIsland = map.tapIslands[0];
	const systems: IslandSystem[] = [];

	for (const island of map.list) {
		const portions = portionsOn(map, island.id);
		if (portions.length === 0) continue;
		const zonesHere = portions.map((portion) => portion.zone);
		const fed = tapForIsland(island, taps);

		// Below buried pipe there is the hose (hose.ts, T-025-02). Asked first,
		// because it is the answer on two islands a trench cannot serve: one with
		// no tap at all, and one so small that opening the ground for it costs
		// more than the kit does. `hoseRunFor` returns null on every other island,
		// so an ordinary patch never sees this branch.
		const run = hoseRunFor(map, yard, island);
		if (run) {
			const hose = hoseZoneFor(yard, run, zonesHere);
			// The hose END is a tap standing on the patch, so the patch is planned
			// off it by the same orchestration every yard goes through — which is
			// what makes its water report, its audit and its schedule ordinary.
			const here = drain(yardAtTap(yard, hose.tap), zonesHere, opts);
			assertIslandBound(map, island.id, `${island.id} hose zone`, laidPoints(here));
			systems.push({
				islandId: island.id,
				tap: hose.tap,
				zones: zonesHere,
				plan: here,
				wired: false,
				hose,
				notes: hose.notes
			});
			continue;
		}

		if (!fed) {
			systems.push({
				islandId: island.id,
				tap: null,
				zones: zonesHere,
				plan: null,
				wired: false,
				notes: [noWaterNote(map, island, taps)]
			});
			continue;
		}

		const here = drain(yardAtTap(yard, fed.tap), zonesHere, opts);
		assertIslandBound(map, island.id, `${island.id} supply`, laidPoints(here));
		const wired = island.id === mainIsland;
		const notes: string[] = [];
		if (!wired) {
			notes.push(
				"Wire can't cross the slab — this patch runs on battery timers at the bib, not off the timer on the wall."
			);
		}
		systems.push({ islandId: island.id, tap: fed.tap, zones: zonesHere, plan: here, wired, notes });
	}

	return mergeSystems(yard, map, systems, opts);
}

/**
 * The whole-yard view of a partitioned lot: every system's parts side by side,
 * and one water report over the ground they all stand on.
 *
 * The report is taken over the WHOLE yard in one pass rather than stitched
 * together per island, because a heatmap is a picture of ground and the ground
 * is one picture. A zone on an island with no tap has no layout to contribute,
 * and `analyze` already says of such a zone exactly what is true: nothing
 * reaches it.
 */
function mergeSystems(
	yard: Yard,
	map: IslandMap,
	systems: IslandSystem[],
	opts: PlanOptions
): IrrigationPlan {
	const profiler = opts.profiler ?? NOOP_PROFILER;
	const zones = map.portions.map((portion) => portion.zone);
	const built = systems.filter((system) => system.plan !== null);
	const sprinklers = built.flatMap((system) => system.plan!.sprinklers);
	const dripNets = built.flatMap((system) => system.plan!.dripNets);
	const laterals = built.flatMap((system) => system.plan!.laterals);
	const stations = built.flatMap((system) => system.plan!.stations ?? []);
	const remediations = built.flatMap((system) => system.plan!.remediations ?? []);
	// A plan carries ONE manifold and this yard has several. The main tap's is
	// the one that answers "where is the headworks?", and every other island's
	// is on its own system — which is where a reader has to look anyway, since
	// the boxes on it are fed by a different bib.
	const main = built.find((system) => system.tap?.kind === 'main-tap') ?? built[0];
	const hoseZones = planHoseZones(systems);

	const endGrid = profiler.start('the water report');
	const report = analyze(yard, zones, sprinklers, dripNets);
	endGrid();

	// The refusal lands on the zone it is about. A person reading the water
	// report sees "0 mm" and has to be told why in the same breath.
	for (const system of systems) {
		if (system.plan !== null) continue;
		for (const zone of system.zones) {
			const stats = report.zones.find((z) => z.zoneId === zone.id);
			if (stats) stats.notes.push(...system.notes);
		}
	}

	return {
		yard,
		zones,
		sprinklers,
		dripNets,
		laterals,
		manifold: main ? main.plan!.manifold : emptyManifold(yard),
		stations,
		remediations,
		systems,
		...(hoseZones.length > 0 ? { hoseZones } : {}),
		report
	};
}

/** The manifold of a yard where nothing could be plumbed at all. */
function emptyManifold(yard: Yard): Manifold {
	const grid = trenchGrid(yard);
	return {
		grid,
		tapCell: { col: 0, row: 0 },
		tapAt: yard.poc,
		backflowAt: yard.poc,
		boxes: [],
		runs: [],
		notes: ['No tap reaches any planting on this property — there is nothing to plumb.']
	};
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
	opts: PlanOptions,
	ground: OpenGround,
	into?: Remediation[],
	profiler: Profiler = NOOP_PROFILER
): DripNetwork | null {
	const laid = layDripZone(zone, yard, input, opts, ground);
	if (!laid) return null;
	// Audit it and, where it fails, walk the ladder (T-016-03). A drip zone has
	// two rungs rather than three: its valves are cut out of ONE network, so
	// splitting them changes when the water runs and never how far it travels.
	const endLadder = profiler.start('walk the ladder');
	// A wandering line was routed off its own demand — drippers at the plants,
	// not the bed's lattice — so the ladder has to climb it against the same
	// input, or a re-feed would quietly re-lay the zone as something else.
	const ladderInput = laid.wanderingLine ? (wanderingInputFor(input, zone, yard) ?? input) : input;
	const fix = remediateDrip(laid, zone, yard, {
		input: ladderInput,
		staticKPa: tapPressureKPa(yard),
		cls: DRIP_PIPE_CLASS,
		route: {
			tubing: `${DRIP_PIPE_CLASS} drip spine`,
			trenchLines: ground.lines,
			...(opts.router ? { router: opts.router } : {})
		},
		profiler
	});
	endLadder();
	if (into) into.push(fix);
	if (fix.rung === 'refused') return null; // the zone ships unwatered, with the note in hand
	return fix.net;
}

/** The same zone, laid but not yet audited. */
function layDripZone(
	zone: Hydrozone,
	yard: Yard,
	input: DripInput,
	opts: PlanOptions,
	ground: OpenGround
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
				yard,
				// A drip spine out to scattered plants is trenched between them, so
				// it gets the constructed trident as a second candidate exactly as
				// a sprinkler lateral does (T-024-02, trident.ts).
				trident: true,
				// A spine is trench, and the pipe crews have already been through
				// here: the mainline, every station's lateral, and any spur out to
				// a tee. The open planner is told, exactly as the solver is by
				// `input.openGround` a few lines above (T-026-03).
				trenchLines: ground.lines,
				...(opts.router ? { router: opts.router } : {}),
				...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute })
			});
		// routeSupply reads the gate off the input and decides for itself whether
		// this spine has to be held to it.
		return spine(input);
	}
	const best = routeEmitterField(input, gate, zone, yard);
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
	gate: PortalGate | null,
	zone: Hydrozone,
	yard: Yard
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
	// A bed that says where its plants are gets a fourth candidate, and it is
	// routed off a DIFFERENT demand: drippers at the plants rather than a
	// lattice of outlets over the mulch (T-020-02). `wanderingInputFor` is the
	// one place that decides a zone is plant-mode; it hands back null for
	// everything else, which is every bed this planner laid before it existed.
	const wander = wanderingInputFor(free, zone, yard);
	const candidates: Array<{ name: string; net: DripNetwork | null }> = [
		{ name: 'header-and-strips', net: routeHeaderStrips(free) },
		{ name: 'banded WFC', net: solveDrip(free) },
		{ name: 'refined Steiner', net: greedy ? improveSteiner(greedy, free) : null }
	];
	if (wander) candidates.push({ name: 'wandering line', net: routeWanderingLine(wander) });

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
/**
 * Where one drip zone's supply opens from — the manifold by the tap, or a tee
 * cut into the mainline out where the planting is (tap-in.ts).
 *
 * A zone whose flow needed two valves is still one run of drip off one origin,
 * so the choice is priced against the zone's FIRST station: that is the wire
 * the note quotes, and the other solenoid rides the same trench to the same
 * box. A zone with no station of its own — nothing was cut for it — has no
 * origin to choose and keeps whatever `buildDripInput` handed it.
 */
function chooseDripOrigin(
	zone: Hydrozone,
	yard: Yard,
	manifold: Manifold,
	stations: readonly Station[],
	opts: PlanOptions
): OriginChoice | null {
	if (opts.tapIn === false) return null;
	const own = stations.find((station) => station.zoneId === zone.id);
	if (!own) return null;
	return chooseOrigin(zone, yard, manifold, own.id);
}

/**
 * The input a shipped drip network was really routed from — origin included.
 *
 * `buildDripInput` describes the zone's demand, and for most of this planner's
 * life that was the whole story. It is not any more: where a run OPENS is
 * chosen before it is routed (tap-in.ts), and a wandering line is laid off a
 * different demand again (wandering.ts). So anything asking "does this network
 * answer its input?" — `validateNetwork` above all — has to be handed the
 * input the planner actually used, and this is the one place that is put back
 * together.
 *
 * The origin goes on FIRST, because a wandering line's tour is walked from
 * wherever the coil leaves the valve. Pass the same options the plan was built
 * with; a plan whose zone or station is missing gets null.
 */
export function dripInputFor(
	plan: IrrigationPlan,
	net: DripNetwork,
	opts: PlanOptions = {}
): DripInput | null {
	const zone = plan.zones.find((z) => z.id === net.zoneId);
	if (!zone) return null;
	const input = buildDripInput(zone, plan.yard, { seed: opts.seed });
	const choice = plan.stations
		? chooseDripOrigin(zone, plan.yard, plan.manifold, plan.stations, opts)
		: null;
	if (choice) applyOrigin(input, originAt(plan.manifold, choice));
	return inputBehind(net, input, zone, plan.yard);
}

/**
 * Cut this zone's tee: carry the main out to the chosen point, set the box
 * over it, and hand back the manifold that now holds both.
 *
 * A remote station's solenoid is not at the headworks any more, so it leaves
 * the box by the tap and takes its own — one box, over its tee, holding that
 * zone's valves and its filter-and-reducer kit. Everything that asks the
 * manifold where a station's valve is (`valveBoxOf`, `trenchPathM`, the wire
 * runs, the plan's own glyphs) reads the answer off this.
 *
 * Where no trench reaches the point after all, the manifold comes back exactly
 * as it went in: the arithmetic still says a tee would be cheaper, and the
 * ground still says there is no way to it, and the ground wins. The choice's
 * own note is the record either way.
 */
function tapIn(
	manifold: Manifold,
	yard: Yard,
	choice: OriginChoice,
	stations: readonly Station[],
	ground: OpenGround,
	opts: PlanOptions
): Manifold {
	const ids = stations
		.filter((station) => station.zoneId === choice.zoneId)
		.map((station) => station.id);
	const home = manifold.boxes.find((box) => box.stationIds.includes(choice.stationId));
	// One valve opens at a time, so a spur carries the same water the trunk
	// does: the thirstiest station on the yard.
	const carriedLph = stations.reduce((most, s) => Math.max(most, s.flowLpm), 0) * LPH_PER_LPM;
	const tapped = tapIntoMainline(
		manifold,
		yard,
		choice,
		manifold.boxes.filter((b) => b.remote).length,
		{
			stationIds: ids.length > 0 ? ids : [choice.stationId],
			carriedLph,
			openGround: ground,
			...(home ? { homeBoxId: home.id } : {}),
			...(opts.seed === undefined ? {} : { seed: opts.seed }),
			...(opts.router ? { router: opts.router } : {}),
			...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute }),
			...(opts.riskFactor === undefined ? {} : { riskFactor: opts.riskFactor })
		}
	);
	if (!tapped) {
		choice.notes.push(
			`and then did not: no trench reaches that tee, so ${choice.zoneId} stayed at the headworks.`
		);
		choice.remote = false;
		return manifold;
	}
	const moved = new Set(tapped.box.stationIds);
	return {
		...manifold,
		boxes: [
			...manifold.boxes.map((box) => ({
				...box,
				stationIds: box.stationIds.filter((id) => !moved.has(id))
			})),
			tapped.box
		],
		runs: tapped.run ? [...manifold.runs, tapped.run] : manifold.runs,
		notes: [...manifold.notes, ...choice.notes]
	};
}

/**
 * Where a chosen origin actually landed — the box that was set over the tee,
 * or the point the choice named where no box was set.
 */
function originAt(manifold: Manifold, choice: OriginChoice): Vec2 {
	const box = manifold.boxes.find((b) => b.stationIds.includes(choice.stationId));
	return box ? box.at : choice.best.candidate.at;
}

function sameValveCut(
	sprinklers: readonly SprinklerLayout[],
	cold: readonly DripNetwork[],
	shared: readonly DripNetwork[],
	yard: Yard,
	opts: PlanOptions,
	splits: ReadonlyMap<string, string[][]>
): boolean {
	if (cold.length !== shared.length) return false;
	const ids = (nets: readonly DripNetwork[]): string =>
		buildStations([...sprinklers], [...nets], effectiveSupplyLpm(yard), opts.seed ?? 1, { splits })
			.map((station) => station.id)
			.join(' ');
	return ids(cold) === ids(shared);
}
