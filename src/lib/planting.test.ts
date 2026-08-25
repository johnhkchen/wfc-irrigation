import { describe, expect, it } from 'vitest';
import { PLANTING_CLASSES } from '#lib';
import type { BiomeMosaic, GridSpec, MoistureSeries, PlantingClass } from '#lib';
import type { Patch } from './planting.ts';
import {
	classCounts,
	dampWord,
	EXAMPLE_PLANTS,
	mapPatches,
	patchAtPoint,
	patchMoisturePct,
	patchSentence,
	PLANTING_COLORS,
	PLANTING_GLYPHS,
	PLANTING_LABELS,
	plantingPixels,
	spotWord
} from './planting.ts';

const GRID: GridSpec = { origin: [0, 0], cellM: 1, cols: 4, rows: 3 };

/** A mosaic from a picture: one character per cell, `.` for bare ground. */
function mosaicFrom(rows: string[], key: Record<string, PlantingClass>): BiomeMosaic {
	const grid: GridSpec = { origin: [0, 0], cellM: 1, cols: rows[0].length, rows: rows.length };
	const cells = new Int8Array(grid.cols * grid.rows);
	for (let r = 0; r < grid.rows; r++) {
		for (let c = 0; c < grid.cols; c++) {
			const ch = rows[r][c];
			cells[r * grid.cols + c] = ch === '.' ? -1 : PLANTING_CLASSES.indexOf(key[ch]);
		}
	}
	return { grid, cells };
}

const KEY = { L: 'lawn', V: 'vegetables', N: 'natives' } as const;

