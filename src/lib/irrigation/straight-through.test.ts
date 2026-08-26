/**
 * Straight runs, bought in the search itself (T-014-02).
 *
 * The deterministic router's Dijkstra used to price CELLS. A path that
 * stair-stepped across a yard touched exactly as many cells as one that ran
 * straight, so the two were the same route and the search picked between them
 * on a tie. They are not the same route to the person laying the pipe: every
 * direction change is a bend stake driven, a coil fought straight again, or a
 * fitting cut.
 *
 * So the search now runs over (cell, incoming direction): carrying straight on
 * through a cell costs what the cell costs, and turning in it costs that plus
 * {@link TURN_COST}. What is checked here: the price and its scale, that the
 * yard's supply runs come out with strictly fewer bends than the same router
 * with the turn priced at zero, that they do not buy those bends with pipe
 * past the {@link TUBING_BOUND} ratio, that every tree still validates, that
 * the refinement pass still only accepts what the installer is better off
 * with, and that two runs are byte-for-byte the same network.
 */
import { describe, expect, it } from 'vitest';
import { withoutGate } from './portals';
import {
	ADJACENT_COST,
	improveSteiner,
	OPEN_COST,
	routeSteiner,
	routeSupply,
	SHARED_COST,
	TURN_COST
} from './steiner';
import type { DripInput } from './wfc';
import { buildDripInput, installerScore, TUBING_BOUND, validateNetwork } from './wfc';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { buildLateralInput, lateralStations } from './laterals';
import { buildMainlineInput, trenchGrid } from './manifold';
import { withoutRisk } from './risk';
import { diggableMask, isDiggable, isLayable } from './keep-out';
import type { DripNetwork, Hydrozone, Vec2, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';

const SEED = 7;

/**
 * Every supply run in a yard, as the input that laid it: the mainline legs out
 * to the valve boxes, and one run per sprinkler valve. Rebuilt from the shipped
 * plan rather than read off it, because the point of the file is to route the
 * SAME input twice at two different turn prices.
 */
function supplyInputs(
	yard: Yard,
	zones: readonly Hydrozone[]
): { label: string; input: DripInput }[] {
	const plan = buildPlan(yard, [...zones], { seed: SEED });
	const grid = trenchGrid(yard);
	const passable = diggableMask(grid, yard);
	const out: { label: string; input: DripInput }[] = [];
	for (const run of plan.manifold.runs) {
		if (!run.net) continue;
		const to = run.net.cells.find((c) => c.emitter)!;
		out.push({
			label: `mainline ${run.fromId} -> ${run.toId}`,
			// Laid free of the T-023-02 tree-risk price too, and for the same
			// reason as the gate below: this file routes one input at two turn
			// prices, and a second price in the same fan-out would move both arms
			// and leave neither answering the question.
			input: withoutRisk(
				buildMainlineInput(grid, passable, run.net.source, to, to.emitterLph ?? 0, SEED)
			)
		});
	}
	const stations = lateralStations(
		buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard), SEED),
		plan.sprinklers
	);
	for (const station of stations) {
		// Laid free of the T-016-01 portal rule: this file routes one input at two
		// turn prices, and a rule that re-routes only the arm that happens to
		// break it would have the two arms answering different questions.
		const input = withoutRisk(
			withoutGate(buildLateralInput(station, yard, { seed: SEED, manifold: plan.manifold }))
		);
		out.push({ label: `station ${station.id}`, input });
	}
	return out;
}

/** The sample yard's supply runs, laid at the shipping turn price and at zero. */
function sampleArms(): {
	label: string;
	input: DripInput;
	shipped: DripNetwork;
	control: DripNetwork;
}[] {
	return supplyInputs(sampleYard, sampleZones).map(({ label, input }) => {
		const shipped = routeSupply(input);
		const control = routeSupply({ ...input, turnCost: 0 });
		expect(shipped, `${label}: routed`).not.toBeNull();
		expect(control, `${label}: control routed`).not.toBeNull();
		return { label, input, shipped: shipped!, control: control! };
	});
}

// ---------------------------------------------------------------------------
// The price
// ---------------------------------------------------------------------------

