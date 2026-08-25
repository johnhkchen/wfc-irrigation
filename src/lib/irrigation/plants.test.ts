/**
 * Plants on the plan (T-020-01): the point-target model, the suggestion layer
 * that fills a bed at nursery spacing, the rows that meet the plants they pass,
 * and the promise that a yard nobody has planted is exactly what it was.
 */
import { describe, expect, it } from 'vitest';
import type { DripNetwork, Hydrozone, Plant, Plot, Vec2, Yard } from './types';
import { E, W } from './types';
import { analyze } from './analysis';
import { EMITTER_LPH, PLANT_FLOW_LPH, PLANT_SPACING_M, TARGET_TOLERANCE } from './catalog';
import { TAPE_SPEC } from './components';
import { dist, pointInRing, rectRing } from './geometry';
import {
	isPlantMode,
	plantWantL,
	plantsOf,
	plotWantL,
	snapRowToPlants,
	suggestPlants
} from './plants';
import { layoutTape } from './tape';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { madronaYard } from './fixtures/madrona-yard';
import { hillyYard } from './fixtures/hilly-yard';
import { sampleYard } from './fixtures/sample-yard';
import { buildDripInput } from './wfc';
import { routeHeaderStrips } from './strips';

const bedPlot = (id: string, ring: Vec2[], plants?: Plant[]): Plot => ({
	id,
	name: id,
	kind: 'bed',
	ring: ring as [number, number][],
	...(plants ? { plants } : {})
});

/** A one-bed yard with a generous tap, loam, no slope. */
function bedYard(plot: Plot, size: Vec2 = [10, 10]): Yard {
	return {
		id: 'y',
		name: 'Test yard',
		size,
		plots: [plot],
		poc: [0.2, 0.2],
		supplyLpm: 100,
		soil: 'loam'
	};
}

const dripZone = (plotIds: string[], minutes = 60, runsPerWeek = 2): Hydrozone => ({
	id: 'z',
	name: 'The bed',
	method: 'drip',
	plotIds,
	regimen: { minutes, runsPerWeek }
});

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

describe('a plant is a point that wants water', () => {
	it('asks for its flow times the runtime, in liters a week', () => {
		const plant: Plant = { at: [1, 1], kind: 'shrub', flowLph: 4 };
		// 4 Lph for half an hour, three times a week.
		expect(plantWantL(plant, { minutes: 30, runsPerWeek: 3 })).toBeCloseTo(6, 9);
		expect(plantWantL(plant, { minutes: 0, runsPerWeek: 3 })).toBe(0);
	});

	it('adds a plot up, and says whether the plot waters points at all', () => {
		const plain = bedPlot('plain', rectRing(0, 0, 4, 2) as Vec2[]);
		const planted = bedPlot('planted', rectRing(0, 0, 4, 2) as Vec2[], [
			{ at: [1, 1], kind: 'shrub', flowLph: 4 },
			{ at: [3, 1], kind: 'perennial', flowLph: 2 }
		]);
		expect(isPlantMode(plain)).toBe(false);
		expect(plantsOf(plain)).toEqual([]);
		expect(isPlantMode(planted)).toBe(true);
		// (4 + 2) Lph for one hour, twice a week.
		expect(plotWantL(planted, { minutes: 60, runsPerWeek: 2 })).toBeCloseTo(12, 9);
	});

	it('prices every kind the catalog names, thirstiest tree first', () => {
		expect(PLANT_FLOW_LPH.tree).toBe(2 * EMITTER_LPH);
		expect(PLANT_FLOW_LPH.shrub).toBe(EMITTER_LPH);
		expect(PLANT_FLOW_LPH.perennial).toBe(TAPE_SPEC.emitterLph);
		// A tree gets its canopy; vegetables and groundcover go in tight.
		expect(PLANT_SPACING_M.tree).toBeGreaterThan(PLANT_SPACING_M.shrub);
		expect(PLANT_SPACING_M.shrub).toBeGreaterThan(PLANT_SPACING_M.perennial);
		expect(PLANT_SPACING_M.groundcover).toBeLessThan(PLANT_SPACING_M.vegetable);
	});
});

