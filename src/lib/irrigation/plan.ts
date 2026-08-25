/**
 * The orchestrator: yard + zones in, full irrigation plan out.
 * Sprinkler zones get head-to-head lattices; drip zones get WFC-solved
 * networks — beds included, so the serpentine dripline through a bed is
 * solved rather than templated — the sprinkler valves get laterals run out to
 * their heads by that same solver, and everything then flows through the one
 * water analysis.
 */
import type { DripNetwork, Hydrozone, IrrigationPlan, SprinklerLayout, Yard } from './types';
import { layoutSprinklerZone } from './heads';
import { buildDripInput, solveDrip } from './wfc';
import { analyze } from './analysis';
import { buildStations } from './stations';
import { lateralStations, routeLaterals } from './laterals';
import { planManifold } from './manifold';
import { effectiveSupplyLpm } from './supply';

export interface PlanOptions {
	/** Seed for the drip solver; new seed = new layout ("reshuffle"). */
	seed?: number;
}

export function buildPlan(yard: Yard, zones: Hydrozone[], opts: PlanOptions = {}): IrrigationPlan {
	const sprinklers: SprinklerLayout[] = [];
	const dripNets: DripNetwork[] = [];
	for (const zone of zones) {
		if (zone.plotIds.length === 0) continue;
		if (zone.method === 'drip') {
			const input = buildDripInput(zone, yard, { seed: opts.seed });
			const net = solveDrip(input);
			if (net) dripNets.push(net);
			// An unsolvable zone simply produces no network; analyze() notes that it waters nothing.
		} else {
			sprinklers.push(layoutSprinklerZone(zone, yard));
		}
	}
	// Laterals need to know which heads share a valve, so the stations are cut
	// here and routed here. They are cheap and fully determined by the layout —
	// a caller that wants the stations themselves calls buildStations and gets
	// the same answer.
	const stations = buildStations(sprinklers, dripNets, effectiveSupplyLpm(yard), opts.seed ?? 1);
	// The manifold comes before the laterals, not after: a station's run opens
	// at the valve box its own solenoid sits in, so the boxes have to be placed
	// and the mainline routed before there is anywhere for a lateral to start.
	const manifold = planManifold(stations, sprinklers, dripNets, yard, { seed: opts.seed });
	const laterals = routeLaterals(lateralStations(stations, sprinklers), yard, {
		seed: opts.seed,
		manifold
	});

	const report = analyze(yard, zones, sprinklers, dripNets);
	return { yard, zones, sprinklers, dripNets, laterals, manifold, report };
}
