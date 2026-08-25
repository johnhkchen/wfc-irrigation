/**
 * Routing that pays to fight the grain (T-021-02).
 *
 * T-021-01 found the grain of a piece of ground and priced being off it.
 * This is what makes a leg pay for it: the free-space router quotes every leg
 * `euclideanM * (1 + GRAIN_WEIGHT * offGrain)` (freespace.ts), and
 * `installerScore` charges {@link TWIST_COST} for every degree a run turns
 * that the ground itself did not turn under it.
 *
 * The control in every comparison here is the SAME router with the grain
 * priced at nothing (`grainWeight: 0`) — the same terminals, the same yard,
 * the same greedy-plus-refine tree, quoted in plain meters.
 */
import { describe, expect, it } from 'vitest';
import {
	GRAIN_SAMPLE_M,
	GRAIN_WEIGHT,
	excessTurnDeg,
	grainLegCostM,
	grainOf,
	grainTurnDeg,
	offGrainCost,
	sampleAlong,
	yardGrainField
} from './grain';
import { TRENCH_CELL_M, buildMainlineInput, trenchGrid } from './manifold';
import { freeCost, freeLength, freePath, freeSpaceFor } from './freespace';
import { diggableMask } from './keep-out';
import { routeSupply } from './steiner';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { buildLateralInput, lateralStations } from './laterals';
import { buildPlan } from './plan';
import { routeWanderingLine, wanderingInputFor } from './wandering';
import { buildDripInput, installerScore, TUBING_BOUND, validateNetwork } from './wfc';
import type { DripInput } from './wfc';
import { degToRad } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import type { DripNetwork, Hydrozone, Vec2, Yard } from './types';

const SEED = 7;

/** What a network really lays, meters. */
const laidM = (net: DripNetwork): number => net.tautM ?? net.tubingM;

/** A yard of open ground with one boundary and nothing standing in it. */
const openYard = (w: number, h: number): Yard => ({
	id: 'open',
	name: 'Open ground',
	size: [w, h],
	plots: [],
	poc: [1, 1],
	supplyLpm: 30,
	soil: 'loam'
});

// ---------------------------------------------------------------------------
// What a leg costs
// ---------------------------------------------------------------------------

describe('the price on a leg', () => {
	const yard = openYard(40, 40);
	const grain = yardGrainField(yard);

	it('charges 0.35 of a meter at worst, and names it', () => {
		expect(GRAIN_WEIGHT).toBe(0.35);
	});

	it('bills a leg along either family exactly what it lays', () => {
		// A rectangle's grain is its axes, so both of these are with it.
		expect(grainLegCostM(grain, [5, 5], [15, 5])).toBeCloseTo(10, 6);
		expect(grainLegCostM(grain, [5, 5], [5, 15])).toBeCloseTo(10, 6);
	});

	it('bills a leg dead between them at 1.35 times what it lays', () => {
		const a: Vec2 = [5, 5];
		const b: Vec2 = [15, 15];
		const legM = Math.hypot(10, 10);
		expect(grainLegCostM(grain, a, b)).toBeCloseTo(legM * 1.35, 6);
	});

	it('is the ticket formula and nothing else, at every angle', () => {
		for (const deg of [0, 7, 15, 22.5, 30, 45, 60, 75, 90, 128]) {
			const a: Vec2 = [20, 20];
			const b: Vec2 = [20 + 6 * Math.cos(degToRad(deg)), 20 + 6 * Math.sin(degToRad(deg))];
			const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
			// Six meters is three sampling steps, and the field is flat here, so
			// the integral and the midpoint answer are the same number.
			expect(grainLegCostM(grain, a, b)).toBeCloseTo(
				6 * (1 + GRAIN_WEIGHT * offGrainCost(deg, grainOf(grain, mid))),
				6
			);
		}
	});

	it('lets an on-grain way round win while it stays inside a third longer', () => {
		const direct = grainLegCostM(grain, [5, 5], [15, 15]);
		const legM = Math.hypot(10, 10);
		// Anything on-grain shorter than 1.35 x the direct leg is preferred...
		expect(1.34 * legM).toBeLessThan(direct);
		// ...and the SQUARE dogleg, at sqrt(2) x, deliberately is not: two right
		// angle fittings cost more than the meters they save, and 0.35 is under
		// the sqrt(2) - 1 = 0.4142 it would take to buy them.
		expect(Math.SQRT2 * legM).toBeGreaterThan(direct);
		expect(GRAIN_WEIGHT).toBeLessThan(Math.SQRT2 - 1);
	});

	it('is plain meters where nobody is charging for the grain', () => {
		expect(grainLegCostM(grain, [5, 5], [15, 15], 0)).toBeCloseTo(Math.hypot(10, 10), 9);
		expect(grainLegCostM(null, [5, 5], [15, 15])).toBeCloseTo(Math.hypot(10, 10), 9);
	});
});

