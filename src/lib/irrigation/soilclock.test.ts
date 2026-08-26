import { describe, expect, it } from 'vitest';
import type { Hydrozone, SoilTexture, SprinklerHead, SprinklerLayout, Vec2, Yard } from './types';
import { headModel } from './catalog';
import { rectRing } from './geometry';
import { analyze } from './analysis';
import {
	AWC_MM_PER_M,
	DRAIN_HALF_LIFE_H,
	ETO_MM_PER_DAY,
	PLOT_KL,
	ROOT_DEPTH_M,
	defaultProgram,
	simulate
} from './soilclock';

const SPRAY = headModel('spray-15');
const R = SPRAY.radiusM;

/** One-plot square yard, 12 x 12 m of lawn, generous tap. */
function lawnYard(soil: SoilTexture = 'loam'): Yard {
	return {
		id: 'y',
		name: 'Test yard',
		size: [12, 12],
		plots: [
			{ id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(1, 1, 10, 10) },
			{ id: 'shed', name: 'Shed', kind: 'structure', ring: rectRing(0, 0, 0.8, 0.8) }
		],
		poc: [0, 0],
		supplyLpm: 100,
		soil
	};
}

function head(id: string, at: Vec2): SprinklerHead {
	return {
		id,
		zoneId: 'z',
		plotId: 'lawn',
		at,
		modelId: SPRAY.id,
		radiusM: R,
		arcStartDeg: 0,
		arcDeg: 360,
		flowLpm: SPRAY.fullCircleFlowLpm
	};
}

/** Four full-circle heads on a head-to-head lattice across the middle of the lawn. */
function layout(): SprinklerLayout {
	const heads = [
		head('h1', [3, 3]),
		head('h2', [3 + R, 3]),
		head('h3', [3, 3 + R]),
		head('h4', [3 + R, 3 + R])
	];
	return { zoneId: 'z', modelId: SPRAY.id, heads, rows: [], spacingM: R, notes: [] };
}

function zone(minutes: number, runsPerWeek: number): Hydrozone {
	return {
		id: 'z',
		name: 'Lawn',
		method: 'spray',
		plotIds: ['lawn'],
		regimen: { minutes, runsPerWeek }
	};
}

/** Indices of cells with a real bucket. */
function liveCells(mask: Float32Array): number[] {
	const out: number[] = [];
	for (let i = 0; i < mask.length; i++) if (!Number.isNaN(mask[i])) out.push(i);
	return out;
}

describe('simulate — shape and buckets', () => {
	it('returns exactly days * 24 / stepHours frames on a grid matching the analysis raster', () => {
		const yard = lawnYard();
		const zones = [zone(15, 3)];
		const series = simulate(yard, zones, [layout()], []);
		const report = analyze(yard, zones, [layout()], []);

		expect(series.frames).toHaveLength(56);
		expect(series.stepHours).toBe(6);
		expect(series.grid.cols).toBe(report.grid.cols);
		expect(series.grid.rows).toBe(report.grid.rows);
		expect(series.grid.cellM).toBe(report.grid.cellM);
		for (const f of series.frames) expect(f).toHaveLength(report.grid.mmPerWeek.length);
		expect(series.capacityMm).toHaveLength(report.grid.mmPerWeek.length);

		// Alternative step sizes keep the identity.
		expect(simulate(yard, zones, [layout()], [], undefined, 7, 3).frames).toHaveLength(56);
		expect(simulate(yard, zones, [layout()], [], undefined, 2, 24).frames).toHaveLength(2);
	});

	it('sizes each bucket as AWC x root depth, and leaves hardscape out', () => {
		const yard = lawnYard('clay');
		const series = simulate(yard, [zone(15, 3)], [layout()], []);
		const { cols, cellM } = series.grid;
		const at = (x: number, y: number) => Math.floor(y / cellM) * cols + Math.floor(x / cellM);

		const expected = AWC_MM_PER_M.clay * ROOT_DEPTH_M.lawn; // 135 * 0.15 = 20.25 mm
		expect(series.capacityMm[at(6, 6)]).toBeCloseTo(expected, 4);
		expect(Number.isNaN(series.capacityMm[at(0.4, 0.4)])).toBe(true); // the shed
		expect(Number.isNaN(series.frames[0][at(0.4, 0.4)])).toBe(true);
		expect(Number.isNaN(series.runoffMm[at(0.4, 0.4)])).toBe(true);
		expect(Number.isNaN(series.deepPercMm[at(0.4, 0.4)])).toBe(true);
	});

	it('is deterministic — same inputs, bit-identical series', () => {
		const yard = lawnYard();
		const a = simulate(yard, [zone(20, 3)], [layout()], []);
		const b = simulate(yard, [zone(20, 3)], [layout()], []);
		expect(a.frames.map((f) => Array.from(f))).toEqual(b.frames.map((f) => Array.from(f)));
		expect(Array.from(a.runoffMm)).toEqual(Array.from(b.runoffMm));
		expect(Array.from(a.deepPercMm)).toEqual(Array.from(b.deepPercMm));
	});
});

