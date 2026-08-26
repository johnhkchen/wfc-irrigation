import { describe, expect, it } from 'vitest';
import type {
	DripCell,
	DripNetwork,
	Hydrozone,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	Yard
} from './types';
import { N, S } from './types';
import { headModel } from './catalog';
import { rectRing } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { analyze, sprinklerRateAt } from './analysis';

const SPRAY = headModel('spray-15');
const R = SPRAY.radiusM;

function makeHead(
	id: string,
	zoneId: string,
	at: Vec2,
	arcStartDeg = 0,
	arcDeg = 360,
	plotId = 'lawn'
): SprinklerHead {
	return {
		id,
		zoneId,
		plotId,
		at,
		modelId: SPRAY.id,
		radiusM: R,
		arcStartDeg,
		arcDeg,
		flowLpm: (SPRAY.fullCircleFlowLpm * arcDeg) / 360
	};
}

function makeLayout(zoneId: string, heads: SprinklerHead[]): SprinklerLayout {
	return { zoneId, modelId: SPRAY.id, heads, rows: [], spacingM: R, notes: [] };
}

/** One-plot synthetic yard (loam, generous tap). */
function lawnYard(size: Vec2, ring: Vec2[], kind: 'lawn' | 'bed' = 'lawn'): Yard {
	return {
		id: 'y',
		name: 'Test yard',
		size,
		plots: [{ id: 'lawn', name: 'Plot', kind, ring: ring as [number, number][] }],
		poc: [0, 0],
		supplyLpm: 100,
		soil: 'loam'
	};
}

function sprayZone(id: string, minutes: number, runsPerWeek: number): Hydrozone {
	return { id, name: id, method: 'spray', plotIds: ['lawn'], regimen: { minutes, runsPerWeek } };
}

describe('sprinklerRateAt', () => {
	it('full-circle head: triangular falloff, zero beyond the radius', () => {
		const head = makeHead('h', 'z', [0, 0]);
		const atCenter = sprinklerRateAt([0, 0], head);
		const atMid = sprinklerRateAt([0.7 * R, 0], head);
		expect(atCenter).toBeGreaterThan(atMid);
		expect(atMid).toBeGreaterThan(0);
		expect(sprinklerRateAt([1.01 * R, 0], head)).toBe(0);
	});

	it('quarter-arc head waters inside its arc only', () => {
		const head = makeHead('h', 'z', [0, 0], 0, 90);
		// 45 deg clockwise-on-screen from +x = down-right.
		const d = 0.5 * R;
		expect(
			sprinklerRateAt([d * Math.cos(Math.PI / 4), d * Math.sin(Math.PI / 4)], head)
		).toBeGreaterThan(0);
		expect(sprinklerRateAt([-d, 0], head)).toBe(0); // direction 180
	});
});

describe('calibration', () => {
	it('4 heads at exactly R spacing give ~spec precip rate and a near-flat field', () => {
		const corners: Vec2[] = [
			[0, 0],
			[R, 0],
			[0, R],
			[R, R]
		];
		const heads = corners.map((at, i) => makeHead(`h${i}`, 'z', at));
		const rateSum = (p: Vec2): number => heads.reduce((s, h) => s + sprinklerRateAt(p, h), 0);

		// Mean over the enclosed R x R square, sampled every 0.1 m.
		const step = 0.1;
		const n = Math.round(R / step);
		let sum = 0;
		for (let a = 0; a < n; a++) {
			for (let b = 0; b < n; b++) sum += rateSum([(a + 0.5) * step, (b + 0.5) * step]);
		}
		const mean = sum / (n * n);
		expect(Math.abs(mean - SPRAY.precipMmPerHr) / SPRAY.precipMmPerHr).toBeLessThan(0.15);

		// Head-to-head uniformity, loosely: center vs corner average within 30%.
		const center = rateSum([R / 2, R / 2]);
		const cornerAvg = corners.reduce((s, c) => s + rateSum(c), 0) / corners.length;
		expect(Math.abs(center - cornerAvg) / cornerAvg).toBeLessThan(0.3);
	});
});

describe('drip volume conservation', () => {
	it('grid sum of mm * cell area matches the zone liters within 10%', () => {
		const yard = lawnYard([6, 6], rectRing(1, 1, 4, 4), 'bed');
		const zone: Hydrozone = {
			id: 'z-drip',
			name: 'Bed',
			method: 'drip',
			plotIds: ['lawn'],
			regimen: { minutes: 60, runsPerWeek: 2 }
		};
		// 3 emitters on a 1 m grid, all well inside the bed (>= 0.5 m from edges;
		// loam wetted radius is 0.35 m).
		const cells: DripCell[] = [
			{ col: 0, row: 1, connections: 2, band: 0, emitter: true },
			{ col: 1, row: 1, connections: 10, band: 1, emitter: true },
			{ col: 2, row: 1, connections: 8, band: 2, emitter: true }
		];
		const net: DripNetwork = {
			zoneId: 'z-drip',
			grid: { origin: [1, 1], cellM: 1, cols: 3, rows: 3 },
			source: { col: 0, row: 1 },
			cells,
			emitterLph: 4,
			tubingM: 2,
			fittings: { elbows: 0, tees: 2, crosses: 0 },
			attempts: 1,
			notes: []
		};

		const cellM = 0.05; // fine grid so the sampled cone integrates accurately
		const report = analyze(yard, [zone], [], [net], { cellM });
		const stats = report.zones[0];
		// 3 emitters * 4 Lph * 1 h * 2 runs = 24 L
		expect(stats.litersPerWeek).toBeCloseTo(24, 6);

		let landed = 0;
		for (const mm of report.grid.mmPerWeek) {
			if (Number.isFinite(mm)) landed += mm * cellM * cellM; // mm * m^2 == liters
		}
		expect(Math.abs(landed - stats.litersPerWeek) / stats.litersPerWeek).toBeLessThan(0.1);
	});
});