// ---------------------------------------------------------------------------
// Suggesting a planting
// ---------------------------------------------------------------------------

describe('the planting layer can fill a bed', () => {
	const plot = bedPlot('bed', rectRing(1, 1, 6, 4) as Vec2[]);

	it('plants the class it is asked for, inside the ring, at its spacing', () => {
		const plants = suggestPlants(plot, 'natives', 7);
		expect(plants.length).toBeGreaterThan(10);
		for (const p of plants) {
			expect(p.kind).toBe('shrub');
			expect(p.flowLph).toBe(PLANT_FLOW_LPH.shrub);
			expect(pointInRing(p.at, plot.ring), `${p.at} in the bed`).toBe(true);
		}
		// Nothing is planted on top of anything else: the quincunx plus a jitter
		// of at most a fifth of the spacing keeps every pair well apart.
		const spacing = PLANT_SPACING_M.shrub;
		for (let i = 0; i < plants.length; i++) {
			for (let j = i + 1; j < plants.length; j++) {
				expect(dist(plants[i].at, plants[j].at)).toBeGreaterThan(0.5 * spacing);
			}
		}
	});

	it('gives the same bed the same planting, seed for seed', () => {
		expect(suggestPlants(plot, 'perennials', 3)).toEqual(suggestPlants(plot, 'perennials', 3));
		expect(suggestPlants(plot, 'perennials', 3)).not.toEqual(suggestPlants(plot, 'perennials', 4));
	});

	it('plants a vegetable bed tighter than a shrub bed', () => {
		const veg = suggestPlants(plot, 'vegetables', 5);
		const shrubs = suggestPlants(plot, 'natives', 5);
		expect(veg[0].kind).toBe('vegetable');
		expect(veg.length).toBeGreaterThan(shrubs.length);
	});

	it('takes a spacing and a kind when the class is not the whole story', () => {
		const wide = suggestPlants(plot, 'natives', 5, { kind: 'tree', spacingM: 3, flowLph: 12 });
		expect(wide.every((p) => p.kind === 'tree' && p.flowLph === 12)).toBe(true);
		expect(wide.length).toBeLessThan(suggestPlants(plot, 'natives', 5).length);
	});

	it('refuses anything that is not a bed', () => {
		const lawn: Plot = { id: 'l', name: 'Lawn', kind: 'lawn', ring: rectRing(0, 0, 5, 5) };
		expect(() => suggestPlants(lawn, 'lawn', 1)).toThrow(/not a bed/);
	});
});

// ---------------------------------------------------------------------------
// Rows meet plants
// ---------------------------------------------------------------------------