describe('a long leg reads the field along its length', () => {
	it('cuts every leg into pieces no longer than two meters', () => {
		expect(GRAIN_SAMPLE_M).toBe(2);
		for (const legM of [0.4, 2, 2.1, 7, 31]) {
			const pieces = sampleAlong([0, 0], [legM, 0]);
			let total = 0;
			for (const [, m] of pieces) {
				expect(m).toBeLessThanOrEqual(GRAIN_SAMPLE_M + 1e-9);
				total += m;
			}
			expect(total).toBeCloseTo(legM, 9);
		}
		expect(sampleAlong([3, 3], [3, 3])).toEqual([]);
	});

	it('prices a leg across a curving field by the whole of it, not its middle', () => {
		// The crescent bed curves, so the grain under a leg crossing it is a
		// different bearing at each end. Integrating says so; the midpoint alone
		// cannot.
		const crescent = crescentYard();
		const grain = yardGrainField(crescent);
		const a: Vec2 = [6, 4];
		const b: Vec2 = [18, 12];
		const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
		const legM = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const bearing = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
		const midpointOnly = legM * (1 + GRAIN_WEIGHT * offGrainCost(bearing, grainOf(grain, mid)));
		const integrated = grainLegCostM(grain, a, b);
		expect(Math.abs(integrated - midpointOnly)).toBeGreaterThan(0.01);
		// However it is sampled, it can never leave the band the price allows.
		expect(integrated).toBeGreaterThanOrEqual(legM - 1e-9);
		expect(integrated).toBeLessThanOrEqual(legM * (1 + GRAIN_WEIGHT) + 1e-9);
	});
});

// ---------------------------------------------------------------------------
// What the free space quotes
// ---------------------------------------------------------------------------

describe('the free space quotes the grain and lays the meters', () => {
	const yard = openYard(40, 40);

	it('quotes a run above its meters off the grain, and at its meters along it', () => {
		const fs = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		const across = freeCost(fs, [5, 5], [15, 15]);
		expect(across).toBeCloseTo(freeLength(fs, [5, 5], [15, 15]) * 1.35, 6);
		expect(freeCost(fs, [5, 5], [25, 5])).toBeCloseTo(freeLength(fs, [5, 5], [25, 5]), 6);
	});

	it('still runs straight where nothing is in the way', () => {
		// Obstacles choose the line; the grain only prices which line to want.
		// A corridor with nothing in it is one straight leg, grain or no grain.
		const fs = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		expect(freePath(fs, [5, 5], [15, 15])!.points).toEqual([
			[5, 5],
			[15, 15]
		]);
	});

	it('quotes plain meters at the control weight', () => {
		const control = freeSpaceFor(yard, { cellM: TRENCH_CELL_M, grainWeight: 0 });
		expect(freeCost(control, [5, 5], [15, 15])).toBeCloseTo(
			freeLength(control, [5, 5], [15, 15]),
			9
		);
	});

	it('cuts a second free space for a second weight rather than handing back the first', () => {
		const shipped = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		const control = freeSpaceFor(yard, { cellM: TRENCH_CELL_M, grainWeight: 0 });
		expect(control).not.toBe(shipped);
		expect(freeSpaceFor(yard, { cellM: TRENCH_CELL_M })).toBe(shipped);
	});
});

