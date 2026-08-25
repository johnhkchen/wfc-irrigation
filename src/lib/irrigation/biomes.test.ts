import { describe, it, expect } from 'vitest';
import type { GridSpec, SoilTexture, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import {
	CLASS_MOISTURE,
	CLASS_SOIL,
	PLANTING_CLASSES,
	buildSuitability,
	suitabilityAt
} from './biomes';

const GRID: GridSpec = { origin: [0, 0], cellM: 0.25, cols: 2, rows: 1 };
/** Field capacity of both test cells, mm — so % PAW is `stored / 0.3`. */
const CAP_MM = 30;

/** A bare yard: only `soil` matters to the suitability field. */
function yardWith(soil: SoilTexture): Yard {
	return {
		id: 'y',
		name: 'test yard',
		size: [0.5, 0.25],
		plots: [],
		poc: [0, 0],
		supplyLpm: 20,
		soil
	};
}

/**
 * A two-cell series: cell 0 follows `curve` (% of PAW), cell 1 is off watered
 * ground — NaN capacity, NaN storage, the all-zero row case.
 */
function seriesFrom(curve: number[]): MoistureSeries {
	const capacityMm = Float32Array.from([CAP_MM, NaN]);
	const frames = curve.map((pct) => Float32Array.from([(pct / 100) * CAP_MM, NaN]));
	return {
		grid: GRID,
		stepHours: 6,
		frames,
		capacityMm,
		runoffMm: Float32Array.from([0, NaN]),
		deepPercMm: Float32Array.from([0, NaN])
	};
}

const admitted = (series: MoistureSeries, soil: SoilTexture): string[] =>
	suitabilityAt(buildSuitability(series, yardWith(soil)), 0, 0).map((cw) => cw.class);

/** Held near field capacity, never near a trough: mean 75% PAW. */
const WET = [70, 75, 80, 75, 70, 75, 80, 75];
/** Soaked and dried, over and over: mean 27.5% PAW, troughs at 10%. */
const DRY_CYCLES = [45, 10, 45, 10, 45, 10, 45, 10];
/** Just as dry on average, but never dries out and refills: flat 25% PAW. */
const DRY_FLAT = [25, 25, 25, 25, 25, 25, 25, 25];

describe('the class tables', () => {
	it('lists the seven classes in the legend order', () => {
		expect(PLANTING_CLASSES).toEqual([
			'succulents',
			'natives',
			'mediterranean',
			'lawn',
			'perennials',
			'vegetables',
			'fruit-trees'
		]);
	});

	it('gives every class a moisture band and a soil row', () => {
		for (const cls of PLANTING_CLASSES) {
			const [lo, hi] = CLASS_MOISTURE[cls].meanPctPaw;
			expect(lo).toBeLessThan(hi);
			for (const soil of ['sand', 'loam', 'clay'] as const) {
				expect(CLASS_SOIL[cls][soil]).toBeGreaterThan(0);
				expect(CLASS_SOIL[cls][soil]).toBeLessThanOrEqual(1);
			}
		}
	});

	it('only lets the low-water classes need a dry-down', () => {
		for (const cls of PLANTING_CLASSES) {
			const m = CLASS_MOISTURE[cls];
			if (m.needsDryDown) expect(m.toleratesDryDown).toBe(true);
		}
		expect(CLASS_MOISTURE.succulents.needsDryDown).toBe(true);
		expect(CLASS_MOISTURE.vegetables.toleratesDryDown).toBe(false);
	});
});

describe('buildSuitability', () => {
	it('plants a wet loam cell with vegetables and lawn, not succulents', () => {
		const classes = admitted(seriesFrom(WET), 'loam');
		expect(classes).toContain('vegetables');
		expect(classes).toContain('lawn');
		expect(classes).not.toContain('succulents');
	});

	it('plants a dry, cycling sand cell with succulents and natives', () => {
		const classes = admitted(seriesFrom(DRY_CYCLES), 'sand');
		expect(classes).toContain('succulents');
		expect(classes).toContain('natives');
		expect(classes).not.toContain('vegetables');
		expect(classes).not.toContain('lawn');
	});

	it('drops succulents when the dry cell never actually dries down', () => {
		const cycling = admitted(seriesFrom(DRY_CYCLES), 'sand');
		const flat = admitted(seriesFrom(DRY_FLAT), 'sand');
		expect(cycling).toContain('succulents');
		expect(flat).not.toContain('succulents');
		expect(flat).not.toContain('natives');
		// Still a plantable cell — mediterranean sits in the band without needing
		// a dry-down.
		expect(flat).toContain('mediterranean');
	});

	it('normalizes every non-empty cell to weights summing to 1', () => {
		for (const [curve, soil] of [
			[WET, 'loam'],
			[DRY_CYCLES, 'sand'],
			[DRY_FLAT, 'clay']
		] as const) {
			const field = buildSuitability(seriesFrom(curve), yardWith(soil));
			const picks = suitabilityAt(field, 0, 0);
			expect(picks.length).toBeGreaterThan(0);
			const sum = picks.reduce((acc, cw) => acc + cw.weight, 0);
			expect(sum).toBeCloseTo(1, 5);
			for (const cw of picks) expect(cw.weight).toBeGreaterThan(0);
		}
	});

	it('leaves cells off watered ground empty', () => {
		const field = buildSuitability(seriesFrom(WET), yardWith('loam'));
		expect(suitabilityAt(field, 1, 0)).toEqual([]);
		expect(suitabilityAt(field, 9, 0)).toEqual([]);
		const row = Array.from(field.weights.slice(PLANTING_CLASSES.length));
		expect(row).toEqual(row.map(() => 0));
	});

	it('keeps the series grid and the seven-wide stride', () => {
		const field = buildSuitability(seriesFrom(WET), yardWith('loam'));
		expect(field.grid).toBe(GRID);
		expect(field.classes).toEqual(PLANTING_CLASSES);
		expect(field.weights.length).toBe(GRID.cols * GRID.rows * PLANTING_CLASSES.length);
	});

	it('is deterministic and soil-sensitive', () => {
		const a = buildSuitability(seriesFrom(DRY_CYCLES), yardWith('sand')).weights;
		const b = buildSuitability(seriesFrom(DRY_CYCLES), yardWith('sand')).weights;
		expect(Array.from(a)).toEqual(Array.from(b));

		// The same dry, cycling curve in clay: succulents lose ground to the
		// classes clay suits better.
		const sandPick = suitabilityAt(
			buildSuitability(seriesFrom(DRY_CYCLES), yardWith('sand')),
			0,
			0
		);
		const clayPick = suitabilityAt(
			buildSuitability(seriesFrom(DRY_CYCLES), yardWith('clay')),
			0,
			0
		);
		const weightOf = (picks: { class: string; weight: number }[], cls: string): number =>
			picks.find((p) => p.class === cls)?.weight ?? 0;
		expect(weightOf(clayPick, 'succulents')).toBeLessThan(weightOf(sandPick, 'succulents'));
	});
});
