import { describe, expect, it } from 'vitest';
import type { GridSpec } from './types';
import type { Terrain } from './terrain';
import { elevationAt, makeTerrain, slopeAt } from './terrain';
import { hillyYard } from './fixtures/hilly-yard';

/**
 * A 3x3 metre-cell terrain with centers at 0.5 / 1.5 / 2.5 on both axes:
 *
 *   10 20 30
 *   40 50 60
 *   70 80 90
 */
const grid3: GridSpec = { origin: [0, 0], cellM: 1, cols: 3, rows: 3 };
const stair: Terrain = {
	grid: grid3,
	elevationM: Float32Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90])
};

/** A ramp that rises 0.2 m per metre of +x, flat in y. */
const ramp = makeTerrain({ origin: [0, 0], cellM: 0.5, cols: 24, rows: 8 }, ([x]) => 0.2 * x);

describe('elevationAt', () => {
	it('returns the stored sample exactly at a cell center', () => {
		expect(elevationAt(stair, [0.5, 0.5])).toBeCloseTo(10, 10);
		expect(elevationAt(stair, [1.5, 1.5])).toBeCloseTo(50, 10);
		expect(elevationAt(stair, [2.5, 0.5])).toBeCloseTo(30, 10);
	});

	it('averages two adjacent centers at their midpoint', () => {
		expect(elevationAt(stair, [1, 0.5])).toBeCloseTo(15, 10); // between 10 and 20
		expect(elevationAt(stair, [1.5, 1])).toBeCloseTo(35, 10); // between 20 and 50
	});

	it('averages all four samples at the center of a 2x2 block', () => {
		expect(elevationAt(stair, [1, 1])).toBeCloseTo(30, 10); // (10+20+40+50)/4
		expect(elevationAt(stair, [2, 2])).toBeCloseTo(70, 10); // (50+60+80+90)/4
	});

	it('clamps to the nearest border sample outside the outermost centers', () => {
		expect(elevationAt(stair, [-40, -40])).toBeCloseTo(10, 10);
		expect(elevationAt(stair, [400, 400])).toBeCloseTo(90, 10);
		expect(elevationAt(stair, [1.5, -3])).toBeCloseTo(20, 10); // past the top edge
		expect(elevationAt(stair, [0.2, 1.5])).toBeCloseTo(40, 10); // past the west edge
	});
});

describe('slopeAt', () => {
	it('reads a constant ramp as its true steepness and downhill bearing', () => {
		const s = slopeAt(ramp, [3, 1.5]);
		expect(s.deg).toBeCloseTo((Math.atan(0.2) * 180) / Math.PI, 1); // 11.31 deg
		expect(Math.abs(s.deg - 11.31)).toBeLessThan(0.5);
		expect(Math.abs(s.downhillDeg - 180)).toBeLessThan(2); // downhill points -x
	});

	it('reads flat ground as flat', () => {
		const flat = makeTerrain({ origin: [0, 0], cellM: 1, cols: 5, rows: 5 }, () => 7);
		expect(slopeAt(flat, [2.5, 2.5])).toEqual({ deg: 0, downhillDeg: 0 });
	});
});

describe('the hilly fixture', () => {
	const terrain = hillyYard.terrain!;
	const samples = Array.from(terrain.elevationM);
	const lo = Math.min(...samples);
	const hi = Math.max(...samples);

	it('falls between 3.0 and 3.4 m top to bottom', () => {
		expect(hi - lo).toBeGreaterThanOrEqual(3.0);
		expect(hi - lo).toBeLessThanOrEqual(3.4);
	});

	it('puts the hose bib at the local high', () => {
		expect(Math.abs(elevationAt(terrain, hillyYard.poc) - hi)).toBeLessThan(0.05);
	});

	it('has benches at the top and bottom and a steep bank between them', () => {
		expect(slopeAt(terrain, [10, 1.5]).deg).toBeLessThanOrEqual(3);
		expect(slopeAt(terrain, [10, 12.5]).deg).toBeLessThanOrEqual(3);
		expect(slopeAt(terrain, [10, 7]).deg).toBeGreaterThanOrEqual(10);
	});

	it('runs downhill to the south, since contours run east-west', () => {
		expect(Math.abs(slopeAt(terrain, [10, 7]).downhillDeg - 90)).toBeLessThan(2);
	});

	it('gives the west bed at least 3 m of elevation change to cross', () => {
		const bed = hillyYard.plots.find((p) => p.id === 'west-bed')!;
		const zs = bed.ring.map((v) => elevationAt(terrain, v));
		expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThanOrEqual(3.0);
	});

	it('keeps the three shrubs on the bank', () => {
		for (const id of ['shrub-1', 'shrub-2', 'shrub-3']) {
			const plot = hillyYard.plots.find((p) => p.id === id)!;
			const center = plot.ring[0];
			expect(slopeAt(terrain, [10, center[1]]).deg).toBeGreaterThanOrEqual(10);
		}
	});
});