describe('simulate — water balance', () => {
	it('conserves water per cell: applied = stored change + ET + runoff + deep percolation', () => {
		const yard = lawnYard();
		const zones = [zone(20, 3)];
		const eto = 2;
		const series = simulate(yard, zones, [layout()], [], undefined, 14, 6, { etoMmPerDay: eto });
		// Gross applied over a fortnight is two weeks of the analysis raster:
		// the default program lays exactly runsPerWeek runs in each week.
		const weekly = analyze(yard, zones, [layout()], []).grid.mmPerWeek;
		const etDrawn = series.frames.length * ((eto * PLOT_KL.lawn * series.stepHours) / 24);

		let checked = 0;
		for (const i of liveCells(series.capacityMm)) {
			// Only cells that never hit the wilting point: there the ET floor
			// would swallow draw the balance cannot see.
			if (series.frames.some((f) => f[i] <= 0.5)) continue;
			const applied = weekly[i] * 2;
			if (applied < 20) continue;
			const delta = series.frames[series.frames.length - 1][i] - series.capacityMm[i];
			const accounted = delta + etDrawn + series.runoffMm[i] + series.deepPercMm[i];
			expect(Math.abs(accounted - applied), `cell ${i}`).toBeLessThanOrEqual(applied * 0.01);
			checked++;
		}
		expect(checked).toBeGreaterThan(50);
	});

	it('books everything above the intake rate as runoff', () => {
		// Clay drinks 3.8 mm/hr; a spray lattice rains ~40 mm/hr.
		const yard = lawnYard('clay');
		const series = simulate(yard, [zone(20, 3)], [layout()], []);
		const live = liveCells(series.capacityMm);
		const wet = live.filter((i) => series.runoffMm[i] > 0);
		expect(wet.length).toBeGreaterThan(0);
		for (const i of live) expect(series.runoffMm[i]).toBeGreaterThanOrEqual(0);

		// Same layout on sand (15 mm/hr intake) sheds strictly less.
		const sandy = simulate(lawnYard('sand'), [zone(20, 3)], [layout()], []);
		const sum = (a: Float32Array, idx: number[]) => idx.reduce((s, i) => s + a[i], 0);
		expect(sum(sandy.runoffMm, live)).toBeLessThan(sum(series.runoffMm, live));
	});

	it('drains only what sits above field capacity', () => {
		const yard = lawnYard();
		// Full at field capacity, never watered, no ET: nothing to drain.
		const quiet = simulate(yard, [], [], [], [], 3, 6, { etoMmPerDay: 0 });
		for (const i of liveCells(quiet.capacityMm)) {
			expect(quiet.deepPercMm[i]).toBe(0);
			expect(quiet.frames[quiet.frames.length - 1][i]).toBeCloseTo(quiet.capacityMm[i], 4);
		}
		// Start 10 mm over and the surplus leaves as deep percolation.
		const soaked = simulate(yard, [], [], [], [], 14, 6, {
			etoMmPerDay: 0,
			initialSurplusMm: 10
		});
		for (const i of liveCells(soaked.capacityMm)) {
			expect(soaked.deepPercMm[i]).toBeGreaterThan(9);
			expect(soaked.deepPercMm[i]).toBeLessThanOrEqual(10 + 1e-6);
		}
	});
});

