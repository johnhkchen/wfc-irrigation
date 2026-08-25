import { describe, it, expect } from 'vitest';
import type { GridSpec, SoilTexture, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import {
	ADJACENCY,
	CLASS_MOISTURE,
	CLASS_SOIL,
	MIN_PATCH_CELLS,
	PLANTING_CLASSES,
	buildSuitability,
	collapseBiomes,
	suitabilityAt
} from './biomes';
import type { SuitabilityField } from './biomes';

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

// ---------------------------------------------------------------------------
// Part 2: collapsing the field into a mosaic.
// ---------------------------------------------------------------------------

const K = PLANTING_CLASSES.length;
const idx = (cls: string): number => PLANTING_CLASSES.indexOf(cls as never);

/**
 * A hand-built suitability field, so the mosaic tests hold the input still
 * instead of steering it through the whole soil clock.
 *
 * Moisture runs dry (west) to wet (east): the ideal class index at column `c`
 * walks 0 -> 6 across the grid, and every class within `SPREAD` of that ideal
 * gets a share. That gives each cell three to five live options, and puts
 * succulent ground and lawn/vegetable ground close enough to touch — which is
 * exactly the buffer rule the adjacency matrix has to enforce.
 *
 * `masked` names cells that are off watered ground: an all-zero row.
 */
const SPREAD = 2;
function gradientField(cols: number, rows: number, masked: number[] = []): SuitabilityField {
	const grid: GridSpec = { origin: [0, 0], cellM: 0.5, cols, rows };
	const weights = new Float32Array(cols * rows * K);
	const off = new Set(masked);
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (off.has(i)) continue;
			// A gentle row-wise wobble keeps the field from being pure columns.
			const ideal = ((c + (r % 3) * 0.4) / (cols - 1)) * (K - 1);
			const raw = new Array<number>(K);
			let total = 0;
			for (let k = 0; k < K; k++) {
				const w = Math.max(0, 1 - Math.abs(k - ideal) / SPREAD);
				raw[k] = w;
				total += w;
			}
			for (let k = 0; k < K; k++) weights[i * K + k] = raw[k] / total;
		}
	}
	return { grid, classes: PLANTING_CLASSES, weights };
}

const neighborsOf = (i: number, cols: number, rows: number): number[] => {
	const c = i % cols;
	const r = (i - c) / cols;
	const out: number[] = [];
	if (r > 0) out.push(i - cols);
	if (c + 1 < cols) out.push(i + 1);
	if (r + 1 < rows) out.push(i + cols);
	if (c > 0) out.push(i - 1);
	return out;
};

/** Every 4-connected run of cells passing `same`, as arrays of cell indices. */
function patches(
	cells: Int8Array,
	cols: number,
	rows: number,
	same: (a: number, b: number) => boolean,
	live: (i: number) => boolean
): number[][] {
	const seen = new Uint8Array(cells.length);
	const out: number[][] = [];
	for (let s = 0; s < cells.length; s++) {
		if (seen[s] || !live(s)) continue;
		const members: number[] = [];
		const stack = [s];
		seen[s] = 1;
		while (stack.length) {
			const i = stack.pop() as number;
			members.push(i);
			for (const nb of neighborsOf(i, cols, rows)) {
				if (seen[nb] || !live(nb) || !same(i, nb)) continue;
				seen[nb] = 1;
				stack.push(nb);
			}
		}
		out.push(members);
	}
	return out;
}

describe('ADJACENCY', () => {
	it('is a symmetric 7x7 matrix with a like-with-like diagonal of at least 1', () => {
		expect(ADJACENCY.length).toBe(K);
		for (let a = 0; a < K; a++) {
			expect(ADJACENCY[a].length).toBe(K);
			expect(ADJACENCY[a][a]).toBeGreaterThanOrEqual(1);
			for (let b = 0; b < K; b++) expect(ADJACENCY[a][b]).toBe(ADJACENCY[b][a]);
		}
	});

	it('bans succulents next to vegetables or lawn, and nothing else', () => {
		const banned: string[] = [];
		for (let a = 0; a < K; a++)
			for (let b = a; b < K; b++)
				if (ADJACENCY[a][b] === 0) banned.push(`${PLANTING_CLASSES[a]}|${PLANTING_CLASSES[b]}`);
		expect(banned.sort()).toEqual(['succulents|lawn', 'succulents|vegetables'].sort());
	});

	it('boosts the vegetable bed and its perennial border', () => {
		expect(ADJACENCY[idx('vegetables')][idx('vegetables')]).toBe(2);
		expect(ADJACENCY[idx('vegetables')][idx('perennials')]).toBe(2);
		// Everything else that is not banned or boosted stays at the plain 1.
		expect(ADJACENCY[idx('natives')][idx('lawn')]).toBe(1);
		expect(ADJACENCY[idx('succulents')][idx('succulents')]).toBe(1);
		expect(ADJACENCY[idx('fruit-trees')][idx('mediterranean')]).toBe(1);
	});
});

