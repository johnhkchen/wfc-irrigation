/**
 * The wandering line, on the beds it was written for and on the two beds that
 * pin its edges: one that fits on a single coil, and one that does not.
 */
import { describe, expect, it } from 'vitest';
import { analyze } from './analysis';
import { auditDrip } from './hydraulic-audit';
import { DRIPPER_LPH, EMITTER_SPACING_M, MAX_DRIPPERS_PER_PLANT, PLANT_SPACING_M } from './catalog';
import { PIPE_CLASSES } from './components';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { rectRing } from './geometry';
import { materialize } from './materialize';
import { routeHeaderStrips } from './strips';
import { networkPolylines, tautNetworkM } from './taut';
import { tapPressureKPa } from './supply';
import type { DripNetwork, Hydrozone, Plant, Plot, Vec2, Yard } from './types';
import {
	MAX_WANDERING_BRANCHES,
	TWO_OPT_MAX_PASSES,
	WANDERING_LEGEND_WORDS,
	WANDERING_LINE_CLASS,
	drippersFor,
	isWanderingLine,
	routeWanderingLine,
	wanderingInputFor,
	wanderingTour
} from './wandering';
import { buildDripInput, scoreFor, solveDrip, validateNetwork } from './wfc';
import type { DripInput } from './wfc';

// ---------------------------------------------------------------------------
// A bed you can say the size of out loud
// ---------------------------------------------------------------------------

/**
 * A plain rectangular yard with one planted bed in it and the tap at the
 * top-left corner: nothing in the way, so what the numbers say is about the
 * tour and not about the obstacles.
 */
function bedYard(opts: {
	size: Vec2;
	bed: { x: number; y: number; w: number; h: number };
	plants: Plant[];
	poc: Vec2;
	soil?: Yard['soil'];
}): { yard: Yard; zone: Hydrozone } {
	const bed: Plot = {
		id: 'bed',
		name: 'The bed',
		kind: 'bed',
		ring: rectRing(opts.bed.x, opts.bed.y, opts.bed.w, opts.bed.h),
		plants: opts.plants
	};
	const yard: Yard = {
		id: 'bed-yard',
		name: 'Bed yard',
		size: opts.size,
		plots: [bed],
		poc: opts.poc,
		supplyLpm: 30,
		soil: opts.soil ?? 'loam'
	};
	const zone: Hydrozone = {
		id: 'z-bed',
		name: 'The bed',
		method: 'drip',
		plotIds: ['bed'],
		regimen: { minutes: 40, runsPerWeek: 3 }
	};
	return { yard, zone };
}

/** Two ranks of shrubs down a bed, `stepM` apart along each rank. */
function ranks(x0: number, count: number, stepM: number, ys: number[]): Plant[] {
	const out: Plant[] = [];
	for (const y of ys)
		for (let i = 0; i < count; i++)
			out.push({ at: [x0 + i * stepM, y], kind: 'shrub', flowLph: 4 });
	return out;
}

/** The zone's input and the line laid from it, or a loud failure. */
function lay(zone: Hydrozone, yard: Yard): { input: DripInput; net: DripNetwork } {
	const base = buildDripInput(zone, yard, { seed: 7 });
	const input = wanderingInputFor(base, zone, yard);
	if (!input) throw new Error(`${zone.id} is not a bed a wandering line will take`);
	const net = routeWanderingLine(input);
	if (!net) throw new Error(`${zone.id} laid no wandering line`);
	return { input, net };
}

// ---------------------------------------------------------------------------
// Drippers
// ---------------------------------------------------------------------------