describe('simulate — soil behaviour over time', () => {
	/** Hours until every bucket is back within 1 mm of field capacity. */
	function hoursBackToCapacity(soil: SoilTexture): number {
		const stepHours = 1;
		const series = simulate(lawnYard(soil), [], [], [], [], 21, stepHours, {
			etoMmPerDay: 0,
			initialSurplusMm: 20
		});
		const live = liveCells(series.capacityMm);
		for (let f = 0; f < series.frames.length; f++) {
			if (live.every((i) => series.frames[f][i] - series.capacityMm[i] <= 1)) {
				return (f + 1) * stepHours;
			}
		}
		return Infinity;
	}

	it('races the textures: sand sheds its surplus, clay sits on it', () => {
		const sand = hoursBackToCapacity('sand');
		const clay = hoursBackToCapacity('clay');

		// Sand is done inside 54 h; clay has not begun to finish by then.
		expect(sand).toBeLessThanOrEqual(54);
		expect(clay).toBeGreaterThanOrEqual(54);
		// The gap is the half-life ratio, since both start from the same surplus.
		expect(clay / sand).toBeCloseTo(DRAIN_HALF_LIFE_H.clay / DRAIN_HALF_LIFE_H.sand, 1);
		expect(hoursBackToCapacity('loam')).toBeGreaterThan(sand);
	});

	it('never rises through a fortnight with nothing watering it', () => {
		const yard = lawnYard();
		const zones = [zone(0, 0)];
		const series = simulate(yard, zones, [layout()], [], [], 14, 6);
		expect(series.frames).toHaveLength(56);
		for (const i of liveCells(series.capacityMm)) {
			for (let f = 1; f < series.frames.length; f++) {
				expect(series.frames[f][i], `cell ${i} frame ${f}`).toBeLessThanOrEqual(
					series.frames[f - 1][i]
				);
			}
		}
		// ETo x KL x 14 days is far past a lawn's 22.5 mm bucket, so it ends dry.
		expect(ETO_MM_PER_DAY * PLOT_KL.lawn * 14).toBeGreaterThan(
			AWC_MM_PER_M.loam * ROOT_DEPTH_M.lawn
		);
		for (const i of liveCells(series.capacityMm)) {
			expect(series.frames[series.frames.length - 1][i]).toBe(0);
		}
	});

	it('lands an explicit run in the frame that holds it', () => {
		const yard = lawnYard();
		const zones = [zone(15, 3)];
		const series = simulate(
			yard,
			zones,
			[layout()],
			[],
			[{ zoneId: 'z', day: 0, startHour: 12, minutes: 15 }],
			1,
			6
		);
		expect(series.frames).toHaveLength(4);
		const { cols, cellM } = series.grid;
		const i = Math.floor(3 / cellM) * cols + Math.floor(3 / cellM); // under head h1

		expect(series.frames[1][i]).toBeLessThan(series.frames[0][i]); // 06:00-12:00, ET only
		expect(series.frames[2][i]).toBeGreaterThan(series.frames[1][i]); // the 12:00 run
		expect(series.frames[3][i]).toBeLessThan(series.frames[2][i]); // drying again
	});

	it('spreads a regimen across the week when no program is given', () => {
		const runs = defaultProgram([zone(15, 3)]);
		expect(runs.map((r) => r.day)).toEqual([0, 2, 4]);
		expect(runs.every((r) => r.startHour === 4 && r.minutes === 15 && r.zoneId === 'z')).toBe(true);
		expect(defaultProgram([zone(10, 7)]).map((r) => r.day)).toEqual([0, 1, 2, 3, 4, 5, 6]);
		expect(defaultProgram([zone(10, 0)])).toEqual([]);
	});
});