describe('collapseBiomes', () => {
	const COLS = 14;
	const ROWS = 12;
	const MASKED = [0, 1, COLS, 5 * COLS + 7, 5 * COLS + 8, 6 * COLS + 7];
	const field = gradientField(COLS, ROWS, MASKED);
	const mosaic = collapseBiomes(field, 12345);

	it('returns the field grid and one entry per cell', () => {
		expect(mosaic.grid).toBe(field.grid);
		expect(mosaic.cells.length).toBe(COLS * ROWS);
		expect(mosaic.cells).toBeInstanceOf(Int8Array);
	});

	it('plants every plantable cell with a class it actually wanted', () => {
		let planted = 0;
		for (let i = 0; i < mosaic.cells.length; i++) {
			const row = Array.from(field.weights.slice(i * K, i * K + K));
			const anyWeight = row.some((w) => w > 0);
			if (!anyWeight) continue;
			planted++;
			const cls = mosaic.cells[i];
			expect(cls).toBeGreaterThanOrEqual(0);
			expect(cls).toBeLessThan(K);
			expect(row[cls]).toBeGreaterThan(0);
		}
		expect(planted).toBe(COLS * ROWS - MASKED.length);
	});

	it('leaves the cells off watered ground at -1', () => {
		for (const i of MASKED) expect(mosaic.cells[i]).toBe(-1);
		const masked = [...mosaic.cells].filter((c) => c === -1).length;
		expect(masked).toBe(MASKED.length);
	});

	it('never puts a forbidden pair side by side', () => {
		let checked = 0;
		for (let i = 0; i < mosaic.cells.length; i++) {
			const a = mosaic.cells[i];
			if (a < 0) continue;
			for (const nb of neighborsOf(i, COLS, ROWS)) {
				const b = mosaic.cells[nb];
				if (b < 0) continue;
				checked++;
				expect(ADJACENCY[a][b]).toBeGreaterThan(0);
			}
		}
		expect(checked).toBeGreaterThan(0);
	});

	it('gives the same mosaic for the same seed and a different one for another', () => {
		const again = collapseBiomes(gradientField(COLS, ROWS, MASKED), 12345);
		expect(Array.from(again.cells)).toEqual(Array.from(mosaic.cells));

		const other = collapseBiomes(gradientField(COLS, ROWS, MASKED), 9876);
		expect(Array.from(other.cells)).not.toEqual(Array.from(mosaic.cells));
	});

	it('uses more than one class, so the mosaic is a mosaic', () => {
		const used = new Set([...mosaic.cells].filter((c) => c >= 0));
		expect(used.size).toBeGreaterThan(1);
	});

	it('leaves no patch under the confetti floor', () => {
		// The floor only applies where there is room for it: a plantable island
		// smaller than the floor cannot grow one.
		const regionOf = new Map<number, number>();
		for (const region of patches(
			mosaic.cells,
			COLS,
			ROWS,
			() => true,
			(i) => mosaic.cells[i] >= 0
		))
			for (const i of region) regionOf.set(i, region.length);

		const found = patches(
			mosaic.cells,
			COLS,
			ROWS,
			(a, b) => mosaic.cells[a] === mosaic.cells[b],
			(i) => mosaic.cells[i] >= 0
		);
		expect(found.length).toBeGreaterThan(0);
		for (const p of found) {
			if ((regionOf.get(p[0]) ?? 0) < MIN_PATCH_CELLS) continue;
			expect(p.length).toBeGreaterThanOrEqual(MIN_PATCH_CELLS);
		}
	});

	it('holds all of that across a spread of seeds', () => {
		for (const seed of [1, 2, 7, 41, 1009]) {
			const m = collapseBiomes(gradientField(COLS, ROWS, MASKED), seed);
			for (let i = 0; i < m.cells.length; i++) {
				const a = m.cells[i];
				if (a < 0) continue;
				expect(field.weights[i * K + a]).toBeGreaterThan(0);
				for (const nb of neighborsOf(i, COLS, ROWS)) {
					const b = m.cells[nb];
					if (b >= 0) expect(ADJACENCY[a][b]).toBeGreaterThan(0);
				}
			}
			for (const p of patches(
				m.cells,
				COLS,
				ROWS,
				(a, b) => m.cells[a] === m.cells[b],
				(i) => m.cells[i] >= 0
			))
				expect(p.length).toBeGreaterThanOrEqual(MIN_PATCH_CELLS);
		}
	});

	it('handles a field with nothing plantable in it at all', () => {
		const empty = gradientField(4, 4, [...Array(16).keys()]);
		const m = collapseBiomes(empty, 3);
		expect([...m.cells]).toEqual(new Array(16).fill(-1));
	});

	it('gives up after the restart cap when the field cannot be satisfied', () => {
		// Three cells in a row, each with exactly one option: succulents, then
		// vegetables, then lawn. The middle cell is banned against both of its
		// neighbors and has nothing else to become, so every attempt dies.
		const stuck = gradientField(3, 1);
		stuck.weights.fill(0);
		stuck.weights[0 * K + idx('succulents')] = 1;
		stuck.weights[1 * K + idx('vegetables')] = 1;
		stuck.weights[2 * K + idx('lawn')] = 1;
		expect(() => collapseBiomes(stuck, 11)).toThrow(/50 restarts/);
	});

	it('plants a single-option field with that single option', () => {
		const one = gradientField(5, 5);
		one.weights.fill(0);
		for (let i = 0; i < 25; i++) one.weights[i * K + idx('natives')] = 1;
		const m = collapseBiomes(one, 4);
		expect([...m.cells]).toEqual(new Array(25).fill(idx('natives')));
	});
});