describe('what a turn costs the search', () => {
	it('is an integer, and a turn and a half of open cell', () => {
		expect(Number.isInteger(TURN_COST)).toBe(true);
		expect(TURN_COST).toBe(15);
		// A turn is worth 1.5 open cells, which is ELBOW_COST's scale against a
		// meter of tubing carried onto the routing grid: worth a real detour,
		// never worth a long one.
		expect(TURN_COST / OPEN_COST).toBeCloseTo(1.5, 9);
		// Every price on this grid is an integer, so the queue compares exactly.
		for (const cost of [OPEN_COST, ADJACENT_COST, SHARED_COST, TURN_COST])
			expect(Number.isInteger(cost)).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// The sample yard's supply runs, against a turn-blind control
// ---------------------------------------------------------------------------

describe('the sample yard, against a router that does not price turns', () => {
	const arms = sampleArms();

	it('bends the supply runs strictly fewer times', () => {
		const bends = (nets: DripNetwork[]): number => nets.reduce((n, x) => n + x.fittings.elbows, 0);
		const shipped = bends(arms.map((a) => a.shipped));
		const control = bends(arms.map((a) => a.control));
		for (const { label, shipped: s, control: c } of arms)
			expect(s.fittings.elbows, `${label}: no run gains a bend`).toBeLessThanOrEqual(
				c.fittings.elbows
			);
		expect(control).toBeGreaterThan(0);
		expect(shipped).toBeLessThan(control);
	});

	it('does not buy those bends with pipe past the tubing bound', () => {
		for (const { label, shipped, control } of arms) {
			expect(control.tubingM, `${label}: control has pipe`).toBeGreaterThan(0);
			expect(shipped.tubingM / control.tubingM, `${label}: tubing ratio`).toBeLessThanOrEqual(
				TUBING_BOUND
			);
		}
	});

	it('costs the installer no more than the turn-blind tree does, run for run', () => {
		let shipped = 0,
			control = 0;
		for (const { label, shipped: s, control: c } of arms) {
			expect(installerScore(s), `${label}: priced as it gets installed`).toBeLessThanOrEqual(
				installerScore(c) + 1e-9
			);
			shipped += installerScore(s);
			control += installerScore(c);
		}
		expect(shipped).toBeLessThan(control - 1e-9);
	});

	it('validates every tree it lays, in both arms', () => {
		for (const { label, input, shipped, control } of arms) {
			expect(validateNetwork(shipped, input, sampleYard), label).toEqual([]);
			expect(validateNetwork(control, input, sampleYard), `${label}: control`).toEqual([]);
		}
	});

	it('lays the same network twice, byte for byte', () => {
		for (const { label, input, shipped } of arms)
			expect(JSON.stringify(routeSupply(input)), label).toBe(JSON.stringify(shipped));
	});
});

// ---------------------------------------------------------------------------
// The refinement pass still only buys what the installer wants
// ---------------------------------------------------------------------------

describe('improveSteiner against the tree it was handed', () => {
	const yards = [
		['the sample yard', sampleYard, sampleZones],
		['the Madrona yard', madronaYard, madronaZones]
	] as const;

	it('never ships a tree the installer is worse off with', { timeout: 600_000 }, () => {
		for (const [name, yard, zones] of yards)
			for (const { label, input } of supplyInputs(yard, zones)) {
				const greedy = routeSteiner(input);
				expect(greedy, `${name} ${label}: greedy tree`).not.toBeNull();
				const refined = improveSteiner(greedy!, input);
				expect(
					installerScore(refined),
					`${name} ${label}: refined is no dearer to install`
				).toBeLessThanOrEqual(installerScore(greedy!) + 1e-9);
				expect(validateNetwork(refined, input, yard), `${name} ${label}`).toEqual([]);
				// Refining an already-refined tree changes nothing.
				expect(JSON.stringify(improveSteiner(refined, input)), `${name} ${label}: idempotent`).toBe(
					JSON.stringify(refined)
				);
			}
	});
});

// ---------------------------------------------------------------------------
// The Madrona yard: the keep-outs are still keep-outs
// ---------------------------------------------------------------------------

describe('the Madrona yard still routes around what may not be dug', () => {
	const cellCenter = (net: DripNetwork, col: number, row: number): Vec2 => [
		net.grid.origin[0] + (col + 0.5) * net.grid.cellM,
		net.grid.origin[1] + (row + 0.5) * net.grid.cellM
	];

	it('keeps every meter of supply pipe on diggable ground', { timeout: 600_000 }, () => {
		const runs = supplyInputs(madronaYard, madronaZones);
		expect(runs.length).toBeGreaterThan(2);
		for (const { label, input } of runs) {
			const net = routeSupply(input);
			expect(net, `${label}: routed`).not.toBeNull();
			expect(validateNetwork(net!, input, madronaYard), label).toEqual([]);
			for (const cell of net!.cells)
				expect(isDiggable(cellCenter(net!, cell.col, cell.row), madronaYard), label).toBe(true);
		}
	});

	it('lays its drip zones on ground a line may cross too', { timeout: 600_000 }, () => {
		for (const zone of madronaZones) {
			if (zone.method !== 'drip') continue;
			const input = buildDripInput(zone, madronaYard, { seed: SEED });
			const greedy = routeSteiner(input);
			expect(greedy, `${zone.id}: routed`).not.toBeNull();
			const net = improveSteiner(greedy!, input);
			expect(validateNetwork(net, input, madronaYard), zone.id).toEqual([]);
			// Drip is LOW-PRESSURE end to end since this session, so a drip cell is
			// asked `isLayable` and not `isDiggable`: unflagged paving is crossable
			// on grade out to `SURFACE_CROSS_REACH_M`. The deck, the flagged plots
			// and the keep-out rings still refuse (keep-out.ts).
			for (const cell of net.cells)
				expect(isLayable(cellCenter(net, cell.col, cell.row), madronaYard, true), zone.id).toBe(
					true
				);
		}
	});
});