describe('the colorway', () => {
	it('keeps the four zone hexes, in their fixed order, at the front', () => {
		expect([
			PLANTING_COLORS.succulents,
			PLANTING_COLORS.natives,
			PLANTING_COLORS.mediterranean,
			PLANTING_COLORS.lawn
		]).toEqual(['#3e68a8', '#b55f3b', '#00917d', '#a3841f']);
	});

	it('gives all seven classes a color, a word and a glyph of their own', () => {
		for (const cls of PLANTING_CLASSES) {
			expect(PLANTING_COLORS[cls]).toMatch(/^#[0-9a-f]{6}$/);
			expect(PLANTING_LABELS[cls].length).toBeGreaterThan(0);
			expect(PLANTING_GLYPHS[cls].length).toBeGreaterThan(0);
		}
		expect(new Set(Object.values(PLANTING_COLORS)).size).toBe(7);
		expect(new Set(Object.values(PLANTING_LABELS)).size).toBe(7);
		expect(new Set(Object.values(PLANTING_GLYPHS)).size).toBe(7);
	});

	it('names three plants for every class', () => {
		for (const cls of PLANTING_CLASSES) expect(EXAMPLE_PLANTS[cls]).toHaveLength(3);
	});
});

describe('the words', () => {
	/** Nothing a visitor reads may say what the machine calls this. */
	const JARGON = /biome|wfc|suitability|collapse|hydrozone/i;

	it('never says biome, WFC, suitability, collapse or hydrozone', () => {
		const strings = [
			...Object.values(PLANTING_LABELS),
			...PLANTING_CLASSES.flatMap((cls) => [...EXAMPLE_PLANTS[cls]]),
			...PLANTING_CLASSES.map((cls) =>
				patchSentence({ id: 0, class: cls, cells: 9, center: [1, 1], sides: 0 }, 40, 'loam')
			)
		];
		for (const s of strings) expect(s).not.toMatch(JARGON);
	});

	it('reads the ground as dry, steady or damp', () => {
		expect(dampWord(12)).toBe('dry');
		expect(dampWord(34.9)).toBe('dry');
		expect(dampWord(35)).toBe('steady');
		expect(dampWord(59.9)).toBe('steady');
		expect(dampWord(60)).toBe('damp');
		expect(dampWord(NaN)).toBe('unwatered');
	});

	it('calls a patch a corner, an edge or a patch by how it sits', () => {
		const at = (sides: number) =>
			spotWord({ id: 0, class: 'lawn', cells: 4, center: [0, 0], sides });
		expect(at(0)).toBe('patch');
		expect(at(1)).toBe('edge');
		expect(at(2)).toBe('corner');
		expect(at(4)).toBe('corner');
	});

	it('says the ground, the class and three plants in one sentence', () => {
		const patch: Patch = { id: 0, class: 'natives', cells: 20, center: [2, 2], sides: 2 };
		expect(patchSentence(patch, 20, 'sand')).toBe(
			'This dry sandy corner suits natives — manzanita, ceanothus, yarrow.'
		);
	});
});

describe('mapPatches', () => {
	it('floods touching same-class cells into one patch and leaves bare ground out', () => {
		const map = mapPatches(
			mosaicFrom(
				[
					'LL.V', //
					'LL.V',
					'..NV'
				],
				KEY
			)
		);
		expect(map.patches.map((p) => [p.class, p.cells])).toEqual([
			['lawn', 4],
			['vegetables', 3],
			['natives', 1]
		]);
		expect(map.owner[2]).toBe(-1);
	});

	it('keeps two patches of the same class apart when they do not touch', () => {
		const map = mapPatches(mosaicFrom(['L.L'], KEY));
		expect(map.patches).toHaveLength(2);
		expect(map.patches.map((p) => p.id)).toEqual([0, 2]);
	});

	it('does not join same-class cells that only meet at a corner', () => {
		const mosaic = mosaicFrom(['L.', '.L'], KEY);
		expect(mapPatches(mosaic).patches).toHaveLength(2);
	});

	it('puts a patch centre at the middle of its cells, in meters', () => {
		const map = mapPatches(mosaicFrom(['LL', 'LL'], KEY));
		expect(map.patches[0].center).toEqual([1, 1]);
	});

	it('counts the sides of the yard a patch runs up against', () => {
		const map = mapPatches(
			mosaicFrom(
				[
					'LL.', //
					'...',
					'..V'
				],
				KEY
			)
		);
		// The lawn touches top and left; the veggie cell touches bottom and right.
		expect(map.patches[0].sides).toBe(2);
		expect(map.patches[1].sides).toBe(2);
	});

	it('is the same patches, in the same order, for the same mosaic', () => {
		const mosaic = mosaicFrom(['LLV', 'L.V'], KEY);
		expect(mapPatches(mosaic).patches).toEqual(mapPatches(mosaic).patches);
	});
});

describe('patchAtPoint', () => {
	const map = mapPatches(
		mosaicFrom(
			[
				'LLV', //
				'L.V'
			],
			KEY
		)
	);

	it('finds the patch under a point in the plan', () => {
		expect(patchAtPoint(map, [0.5, 0.5])?.class).toBe('lawn');
		expect(patchAtPoint(map, [2.5, 1.5])?.class).toBe('vegetables');
	});

	it('is null over bare ground and outside the grid', () => {
		expect(patchAtPoint(map, [1.5, 1.5])).toBeNull();
		expect(patchAtPoint(map, [-0.5, 0.5])).toBeNull();
		expect(patchAtPoint(map, [3.5, 0.5])).toBeNull();
		expect(patchAtPoint(map, [0.5, 9])).toBeNull();
	});

	it('respects the grid origin and cell size', () => {
		const shifted: BiomeMosaic = {
			grid: { origin: [10, 10], cellM: 2, cols: 2, rows: 1 },
			cells: Int8Array.from([PLANTING_CLASSES.indexOf('lawn'), -1])
		};
		const m = mapPatches(shifted);
		expect(patchAtPoint(m, [11, 11])?.class).toBe('lawn');
		expect(patchAtPoint(m, [13, 11])).toBeNull();
	});
});

describe('classCounts', () => {
	it('counts every class, zero included, so the legend can list all seven', () => {
		const counts = classCounts(mosaicFrom(['LLV', 'L.V'], KEY));
		expect(Object.keys(counts)).toEqual([...PLANTING_CLASSES]);
		expect(counts.lawn).toBe(3);
		expect(counts.vegetables).toBe(2);
		expect(counts.succulents).toBe(0);
	});
});

describe('plantingPixels', () => {
	it('paints each cell its class color and leaves bare ground transparent', () => {
		const px = plantingPixels(mosaicFrom(['L.'], KEY));
		expect([px[0], px[1], px[2], px[3]]).toEqual([0xa3, 0x84, 0x1f, 255]);
		expect(px[7]).toBe(0);
	});

	it('is one RGBA pixel per cell', () => {
		const px = plantingPixels(mosaicFrom(['LL', 'VV', '..'], KEY));
		expect(px).toHaveLength(6 * 4);
	});
});

describe('patchMoisturePct', () => {
	/** Two cells of stored water over two frames; the second is unwatered. */
	function seriesOf(grid: GridSpec, stored: number[][], capacity: number[]): MoistureSeries {
		return {
			grid,
			stepHours: 6,
			frames: stored.map((f) => Float32Array.from(f)),
			capacityMm: Float32Array.from(capacity),
			runoffMm: Float32Array.from(capacity.map(() => 0)),
			deepPercMm: Float32Array.from(capacity.map(() => 0))
		};
	}

	it('averages the patch cells over the whole run', () => {
		const mosaic = mosaicFrom(['LL'], KEY);
		const map = mapPatches(mosaic);
		const series = seriesOf(
			mosaic.grid,
			[
				[10, 20], //
				[30, 40]
			],
			[100, 100]
		);
		// (10 + 20 + 30 + 40) / 4 = 25% of a full bucket.
		expect(patchMoisturePct(series, map, map.patches[0])).toBeCloseTo(25, 6);
	});

	it('is NaN when the series and the mosaic are different shapes', () => {
		const map = mapPatches(mosaicFrom(['LL'], KEY));
		const series = seriesOf(GRID, [[1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]], new Array(12).fill(10));
		expect(patchMoisturePct(series, map, map.patches[0])).toBeNaN();
	});

	it('is NaN where nothing is stored', () => {
		const mosaic = mosaicFrom(['LL'], KEY);
		const map = mapPatches(mosaic);
		const series = seriesOf(mosaic.grid, [[NaN, NaN]], [NaN, NaN]);
		expect(patchMoisturePct(series, map, map.patches[0])).toBeNaN();
	});
});
