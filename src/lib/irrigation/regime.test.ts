import { describe, expect, it } from 'vitest';
import type { Hydrozone, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import { rectRing } from './geometry';
import {
	DAMP_STRETCH_HOURS,
	DRY_DOWN_DAMP_PCT,
	DRY_DOWN_PARCHED_PCT,
	DRY_DOWN_TROUGH_PCT,
	FIELD_CAPACITY_PCT,
	MAD_PCT,
	STEADY_OK_FRACTION,
	WHIPLASH_CROSSINGS,
	plantWaterStyle,
	regimeVerdicts
} from './regime';

/** Field capacity of every synthetic cell, mm of PAW — round in float32. */
const CAP = 40;

/**
 * A 2 x 1 m yard, one plot wide, so a hand-written percentage curve becomes a
 * two-cell moisture series with no simulate call in sight.
 */
function yard(kind: 'bed' | 'tree-well' = 'bed'): Yard {
	return {
		id: 'y',
		name: 'Test yard',
		size: [2, 1],
		plots: [{ id: 'p', name: 'Plot', kind, ring: rectRing(0, 0, 2, 1) }],
		poc: [0, 0],
		supplyLpm: 60,
		soil: 'loam'
	};
}

function zone(over: Partial<Hydrozone> = {}): Hydrozone {
	return {
		id: 'z',
		name: 'Zone',
		method: 'drip',
		plotIds: ['p'],
		regimen: { minutes: 30, runsPerWeek: 2 },
		...over
	};
}

/** Turn a curve of zone-mean % PAW into a MoistureSeries over two cells. */
function series(pcts: number[], stepHours = 6): MoistureSeries {
	const n = 2;
	const capacityMm = new Float32Array(n).fill(CAP);
	return {
		grid: { origin: [0, 0], cellM: 1, cols: 2, rows: 1 },
		stepHours,
		frames: pcts.map((pct) => new Float32Array(n).fill((pct / 100) * CAP)),
		capacityMm,
		runoffMm: new Float32Array(n),
		deepPercMm: new Float32Array(n)
	};
}

/** `count` frames at `pct`. */
const flat = (count: number, pct: number): number[] => Array.from({ length: count }, () => pct);

const scoreOne = (pcts: number[], z: Hydrozone, y = yard(), stepHours = 6) =>
	regimeVerdicts(series(pcts, stepHours), y, [z])[0];

describe('plantWaterStyle', () => {
	it('reads bed and lawn plots as steady, tree wells as dry-down', () => {
		expect(plantWaterStyle(zone(), yard('bed'))).toBe('steady');
		expect(plantWaterStyle(zone(), yard('tree-well'))).toBe('dry-down');
	});

	it('lets the low-water flag override the plot kind', () => {
		expect(plantWaterStyle(zone({ lowWater: true }), yard('bed'))).toBe('dry-down');
	});
});

describe('regimeVerdicts — steady zones', () => {
	it('calls a bed held above the refill line good, with no stress frames', () => {
		const v = scoreOne(flat(20, 75), zone());
		expect(v).toEqual({ zoneId: 'z', regimeFit: 'good', stressFrames: 0 });
	});

	it('tolerates depletion up to the ok fraction and no further', () => {
		// 18 of 20 frames at or above MAD is exactly STEADY_OK_FRACTION.
		expect(STEADY_OK_FRACTION).toBe(0.9);
		const ok = scoreOne([...flat(18, 70), ...flat(2, 40)], zone());
		expect(ok.regimeFit).toBe('good');
		expect(ok.stressFrames).toBe(2);

		const dry = scoreOne([...flat(17, 70), ...flat(3, 40)], zone());
		expect(dry.regimeFit).toBe('too-dry');
		expect(dry.stressFrames).toBe(3);
	});

	it('calls a bed left standing above field capacity too-wet', () => {
		expect(FIELD_CAPACITY_PCT).toBe(100);
		const v = scoreOne([...flat(8, 120), ...flat(12, 70)], zone());
		expect(v.regimeFit).toBe('too-wet');
	});

	it('calls a bed yanked back and forth across the refill line whiplash', () => {
		const yo: number[] = [];
		for (let i = 0; i < 16; i++) yo.push(i % 2 === 0 ? MAD_PCT - 5 : MAD_PCT + 20);
		expect(yo.length - 1).toBeGreaterThanOrEqual(WHIPLASH_CROSSINGS);
		const v = scoreOne(yo, zone());
		expect(v.regimeFit).toBe('whiplash');
		expect(v.stressFrames).toBe(8); // frames below MAD, counted the steady way
	});
});

describe('regimeVerdicts — dry-down zones', () => {
	const treeWell = yard('tree-well');

	it('calls a real soak-and-dry cycle good and counts the damp stretch', () => {
		// 10 frames damp (60 h > DAMP_STRETCH_HOURS), a trough at 30%, then a
		// 5-frame rewetting (30 h, under the stretch) back to 80%.
		expect(DAMP_STRETCH_HOURS).toBe(48);
		const v = scoreOne([...flat(10, 80), ...flat(5, 30), ...flat(5, 80)], zone(), treeWell);
		expect(v.regimeFit).toBe('good');
		expect(v.stressFrames).toBe(10);
	});

	it('calls a tree well never allowed to dry out too-wet', () => {
		const v = scoreOne(flat(20, DRY_DOWN_DAMP_PCT + 15), zone(), treeWell);
		expect(v.regimeFit).toBe('too-wet');
		expect(v.stressFrames).toBe(20);
	});

	it('calls a tree well left parched half the run too-dry', () => {
		const v = scoreOne([...flat(12, DRY_DOWN_PARCHED_PCT - 10), ...flat(8, 70)], zone(), treeWell);
		expect(v.regimeFit).toBe('too-dry');
	});

	it('calls a tree well rewetted before it ever dries whiplash', () => {
		const yo: number[] = [];
		for (let i = 0; i < 16; i++) yo.push(i % 2 === 0 ? DRY_DOWN_TROUGH_PCT + 10 : 55);
		const v = scoreOne(yo, zone(), treeWell);
		expect(v.regimeFit).toBe('whiplash');
		expect(v.stressFrames).toBe(0); // never above the damp line
	});
});

describe('the low-water flag flips a verdict', () => {
	// One curve, pinned at 75% of PAW: constant, comfortable dampness.
	const damp = flat(20, 75);

	it('scores good for a bed and too-wet for the same bed planted with natives', () => {
		expect(scoreOne(damp, zone(), yard('bed')).regimeFit).toBe('good');
		expect(scoreOne(damp, zone({ lowWater: true }), yard('bed')).regimeFit).toBe('too-wet');
	});
});

describe('edges', () => {
	it('scores every zone given, in order, and stays quiet about zones with no cells', () => {
		const zones = [zone(), zone({ id: 'z2', plotIds: ['nowhere'] })];
		const out = regimeVerdicts(series(flat(8, 70)), yard(), zones);
		expect(out.map((v) => v.zoneId)).toEqual(['z', 'z2']);
		expect(out[1]).toEqual({ zoneId: 'z2', regimeFit: 'good', stressFrames: 0 });
	});

	it('ignores cells off watered ground when averaging the zone', () => {
		const s = series(flat(12, 70));
		s.capacityMm[1] = NaN;
		for (const f of s.frames) f[1] = NaN;
		expect(regimeVerdicts(s, yard(), [zone()])[0].regimeFit).toBe('good');
	});
});
