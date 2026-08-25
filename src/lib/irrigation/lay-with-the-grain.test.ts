/**
 * What the grain is allowed to cost a route (T-021-02).
 *
 * T-021-01 found the grain of a piece of ground and priced being off it. The
 * answer this ticket settled on is: **the plan is minimally spanning, and
 * alignment never buys meters.** So `GRAIN_WEIGHT` ships at 0 — the multiplier
 * mechanism stays here, exported and exercised at an explicit weight, because
 * it is a knob and its arithmetic is worth pinning — and what the grain really
 * does costs nothing:
 *
 * - it settles DRAWS between routes that already cost the same (freespace.ts,
 *   `TIE_BAND`), and
 * - `installerScore` charges {@link TWIST_COST} for every degree a run turns
 *   that the ground itself did not turn under it, because a turn is a fitting
 *   somebody really glues.
 *
 * The control in every comparison here is the SAME router with the grain
 * priced at nothing — the same terminals, the same yard, the same
 * greedy-plus-refine tree, quoted in plain meters.
 */
import { describe, expect, it } from 'vitest';
import {
	GRAIN_SAMPLE_M,
	GRAIN_WEIGHT,
	legOffGrain,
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
import { degToRad, rectRing, ringRotated } from './geometry';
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

	it('charges nothing for a meter across the grain, and says what it would take', () => {
		expect(GRAIN_WEIGHT).toBe(0);
		// The proof the constant's comment carries: the on-grain way round a leg
		// `theta` off the grain lays sqrt(1 + sin 2theta) times the direct leg,
		// while the direct leg is quoted only 1 + w * sin^2(2 theta). At 45
		// degrees that reads 1.4142 < 1 + w, so nothing under sqrt(2) - 1 can
		// ever buy the dogleg, and anything over it charges a straight run
		// through open ground 41% of itself.
		expect(Math.SQRT2 - 1).toBeCloseTo(0.4142, 4);
		for (const w of [0, 0.1, 0.35, 0.41]) {
			const direct = grainLegCostM(grain, [5, 5], [15, 15], w);
			expect(direct, `w=${w} cannot buy the square dogleg`).toBeLessThan(
				Math.SQRT2 * Math.hypot(10, 10)
			);
		}
	});

	it('bills a leg along either family exactly what it lays', () => {
		// A rectangle's grain is its axes, so both of these are with it.
		expect(grainLegCostM(grain, [5, 5], [15, 5])).toBeCloseTo(10, 6);
		expect(grainLegCostM(grain, [5, 5], [5, 15])).toBeCloseTo(10, 6);
	});

	it('bills a leg dead between them what a weight says, and at the shipped weight that is nothing extra', () => {
		const a: Vec2 = [5, 5];
		const b: Vec2 = [15, 15];
		const legM = Math.hypot(10, 10);
		// The mechanism, priced by hand at a weight nobody ships.
		expect(grainLegCostM(grain, a, b, 0.35)).toBeCloseTo(legM * 1.35, 6);
		// What actually ships: plain meters, the same as along either family.
		expect(grainLegCostM(grain, a, b)).toBeCloseTo(legM, 6);
	});

	it('is the ticket formula and nothing else, at every angle', () => {
		// Read at an explicit weight: at the shipped 0 every angle bills its
		// meters, which would not tell the formula from a stub.
		const W = 0.35;
		for (const deg of [0, 7, 15, 22.5, 30, 45, 60, 75, 90, 128]) {
			const a: Vec2 = [20, 20];
			const b: Vec2 = [20 + 6 * Math.cos(degToRad(deg)), 20 + 6 * Math.sin(degToRad(deg))];
			const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
			// Six meters is three sampling steps, and the field is flat here, so
			// the integral and the midpoint answer are the same number.
			expect(grainLegCostM(grain, a, b, W)).toBeCloseTo(
				6 * (1 + W * offGrainCost(deg, grainOf(grain, mid))),
				6
			);
		}
	});

	it('never lets an on-grain way round buy itself meters', () => {
		const legM = Math.hypot(10, 10);
		// The square dogleg round a 45-degree leg lays sqrt(2) times the direct
		// leg. At the shipped weight the direct leg is quoted its own meters, so
		// the dogleg loses by the whole 41% — and it would still lose at any
		// weight under sqrt(2) - 1, which is why the experiment ended at zero.
		expect(grainLegCostM(grain, [5, 5], [15, 15])).toBeCloseTo(legM, 6);
		expect(Math.SQRT2 * legM).toBeGreaterThan(grainLegCostM(grain, [5, 5], [15, 15]));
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
		// Read at an explicit weight; at the shipped 0 both sides are just meters.
		const W = 0.35;
		const midpointOnly = legM * (1 + W * offGrainCost(bearing, grainOf(grain, mid)));
		const integrated = grainLegCostM(grain, a, b, W);
		expect(Math.abs(integrated - midpointOnly)).toBeGreaterThan(0.01);
		// However it is sampled, it can never leave the band the price allows.
		expect(integrated).toBeGreaterThanOrEqual(legM - 1e-9);
		expect(integrated).toBeLessThanOrEqual(legM * (1 + W) + 1e-9);
	});
});

