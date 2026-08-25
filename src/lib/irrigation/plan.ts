/**
 * The orchestrator: yard + zones in, full irrigation plan out.
 * Sprinkler zones get head-to-head lattices; drip zones get WFC-solved
 * networks; everything then flows through the water analysis.
 */
import type { DripNetwork, Hydrozone, IrrigationPlan, SprinklerLayout, Yard } from './types';
import { layoutSprinklerZone } from './heads';
import { buildDripInput, solveDrip } from './wfc';
import { analyze } from './analysis';
import type { TapeLayout } from './tape';
import { layoutTape } from './tape';

export interface PlanOptions {
	/** Seed for the drip solver; new seed = new layout ("reshuffle"). */
	seed?: number;
}

export function buildPlan(yard: Yard, zones: Hydrozone[], opts: PlanOptions = {}): IrrigationPlan {
	const sprinklers: SprinklerLayout[] = [];
	const dripNets: DripNetwork[] = [];
	const tapes: TapeLayout[] = [];
	const plotById = new Map(yard.plots.map((p) => [p.id, p]));
	for (const zone of zones) {
		if (zone.plotIds.length === 0) continue;
		if (zone.method === 'drip') {
			// A raised bed is laid out in tape rows; the solver only brings supply
			// to its header (see buildDripInput).
			for (const plotId of zone.plotIds) {
				const plot = plotById.get(plotId);
				if (plot?.kind === 'bed' && (plot.raisedCm ?? 0) > 0) {
					tapes.push(layoutTape(plot, zone, yard));
				}
			}
			const input = buildDripInput(zone, yard, { seed: opts.seed });
			const net = solveDrip(input);
			if (net) dripNets.push(net);
			// An unsolvable zone simply produces no network; analyze() notes that it waters nothing.
		} else {
			sprinklers.push(layoutSprinklerZone(zone, yard));
		}
	}
	const report = analyze(yard, zones, sprinklers, dripNets, { tapes });
	return { yard, zones, sprinklers, dripNets, tapes, report };
}