// ---------------------------------------------------------------------------
// The twist term
// ---------------------------------------------------------------------------

describe('the turning the ground did not ask for', () => {
	it('charges every degree of a zigzag through a straight field', () => {
		const grain = yardGrainField(openYard(40, 40));
		// Out along the grain, off it, and back — 90 degrees of turning in a
		// field that never moved.
		const zigzag: Vec2[] = [
			[5, 5],
			[15, 5],
			[15, 15]
		];
		expect(grainTurnDeg(grain, zigzag)).toBeLessThan(1);
		expect(excessTurnDeg(grain, zigzag)).toBeCloseTo(90, 0);
	});

	it('forgives a run through a curving bed most of what it charges the same run on flat ground', () => {
		// One shape, two grounds. Laid along the crescent bed's own boundary the
		// run bends exactly where the ground bends and is forgiven it; the same
		// polyline dropped on open ground, whose grain never moves, pays.
		const crescent = crescentYard();
		const bed = crescent.plots.find((plot) => plot.id === 'crescent-bed')!;
		const along = bed.ring.filter((_, i) => i % 12 === 0).slice(0, 10);
		let turned = 0;
		for (let i = 1; i + 1 < along.length; i++) {
			const u: Vec2 = [along[i][0] - along[i - 1][0], along[i][1] - along[i - 1][1]];
			const v: Vec2 = [along[i + 1][0] - along[i][0], along[i + 1][1] - along[i][1]];
			const d = Math.abs(((Math.atan2(v[1], v[0]) - Math.atan2(u[1], u[0])) * 180) / Math.PI);
			turned += Math.min(d, 360 - d);
		}
		expect(turned, 'the run really does bend').toBeGreaterThan(20);
		const curved = excessTurnDeg(yardGrainField(crescent), along);
		const flat = excessTurnDeg(yardGrainField(openYard(...crescent.size)), along);
		expect(curved).toBeLessThan(flat);
		expect(curved).toBeLessThanOrEqual(turned + 1e-9);
	});

	it('never gives credit back for running straight through a curve', () => {
		const grain = yardGrainField(crescentYard());
		expect(
			excessTurnDeg(grain, [
				[6, 4],
				[18, 12]
			])
		).toBe(0);
	});

	it('is free for every score with no yard behind it', () => {
		// The whole codebase prices networks without a grain in hand, and every
		// one of those numbers has to be the number it always was.
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const net = plan.dripNets[0];
		const zone = sampleZones.find((z) => z.id === net.zoneId)!;
		const input = buildDripInput(zone, sampleYard, { seed: SEED });
		expect(installerScore(net, undefined, undefined, undefined, undefined)).toBe(
			installerScore(net)
		);
		// And with one in hand it can only ever be dearer, never cheaper.
		expect(
			installerScore(net, undefined, undefined, undefined, input.grain)
		).toBeGreaterThanOrEqual(installerScore(net) - 1e-9);
	});
});

// ---------------------------------------------------------------------------
// A straight yard is not made worse
// ---------------------------------------------------------------------------

/** Every supply run in a yard, as the input that laid it. */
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
			input: buildMainlineInput(grid, passable, run.net.source, to, to.emitterLph ?? 0, SEED)
		});
	}
	const stations = lateralStations(
		buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard), SEED),
		plan.sprinklers
	);
	for (const station of stations)
		out.push({
			label: `lateral ${station.id}`,
			input: buildLateralInput(station, yard, { seed: SEED })
		});
	return out;
}