// ---------------------------------------------------------------------------
// What the free space quotes
// ---------------------------------------------------------------------------

describe('the free space quotes the grain and lays the meters', () => {
	const yard = openYard(40, 40);

	it('quotes what it lays, on the grain and off it', () => {
		// The shipped weight is 0, so a run across the grain and a run along it
		// are both quoted their own meters. Nothing is spent on a bearing.
		const fs = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		expect(freeCost(fs, [5, 5], [15, 15])).toBeCloseTo(freeLength(fs, [5, 5], [15, 15]), 6);
		expect(freeCost(fs, [5, 5], [25, 5])).toBeCloseTo(freeLength(fs, [5, 5], [25, 5]), 6);
	});

	it('quotes a run above its meters off the grain where a weight is asked for', () => {
		// The mechanism still works, at a weight the router does not ship.
		const priced = freeSpaceFor(yard, { cellM: TRENCH_CELL_M, grainWeight: 0.35 });
		expect(freeCost(priced, [5, 5], [15, 15])).toBeCloseTo(
			freeLength(priced, [5, 5], [15, 15]) * 1.35,
			6
		);
		expect(freeCost(priced, [5, 5], [25, 5])).toBeCloseTo(freeLength(priced, [5, 5], [25, 5]), 6);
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
		const priced = freeSpaceFor(yard, { cellM: TRENCH_CELL_M, grainWeight: 0.35 });
		expect(priced).not.toBe(shipped);
		expect(freeSpaceFor(yard, { cellM: TRENCH_CELL_M })).toBe(shipped);
		// The shipped weight IS the control weight, so asking for zero explicitly
		// is asking for the same free space back.
		expect(freeSpaceFor(yard, { cellM: TRENCH_CELL_M, grainWeight: 0 })).toBe(shipped);
	});
});

// ---------------------------------------------------------------------------
// What the grain settles for free: a draw
// ---------------------------------------------------------------------------

describe('a draw goes to the grain', () => {
	/**
	 * A yard built so two routes are EXACTLY the same length and one lies better.
	 *
	 * Everything a route can touch is mirror-symmetric about `y = 20`: the yard
	 * rectangle, the keep-out square in the middle of it, and the two terminals
	 * on the axis. So any way round the square has a mirror image round the
	 * other side of it, laying the same meters to the last bit.
	 *
	 * The GRAIN is not symmetric: one tilted bed up at the top of the yard,
	 * nowhere near either route, leans the field. That is the whole fixture —
	 * two routes that cost the same, one of them more with the grain.
	 */
	const yard: Yard = {
		id: 'draw',
		name: 'A yard with two equal ways round',
		size: [40, 40],
		plots: [
			{
				id: 'tilted',
				name: 'Tilted bed',
				kind: 'bed',
				ring: ringRotated(rectRing(8, 2, 24, 4), [20, 4], 25)
			}
		],
		keepOuts: [rectRing(14, 14, 12, 12)],
		poc: [1, 1],
		supplyLpm: 30,
		soil: 'loam'
	};
	const A: Vec2 = [5, 20];
	const B: Vec2 = [35, 20];
	/** The same polyline, reflected in the axis of the fixture. */
	const mirrored = (points: Vec2[]): Vec2[] => points.map(([x, y]) => [x, 40 - y] as Vec2);
	const lengthOf = (points: Vec2[]): number => {
		let total = 0;
		for (let i = 1; i < points.length; i++)
			total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
		return total;
	};
	const offGrainM = (grain: ReturnType<typeof yardGrainField>, points: Vec2[]): number => {
		let total = 0;
		for (let i = 1; i < points.length; i++)
			total +=
				legOffGrain(grain, points[i - 1], points[i]) *
				Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
		return total;
	};

	it('takes the one lying with the grain, and lays no more meters for it', () => {
		const fs = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		const grain = yardGrainField(yard);
		const chosen = freePath(fs, A, B)!;
		expect(chosen, 'the fixture has a way round').not.toBeNull();
		const other = mirrored(chosen.points);
		// The route it did not take is a real route of exactly the same length:
		// that is what makes this a draw rather than a preference.
		expect(lengthOf(other)).toBeCloseTo(chosen.lengthM, 9);
		expect(freeLength(fs, A, B)).toBeCloseTo(chosen.lengthM, 9);
		// And of the two, the one carried is the one running fewer meters across
		// the grain.
		expect(offGrainM(grain, chosen.points)).toBeLessThan(offGrainM(grain, other) - 1e-9);
	});

	it('answers the same way every time it is asked', () => {
		const fs = freeSpaceFor(yard, { cellM: TRENCH_CELL_M });
		expect(JSON.stringify(freePath(fs, A, B))).toBe(JSON.stringify(freePath(fs, A, B)));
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
			let shippedScore = 0;
			let controlScore = 0;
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
				shippedScore += installerScore(shipped);
				controlScore += installerScore(control);
			}
			expect(ran).toBeGreaterThan(2);
			// A straight yard's grain IS its axes, and the grain buys no meters
			// anywhere, so the installer can never be worse off than the control.
			expect(shippedScore, `${name}: installer score against the control`).toBeLessThanOrEqual(
				controlScore + 1e-9
			);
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