describe('button drippers at the plants', () => {
	it('gives one dripper to anything a single button can water and two to the rest', () => {
		expect(drippersFor(2.2)).toBe(1); // a perennial
		expect(drippersFor(DRIPPER_LPH)).toBe(1); // a shrub, exactly
		expect(drippersFor(DRIPPER_LPH + 0.1)).toBe(2);
		expect(drippersFor(2 * DRIPPER_LPH)).toBe(2); // a tree
		// Two is the ceiling: past it the plant wants a bubbler, not more buttons.
		expect(drippersFor(10 * DRIPPER_LPH)).toBe(MAX_DRIPPERS_PER_PLANT);
	});

	it('asks each plant cell for what its drippers put out, and nothing else', () => {
		const zone = madronaZones.find((z) => z.id === 'z-side-bed')!;
		const input = wanderingInputFor(
			buildDripInput(zone, madronaYard, { seed: 7 }),
			zone,
			madronaYard
		)!;
		expect(input.emitters.length).toBe(input.plants.length);
		for (const e of input.emitters) {
			expect(e.lph! % DRIPPER_LPH).toBeCloseTo(0, 9);
			expect(e.lph!).toBeLessThanOrEqual(MAX_DRIPPERS_PER_PLANT * DRIPPER_LPH);
		}
		// The one tree in that bed is the one plant that gets a pair.
		const pairs = input.emitters.filter((e) => e.lph === 2 * DRIPPER_LPH);
		expect(pairs.length).toBe(1);
	});

	it('buys drippers on the parts list, not tape outlets', () => {
		const zone = madronaZones.find((z) => z.id === 'z-side-bed')!;
		const { net } = lay(zone, madronaYard);
		const system = materialize(net, zone, madronaYard);
		const kinds = new Set(system.devices.map((d) => d.kind));
		expect(kinds.has('emitter-pc')).toBe(true);
		expect(kinds.has('inline-tape')).toBe(false);
		// One device per dripper, each putting out one dripper's worth.
		expect(system.devices.filter((d) => d.kind === 'emitter-pc').length).toBe(
			net.wanderingLine!.drippers
		);
		for (const d of system.devices) expect(d.flowLph).toBeCloseTo(DRIPPER_LPH, 9);
	});
});

// ---------------------------------------------------------------------------
// The tour
// ---------------------------------------------------------------------------