describe('a rectilinear yard, whose grain IS its axes', () => {
	const yards = [
		['the sample yard', sampleYard, sampleZones],
		['the Madrona yard', madronaYard, madronaZones]
	] as const;

	for (const [name, yard, zones] of yards) {
		it(`${name}: no run spends past the tubing bound to lie with it`, { timeout: 600_000 }, () => {
			let ran = 0;
			for (const { label, input } of supplyInputs(yard, zones)) {
				const shipped = routeSupply(input, { yard });
				const control = routeSupply({ ...input, grainWeight: 0 }, { yard });
				if (!shipped || !control) continue;
				ran++;
				expect(laidM(control), `${label}: control has pipe`).toBeGreaterThan(0);
				expect(laidM(shipped) / laidM(control), `${label}: tubing ratio`).toBeLessThanOrEqual(
					TUBING_BOUND
				);
				expect(validateNetwork(shipped, input, yard), label).toEqual([]);
			}
			expect(ran).toBeGreaterThan(2);
		});
	}
});

// ---------------------------------------------------------------------------
// The wandering line
// ---------------------------------------------------------------------------

describe('the wandering line walks its tour on the same quote', () => {
	const zone = madronaZones.find((z) => z.id === 'z-side-bed')!;
	const inputFor = (grainWeight?: number): ReturnType<typeof wanderingInputFor> => {
		const base = buildDripInput(zone, madronaYard, { seed: SEED });
		const made = wanderingInputFor(
			grainWeight === undefined ? base : { ...base, grainWeight },
			zone,
			madronaYard
		);
		return made;
	};

	it('waters every plant it was given, whatever the tour came out as', () => {
		for (const weight of [undefined, 0]) {
			const input = inputFor(weight)!;
			const net = routeWanderingLine(input)!;
			expect(net, `weight ${weight}`).not.toBeNull();
			expect(net.wanderingLine!.visits).toBe(input.plants.length);
			expect(validateNetwork(net, input, madronaYard), `weight ${weight}`).toEqual([]);
		}
	});

	it('still buys no tee for a line one run can walk', () => {
		const input = inputFor()!;
		const net = routeWanderingLine(input)!;
		expect(net.wanderingLine!.earnedTees).toBe(0);
		expect(net.fittings.tees).toBe(0);
	});

	it('lays the same line twice', () => {
		const input = inputFor()!;
		expect(JSON.stringify(routeWanderingLine(input))).toBe(
			JSON.stringify(routeWanderingLine(inputFor()!))
		);
	});
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe('one seed, one answer', () => {
	it('routes the crescent yard the same way twice, and reads no seed to do it', () => {
		const crescent = crescentYard();
		const grid = trenchGrid(crescent, TRENCH_CELL_M);
		const passable = diggableMask(grid, crescent);
		// Three cells a trench may really open, taken in raster order so the run
		// under test is the same run however the fixture is written.
		const diggable: Array<{ col: number; row: number }> = [];
		for (let r = 4; r < grid.rows - 4 && diggable.length < 3; r += 9)
			for (let c = 4; c < grid.cols - 4 && diggable.length < 3; c += 11)
				if (passable[r * grid.cols + c]) diggable.push({ col: c, row: r });
		expect(diggable.length, 'the crescent yard has ground to dig').toBe(3);
		const input: DripInput = {
			zoneId: 'supply-under-test',
			grid,
			passable,
			source: diggable[0],
			emitters: diggable.slice(1),
			maxBands: 400,
			emitterLph: 0
		};
		const once = routeSupply(input, { yard: crescent })!;
		expect(once).not.toBeNull();
		const twice = routeSupply(input, { yard: crescent })!;
		const reseeded = routeSupply({ ...input, seed: SEED + 13 }, { yard: crescent })!;
		expect(JSON.stringify(twice.cells)).toBe(JSON.stringify(once.cells));
		expect(JSON.stringify(reseeded.cells)).toBe(JSON.stringify(once.cells));
		expect(validateNetwork(once, input, crescent)).toEqual([]);
	});

	it('finds one yard its grain once and hands the same field out again', () => {
		const crescent = crescentYard();
		expect(yardGrainField(crescent)).toBe(yardGrainField(crescent));
		expect(yardGrainField(crescent).grid.cellM).toBe(TRENCH_CELL_M);
	});
});
