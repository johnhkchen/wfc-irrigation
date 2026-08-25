/**
 * The orchestrator: yard + zones in, full irrigation plan out.
 * Sprinkler zones get head-to-head lattices; drip zones get WFC-solved
 * networks — beds included, so the serpentine dripline through a bed is
 * solved rather than templated — and everything then flows through the one
 * water analysis.
 */
import type { DripNetwork, Hydrozone, IrrigationPlan, SprinklerLayout, Yard } from './types';
import { layoutSprinklerZone } from './heads';
import { buildDripInput, solveDrip } from './wfc';
import { analyze } from './analysis';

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
	const report = analyze(yard, zones, sprinklers, dripNets);
	return { yard, zones, sprinklers, dripNets, report };
}