describe('the tour', () => {
	/** Four plants at the corners of a unit square, portal at the first corner. */
	const square = (): Float64Array[] => {
		const pts: Vec2[] = [
			[0, 0],
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1]
		];
		return pts.map((a) => Float64Array.from(pts.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]))));
	};

	it('walks the square the way round rather than crossing itself', () => {
		// Nearest neighbour alone can leave the diagonal in; 2-opt takes it out.
		const tour = wanderingTour(square());
		expect(tour.length).toBe(4);
		const order = tour.join(',');
		expect(['0,1,2,3', '3,2,1,0']).toContain(order);
	});

	it('gives the same tour every time it is asked', () => {
		expect(wanderingTour(square())).toEqual(wanderingTour(square()));
	});

	it('caps its passes so convergence is a promise the clock can keep', () => {
		expect(TWO_OPT_MAX_PASSES).toBeGreaterThan(0);
		expect(Number.isInteger(TWO_OPT_MAX_PASSES)).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Zero tees by default, and the one that is earned
// ---------------------------------------------------------------------------

describe('a twenty-plant bed', () => {
	const { yard, zone } = bedYard({
		size: [22, 12],
		bed: { x: 4, y: 4, w: 11, h: 4 },
		plants: ranks(4.6, 10, 1.1, [5, 7]),
		poc: [1, 1]
	});

	it('ships as one line with no tees and no crosses', () => {
		const { net } = lay(zone, yard);
		expect(net.wanderingLine!.visits).toBe(20);
		expect(net.fittings.tees).toBe(0);
		expect(net.fittings.crosses).toBe(0);
		expect(net.wanderingLine!.branches).toBe(1);
		expect(net.wanderingLine!.earnedTees).toBe(0);
	});

	it('rasterizes to a network the validator accepts', () => {
		const { input, net } = lay(zone, yard);
		expect(validateNetwork(net, input, yard)).toEqual([]);
	});

	it('lays the same line every time, for the same seed', () => {
		const a = lay(zone, yard).net;
		const b = lay(zone, yard).net;
		expect(b.tautM).toBeCloseTo(a.tautM!, 9);
		expect(b.cells.map((c) => `${c.col},${c.row},${c.connections}`)).toEqual(
			a.cells.map((c) => `${c.col},${c.row},${c.connections}`)
		);
	});

	it('stays inside what a half-inch lateral may run', () => {
		const { net } = lay(zone, yard);
		expect(net.tautM!).toBeLessThanOrEqual(PIPE_CLASSES[WANDERING_LINE_CLASS].maxRunM);
	});
});

describe('a bed too long for one coil', () => {
	// One long rank down a border: 70 m of walking, where a half-inch lateral
	// may run 60. Nothing else about it is awkward — the point is the length.
	const { yard, zone } = bedYard({
		size: [76, 10],
		bed: { x: 3, y: 4, w: 70, h: 2 },
		plants: ranks(3.5, 36, 2, [5]),
		poc: [38, 1]
	});

	it('cuts the tour once, and buys exactly one tee for it', () => {
		const { input, net } = lay(zone, yard);
		expect(net.wanderingLine!.branches).toBe(2);
		expect(net.wanderingLine!.earnedTees).toBe(1);
		expect(net.fittings.tees).toBe(1);
		expect(net.fittings.crosses).toBe(0);
		expect(validateNetwork(net, input, yard)).toEqual([]);
	});

	it('says out loud that one line would not have held', () => {
		const { net } = lay(zone, yard);
		expect(net.notes.join(' ')).toMatch(/1 tee earned/);
		expect(net.notes.join(' ')).toMatch(/one line would not hold/);
		expect(net.notes.join(' ')).toMatch(/too long/);
	});

	it('never cuts a tour into more branches than the ladder has rungs', () => {
		expect(MAX_WANDERING_BRANCHES).toBe(2);
	});
});

// ---------------------------------------------------------------------------
// What the router refuses
// ---------------------------------------------------------------------------

describe('what a wandering line will not take', () => {
	it('refuses a bed nobody has planted — that bed is uniform ground', () => {
		const zone = madronaZones.find((z) => z.id === 'z-west-bed')!;
		const base = buildDripInput(zone, madronaYard, { seed: 7 });
		expect(wanderingInputFor(base, zone, madronaYard)).toBeNull();
	});

	it('refuses a zone of tree wells — a well is one plant with a bubbler in it', () => {
		const zone = madronaZones.find((z) => z.id === 'z-trees')!;
		const base = buildDripInput(zone, madronaYard, { seed: 7 });
		expect(wanderingInputFor(base, zone, madronaYard)).toBeNull();
	});

	it('refuses a planting tighter than one routing cell', () => {
		// Vegetables stand a nursery 0.4 m apart and a clay bed routes on a 0.5 m
		// cell, so two of them share one cell — and one cell cannot carry two
		// drippers. That bed wants tape, and tape is what it keeps.
		const step = PLANT_SPACING_M.vegetable;
		expect(step).toBeLessThan(EMITTER_SPACING_M.clay);
		const plants: Plant[] = [];
		for (let r = 0; r < 8; r++)
			for (let c = 0; c < 12; c++)
				plants.push({ at: [5 + c * step, 5 + r * step], kind: 'vegetable', flowLph: 2.2 });
		const { yard, zone } = bedYard({
			size: [16, 12],
			bed: { x: 4.5, y: 4.5, w: 6, h: 4 },
			plants,
			poc: [1, 1],
			soil: 'clay'
		});
		expect(wanderingInputFor(buildDripInput(zone, yard, { seed: 7 }), zone, yard)).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// Selection: the best-of set
// ---------------------------------------------------------------------------

/** What each router costs this bed, by the price list every selector reads. */
function priced(zone: Hydrozone, yard: Yard): { wander: number; strips: number; wfc: number } {
	const base = buildDripInput(zone, yard, { seed: 7 });
	const input = wanderingInputFor(base, zone, yard)!;
	const wanderNet = routeWanderingLine(input)!;
	const stripNet = routeHeaderStrips(base)!;
	const wfcNet = solveDrip(base);
	return {
		wander: scoreFor(input, wanderNet),
		strips: scoreFor(base, stripNet),
		wfc: wfcNet ? scoreFor(base, wfcNet) : Infinity
	};
}

describe('which layout the installer would rather build', () => {
	it('wins the crescent bed with plants', () => {
		const yard = crescentYard();
		const zone = crescentZones().find((z) => z.id === 'z-crescent-bed')!;
		const { wander, strips, wfc } = priced(zone, yard);
		expect(wander).toBeLessThan(strips);
		expect(wander).toBeLessThan(wfc);
	});

	it('wins the ornamental madrona side bed', () => {
		const zone = madronaZones.find((z) => z.id === 'z-side-bed')!;
		const { wander, strips, wfc } = priced(zone, madronaYard);
		expect(wander).toBeLessThan(strips);
		expect(wander).toBeLessThan(wfc);
	});

	it('leaves the raised vegetable bed to the strips, which is the control', () => {
		const zone = madronaZones.find((z) => z.id === 'z-west-bed')!;
		const base = buildDripInput(zone, madronaYard, { seed: 7 });
		// Nothing is named in there, so there is no tour to lay and no choice to
		// make: strips is what that bed got before this router existed and what
		// it gets now.
		expect(wanderingInputFor(base, zone, madronaYard)).toBeNull();
		expect(routeHeaderStrips(base)).not.toBeNull();
	});
});

// ---------------------------------------------------------------------------
// The water, and the pressure
// ---------------------------------------------------------------------------

describe('what the plants actually get', () => {
	const beds: Array<{ what: string; zone: Hydrozone; yard: Yard }> = [
		{
			what: 'the crescent bed',
			zone: crescentZones().find((z) => z.id === 'z-crescent-bed')!,
			yard: crescentYard()
		},
		{
			what: 'the madrona side bed',
			zone: madronaZones.find((z) => z.id === 'z-side-bed')!,
			yard: madronaYard
		}
	];

	for (const { what, zone, yard } of beds) {
		it(`waters every plant in ${what}`, () => {
			const { net } = lay(zone, yard);
			const report = analyze(yard, [zone], [], [net]);
			const stats = report.zones.find((z) => z.zoneId === zone.id)!;
			expect(stats.plantWater).toBeDefined();
			expect(stats.plantWater!.watered).toBe(stats.plantWater!.total);
		});

		it(`passes the hydraulic audit in ${what}`, () => {
			const { net } = lay(zone, yard);
			const system = materialize(net, zone, yard);
			const audit = auditDrip(system, yard, tapPressureKPa(yard));
			expect(audit.violations).toEqual([]);
		});

		it(`validates and carries a smooth planned polyline in ${what}`, () => {
			const { input, net } = lay(zone, yard);
			expect(validateNetwork(net, input, yard)).toEqual([]);
			expect(isWanderingLine(net)).toBe(true);
			// One coil, one route: the drawing and the parts list read the curve
			// that was planned rather than the raster staircase under it.
			expect(net.routes!.length).toBe(1);
			const drawn = networkPolylines(net, yard);
			expect(drawn.length).toBe(1);
			expect(drawn[0]).toEqual(net.routes![0].points);
			expect(tautNetworkM(net, yard)).toBeCloseTo(net.tautM!, 6);
		});

		it(`buys no fitting it did not earn in ${what}`, () => {
			const { net } = lay(zone, yard);
			// The invariant: the only junctions in a wandering line are the ones
			// the ladder cut, and on a bed this size it cut none.
			expect(net.fittings.tees).toBe(net.wanderingLine!.earnedTees);
			expect(net.fittings.crosses).toBe(0);
			expect(net.wanderingLine!.earnedTees).toBe(0);
		});
	}
});

describe('how the drawing names it', () => {
	it('says what it is in the words a visitor would use', () => {
		expect(WANDERING_LEGEND_WORDS).toBe('drip line, drippers at plants');
	});
});