describe('distribution uniformity', () => {
	it('a head-to-head cell is nearly uniform: duLq ~= 1', () => {
		// Lawn is exactly the cell enclosed by 4 full-circle heads at R spacing.
		const yard = lawnYard([3 * R, 3 * R], rectRing(R, R, R, R));
		const zone = sprayZone('z', 15, 3);
		const heads = (
			[
				[R, R],
				[2 * R, R],
				[R, 2 * R],
				[2 * R, 2 * R]
			] as Vec2[]
		).map((at, i) => makeHead(`h${i}`, 'z', at));
		const report = analyze(yard, [zone], [makeLayout('z', heads)], []);
		const du = report.zones[0].duLq;
		expect(du).toBeGreaterThan(0.85);
		expect(du).toBeLessThanOrEqual(1.000001);
	});

	it('a field with a dry quarter has duLq notably below 1', () => {
		// One head reaches only ~3/4 of a strip lawn; the far quarter stays dry.
		const yard = lawnYard([14, 6], rectRing(1, 1, 2 * R, R / 2));
		const zone = sprayZone('z', 15, 3);
		const head = makeHead('h', 'z', [1 + R / 2, 1 + R / 4]);
		const report = analyze(yard, [zone], [makeLayout('z', [head])], []);
		expect(report.zones[0].duLq).toBeLessThan(0.5);
	});
});

describe('analyze end-to-end on the sample yard', () => {
	// 3 full-circle heads across the west front lawn (12.5 Lpm each = 37.5 > the
	// 30 Lpm tap), plus a hand-built 3-cell drip run down the fence bed.
	const frontHeads = (
		[
			[4, 3.5],
			[8.6, 3.5],
			[13.2, 3.5]
		] as Vec2[]
	).map((at, i) => makeHead(`f${i}`, 'z-front', at, 0, 360, 'front-lawn-w'));
	const bedCells: DripCell[] = [
		{ col: 1, row: 2, connections: S, band: 0, emitter: true },
		{ col: 1, row: 3, connections: N | S, band: 1, emitter: true },
		{ col: 1, row: 4, connections: N, band: 2, emitter: true }
	];
	const bedNet: DripNetwork = {
		zoneId: 'z-bed',
		grid: { origin: [0.4, 1], cellM: 0.4, cols: 3, rows: 45 },
		source: { col: 1, row: 2 },
		cells: bedCells,
		emitterLph: 4,
		tubingM: 0.8,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
	const report = analyze(sampleYard, sampleZones, [makeLayout('z-front', frontHeads)], [bedNet]);
	const byId = new Map(report.zones.map((z) => [z.zoneId, z]));

	it('reports every zone with a computed verdict', () => {
		expect(report.zones).toHaveLength(sampleZones.length);
		for (const z of report.zones) expect(['under', 'ok', 'over']).toContain(z.verdict);
	});

	it('laid-out zones get finite stats and real water', () => {
		const front = byId.get('z-front')!;
		expect(Number.isFinite(front.avgMm)).toBe(true);
		expect(front.avgMm).toBeGreaterThan(0);
		expect(front.flowLpm).toBeCloseTo(37.5, 6);

		const bed = byId.get('z-bed')!;
		expect(Number.isFinite(bed.avgMm)).toBe(true);
		expect(bed.avgMm).toBeGreaterThan(0);
		// 3 emitters * 4 Lph * 0.75 h * 3 runs = 27 L
		expect(bed.litersPerWeek).toBeCloseTo(27, 6);
	});

	it('cells off planted ground are NaN', () => {
		const { cols, cellM, mmPerWeek } = report.grid;
		const at = (x: number, y: number): number =>
			mmPerWeek[Math.floor(y / cellM) * cols + Math.floor(x / cellM)];
		expect(Number.isNaN(at(16, 10.25))).toBe(true); // house
		expect(Number.isNaN(at(16, 3))).toBe(true); // front walk
		expect(Number.isFinite(at(8, 3.5))).toBe(true); // front lawn (west)
	});

	it('flags the over-tap zone and the zones that water nothing', () => {
		const front = byId.get('z-front')!;
		expect(front.notes.some((n) => /tap gives/.test(n))).toBe(true);
		for (const id of ['z-back', 'z-trees']) {
			const z = byId.get(id)!;
			expect(z.notes.some((n) => /waters nothing/.test(n))).toBe(true);
			expect(z.verdict).toBe('under');
		}
	});
});

describe('regimen scaling', () => {
	it('doubling runsPerWeek doubles avgMm and litersPerWeek', () => {
		const yard = lawnYard([3 * R, 3 * R], rectRing(R, R, R, R));
		const heads = (
			[
				[R, R],
				[2 * R, R],
				[R, 2 * R],
				[2 * R, 2 * R]
			] as Vec2[]
		).map((at, i) => makeHead(`h${i}`, 'z', at));
		const once = analyze(yard, [sprayZone('z', 15, 2)], [makeLayout('z', heads)], []).zones[0];
		const twice = analyze(yard, [sprayZone('z', 15, 4)], [makeLayout('z', heads)], []).zones[0];
		expect(twice.avgMm / once.avgMm).toBeCloseTo(2, 5);
		expect(twice.litersPerWeek / once.litersPerWeek).toBeCloseTo(2, 5);
	});
});