describe('a row of outlets meets the plants it passes', () => {
	const spacing = 0.4;

	it('slides an outlet onto a plant it is nearly at, and leaves the rest alone', () => {
		const points: Vec2[] = [
			[0, 0],
			[0.4, 0],
			[0.8, 0],
			[1.2, 0]
		];
		const plants: Plant[] = [
			// 0.15 m off the second outlet: inside half a spacing, so it moves.
			{ at: [0.55, 0.05], kind: 'shrub', flowLph: 4 },
			// 0.9 m from anything: too far, nothing moves for it.
			{ at: [2.4, 0], kind: 'shrub', flowLph: 4 }
		];
		const snapped = snapRowToPlants(points, plants, spacing);
		expect(snapped).toHaveLength(points.length);
		expect(snapped[1]).toEqual([0.55, 0.05]);
		expect(snapped[0]).toEqual([0, 0]);
		expect(snapped[2]).toEqual([0.8, 0]);
		expect(snapped[3]).toEqual([1.2, 0]);
	});

	it('gives one plant one outlet, never two', () => {
		const points: Vec2[] = [
			[1, 0],
			[1.1, 0]
		];
		const plants: Plant[] = [{ at: [1.05, 0], kind: 'shrub', flowLph: 4 }];
		const snapped = snapRowToPlants(points, plants, spacing);
		// The first outlet claims it; the second stays where the spacing put it.
		expect(snapped[0]).toEqual([1.05, 0]);
		expect(snapped[1]).toEqual([1.1, 0]);
	});

	it('hands an unplanted row straight back', () => {
		const points: Vec2[] = [
			[0, 0],
			[0.4, 0]
		];
		expect(snapRowToPlants(points, [], spacing)).toEqual(points);
	});

	it('lays the tape outlets at the plants of a planted bed', () => {
		const ring = rectRing(1, 1, 6, 1.2) as Vec2[];
		// Plants a hair off where the even spacing would put an outlet.
		// Row 1 of 3 runs at y = 1.6, with outlets every 0.3 m from x = 1.15.
		const plants: Plant[] = [
			{ at: [2.06, 1.62], kind: 'shrub', flowLph: 4 },
			{ at: [4.16, 1.58], kind: 'shrub', flowLph: 4 }
		];
		const plain = bedPlot('plain', ring);
		const planted = bedPlot('plain', ring, plants);
		const zone = dripZone(['plain']);

		const before = layoutTape(plain, zone, bedYard(plain));
		const after = layoutTape(planted, zone, bedYard(planted));

		// Same rows, same outlet count — only where the water comes out moved.
		expect(after.rows).toEqual(before.rows);
		expect(after.emitterCount).toBe(before.emitterCount);
		const at = after.system.devices.map((d) => d.at);
		for (const plant of plants) {
			expect(at, `an outlet at ${plant.at}`).toContainEqual(plant.at);
		}
		// And nothing moved further than half an emitter spacing to get there.
		const moved = after.system.devices.filter((d, i) => {
			const was = before.system.devices[i].at;
			return d.at[0] !== was[0] || d.at[1] !== was[1];
		});
		expect(moved.length).toBe(plants.length);
		for (const d of moved) {
			const i = after.system.devices.indexOf(d);
			expect(dist(d.at, before.system.devices[i].at)).toBeLessThanOrEqual(
				TAPE_SPEC.emitterSpacingM / 2
			);
		}
		expect(after.notes.some((n) => n.includes('laid at the plant'))).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// The demand model
// ---------------------------------------------------------------------------

/**
 * A hand-built one-row network whose emitters sit at the given points. The
 * points must BE cell centers — analysis reads a cell's center, not the point
 * that named it, so a test that wants an emitter somewhere has to say where the
 * cell is (0.1, 0.3, 0.5 ... at the default 0.2 m cell).
 */
function netAt(points: Vec2[], cellM = 0.2, lph = TAPE_SPEC.emitterLph): DripNetwork {
	return {
		zoneId: 'z',
		grid: { origin: [0, 0], cellM, cols: 50, rows: 50 },
		source: { col: 0, row: 0 },
		cells: points.map((p, i) => ({
			col: Math.round(p[0] / cellM - 0.5),
			row: Math.round(p[1] / cellM - 0.5),
			connections: i === 0 ? E : i === points.length - 1 ? W : E | W,
			band: i,
			emitter: true,
			emitterLph: lph
		})),
		emitterLph: lph,
		tubingM: points.length * cellM,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

describe('a bed with plants is point demand', () => {
	// Three plants, each with an emitter cell right beside it, plus one plant
	// off on its own that nothing reaches.
	const plants: Plant[] = [
		{ at: [1.0, 1.0], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
		{ at: [2.0, 1.0], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
		{ at: [3.0, 1.0], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
		{ at: [7.0, 1.0], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub }
	];
	const plot = bedPlot('bed', rectRing(0.4, 0.4, 8, 1.6) as Vec2[], plants);
	const yard = bedYard(plot);
	const zone = dripZone(['bed']);
	// Two 2.2 Lph outlets beside each of the first three plants; the run stops
	// short of the fourth.
	const emitters: Vec2[] = [
		[0.9, 1.1],
		[1.1, 1.1],
		[1.9, 1.1],
		[2.1, 1.1],
		[2.9, 1.1],
		[3.1, 1.1]
	];
	const report = analyze(yard, [zone], [], [netAt(emitters)], { cellM: 0.1 });
	const stats = report.zones[0];

	it('scores every plant, and says how many got a full drink', () => {
		expect(stats.plantWater).toBeDefined();
		const tally = stats.plantWater!;
		expect(tally.total).toBe(4);
		expect(tally.watered).toBe(3);
		expect(stats.notes).toContain('3 of 4 plants fully watered');
		// One hour, twice a week, 4 Lph each.
		expect(tally.wantedLPerWeek).toBeCloseTo(4 * 8, 6);
		expect(tally.plants.map((p) => p.plotId)).toEqual(['bed', 'bed', 'bed', 'bed']);
		expect(tally.plants.map((p) => p.index)).toEqual([0, 1, 2, 3]);
	});

	it('gives each plant what the emitters near it actually put out', () => {
		const tally = stats.plantWater!;
		// Two 2.2 Lph outlets, one hour, twice a week = 8.8 L; it wants 8 L.
		expect(tally.plants[0].gotL).toBeCloseTo(8.8, 6);
		expect(tally.plants[0].share).toBeCloseTo(1.1, 6);
		expect(tally.plants[0].watered).toBe(true);
		expect(tally.plants[3].gotL).toBe(0);
		expect(tally.plants[3].share).toBe(0);
		expect(tally.plants[3].watered).toBe(false);
		// Nothing is invented: what reached the plants is what the hardware put
		// out, and the zone's liters are unchanged by the move.
		expect(tally.gotLPerWeek).toBeCloseTo(stats.litersPerWeek, 6);
	});

	it('a plant just inside the tolerance still counts as watered', () => {
		const thirsty: Plant[] = [
			{ at: [1.1, 1.1], kind: 'shrub', flowLph: 4.4 / (1 - TARGET_TOLERANCE) / 2 }
		];
		const p = bedPlot('bed', rectRing(0.4, 0.4, 8, 1.6) as Vec2[], thirsty);
		const only = analyze(bedYard(p), [dripZone(['bed'])], [], [netAt([[1.1, 1.1]])], {
			cellM: 0.1
		});
		const t = only.zones[0].plantWater!;
		expect(t.plants[0].share).toBeCloseTo(1 - TARGET_TOLERANCE, 6);
		expect(t.watered).toBe(1);
	});

	it('waters the plant, not the cell the router happened to pick', () => {
		// One emitter, 0.2 m off a plant. In plant mode its cone is drawn at the
		// plant; with the plants taken away it stays where the router put it.
		const at: Vec2 = [0.9, 1.1];
		const one = bedPlot('bed', rectRing(0.4, 0.4, 8, 1.6) as Vec2[], [
			{ at, kind: 'shrub', flowLph: 4 }
		]);
		const bare = bedPlot('bed', rectRing(0.4, 0.4, 8, 1.6) as Vec2[]);
		const net = netAt([[1.1, 1.1]]);
		const mm = (y: Yard) => {
			const g = analyze(y, [dripZone(['bed'])], [], [net], { cellM: 0.05 }).grid;
			const idx = (p: Vec2) => Math.floor(p[1] / g.cellM) * g.cols + Math.floor(p[0] / g.cellM);
			return { atPlant: g.mmPerWeek[idx(at)], atCell: g.mmPerWeek[idx([1.1, 1.1])] };
		};
		const planted = mm(bedYard(one));
		const plain = mm(bedYard(bare));
		expect(planted.atPlant).toBeGreaterThan(plain.atPlant);
		expect(planted.atCell).toBeLessThan(plain.atCell);
		// The peak follows the water: it is over the plant now, not over the cell.
		expect(planted.atPlant).toBeGreaterThan(planted.atCell);
		expect(plain.atCell).toBeGreaterThan(plain.atPlant);
	});
});

// ---------------------------------------------------------------------------
// Regression: a yard nobody planted is what it always was
// ---------------------------------------------------------------------------

describe('unplanted yards are untouched', () => {
	it('names no plants in the sample or hilly fixtures', () => {
		for (const yard of [sampleYard, hillyYard]) {
			for (const plot of yard.plots) {
				expect(plot.plants, `${yard.id}/${plot.id}`).toBeUndefined();
			}
		}
	});

	it('reports no plant tally, and an empty list reads as none at all', () => {
		const zones: Hydrozone[] = [
			{
				id: 'z-bed',
				name: 'Fence bed',
				method: 'drip',
				plotIds: ['fence-bed'],
				regimen: { minutes: 40, runsPerWeek: 3 }
			}
		];
		const bed = sampleYard.plots.find((p) => p.id === 'fence-bed')!;
		const input = buildDripInput(zones[0], sampleYard, { seed: 7 });
		const net = routeHeaderStrips(input)!;
		expect(net).not.toBeNull();

		const before = analyze(sampleYard, zones, [], [net]);
		expect(before.zones.every((z) => z.plantWater === undefined)).toBe(true);

		// Saying "no plants" out loud is the same as not saying anything.
		const emptied: Yard = {
			...sampleYard,
			plots: sampleYard.plots.map((p) => (p.id === bed.id ? { ...p, plants: [] } : p))
		};
		const after = analyze(emptied, zones, [], [net]);
		expect(JSON.stringify(after.zones)).toEqual(JSON.stringify(before.zones));
		expect(Array.from(after.grid.mmPerWeek)).toEqual(Array.from(before.grid.mmPerWeek));
	});
});

// ---------------------------------------------------------------------------
// The shipped beds
// ---------------------------------------------------------------------------

describe('the fixtures that were planted', () => {
	it('stands the crescent border in two ranks inside its own bed', () => {
		const bed = crescentYard().plots.find((p) => p.id === 'crescent-bed')!;
		const plants = plantsOf(bed);
		expect(plants.length).toBeGreaterThan(10);
		for (const p of plants) {
			expect(pointInRing(p.at, bed.ring), `${p.at} in the crescent`).toBe(true);
		}
		// Shrubs at the back, flowers in front, nothing closer than a spade width.
		expect(new Set(plants.map((p) => p.kind))).toEqual(new Set(['shrub', 'perennial']));
		for (let i = 0; i < plants.length; i++) {
			for (let j = i + 1; j < plants.length; j++) {
				expect(dist(plants[i].at, plants[j].at)).toBeGreaterThan(0.6);
			}
		}
	});

	it('plants the madrona side bed and leaves the raised veg bed bare', () => {
		const side = madronaYard.plots.find((p) => p.id === 'side-bed')!;
		const west = madronaYard.plots.find((p) => p.id === 'west-bed')!;
		expect(plantsOf(side).length).toBeGreaterThan(10);
		for (const p of plantsOf(side)) {
			expect(pointInRing(p.at, side.ring), `${p.at} in the side bed`).toBe(true);
		}
		expect(plantsOf(west)).toEqual([]);
	});

	it('waters the crescent border, plant by plant', { timeout: 60_000 }, () => {
		const yard = crescentYard();
		const zones = crescentZones();
		const zone = zones.find((z) => z.id === 'z-crescent-bed')!;
		const input = buildDripInput(zone, yard, { seed: 3 });
		const net = routeHeaderStrips(input);
		expect(net).not.toBeNull();

		const stats = analyze(yard, [zone], [], [net!]).zones[0];
		const tally = stats.plantWater!;
		expect(tally.total).toBe(plantsOf(yard.plots.find((p) => p.id === 'crescent-bed')!).length);
		// The bed is laid at the soil's emitter spacing, so every plant in it has
		// a dripline outlet within a wetted radius: all of them drink.
		expect(tally.watered).toBe(tally.total);
		expect(stats.notes).toContain(`${tally.total} of ${tally.total} plants fully watered`);
		expect(tally.gotLPerWeek).toBeGreaterThan(tally.wantedLPerWeek);
	});
});
