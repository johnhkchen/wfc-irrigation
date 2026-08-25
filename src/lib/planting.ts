/**
 * "What could grow here": turning a planting mosaic into something you can
 * look at, point at, and read out loud.
 *
 * Everything above {@link renderPlantingLayer} is pure and framework-free — no
 * DOM, nothing random — so the vitest server project covers it. The one
 * function that touches a canvas sits at the bottom, next to its own note, the
 * way `heatmap.ts` keeps its rendering.
 *
 * The prose lives here rather than in `src/lib/irrigation/` on purpose: the
 * planner core knows soil and water, not what a plant is called.
 */
import { PLANTING_CLASSES } from '#lib';
import type { BiomeMosaic, GridSpec, MoistureSeries, PlantingClass, SoilTexture, Vec2 } from '#lib';

// ---------------------------------------------------------------------------
// The colorway
// ---------------------------------------------------------------------------

/**
 * One color per planting class, in {@link PLANTING_CLASSES} order.
 *
 * The first four are the yard's fixed zone hexes, in their fixed order and
 * never repainted — a reader who has learned "steel blue is zone one" is not
 * asked to unlearn it here. The last three extend that set:
 *
 * - `#7b4fbf` violet for flowers,
 * - `#c2557f` rose for veggies,
 * - `#4f7a35` leaf green for fruit trees.
 *
 * Checked with the dataviz palette validator
 * (`node scripts/validate_palette.js "#3e68a8,#b55f3b,#00917d,#a3841f,#7b4fbf,#c2557f,#4f7a35" --mode light`)
 * — PASS on all five checks in both light and dark mode: lightness band,
 * chroma floor, adjacent CVD separation (worst pair `#00917d`↔`#b55f3b`,
 * ΔE 9.5 deutan / 13.3 tritan), normal-vision floor (worst pair
 * `#a3841f`↔`#00917d`, ΔE 16.1), and contrast against the surface.
 *
 * Seven categories cannot also clear the validator's *all-pairs* mode, and a
 * mosaic can put any two classes side by side, so this layer never leans on
 * color: every patch big enough to read wears its class glyph on the plan, the
 * legend chips are swatch + glyph + word, and clicking a patch says the class
 * in a sentence.
 */
export const PLANTING_COLORS: Record<PlantingClass, string> = {
	succulents: '#3e68a8',
	natives: '#b55f3b',
	mediterranean: '#00917d',
	lawn: '#a3841f',
	perennials: '#7b4fbf',
	vegetables: '#c2557f',
	'fruit-trees': '#4f7a35'
};

/** What each class is called out loud. No latin, no trade words. */
export const PLANTING_LABELS: Record<PlantingClass, string> = {
	succulents: 'succulents',
	natives: 'natives',
	mediterranean: 'herbs and shrubs',
	lawn: 'lawn',
	perennials: 'flowers',
	vegetables: 'veggies',
	'fruit-trees': 'fruit trees'
};

/**
 * A glyph per class, so a patch is never only a color. Picked to stay apart
 * from each other at the size a legend chip and a map label draw them.
 */
export const PLANTING_GLYPHS: Record<PlantingClass, string> = {
	succulents: '●',
	natives: '❋',
	mediterranean: '✿',
	lawn: '≡',
	perennials: '◆',
	vegetables: '✚',
	'fruit-trees': '▲'
};

/** Three plants per class — the ones a nursery has on the bench in spring. */
export const EXAMPLE_PLANTS: Record<PlantingClass, readonly [string, string, string]> = {
	succulents: ['aeonium', 'agave', 'sedum'],
	natives: ['manzanita', 'ceanothus', 'yarrow'],
	mediterranean: ['rosemary', 'lavender', 'sage'],
	lawn: ['fescue', 'ryegrass', 'clover'],
	perennials: ['salvia', 'daylily', 'coneflower'],
	vegetables: ['tomatoes', 'lettuce', 'beans'],
	'fruit-trees': ['apple', 'plum', 'fig']
};

// ---------------------------------------------------------------------------
// Patches: the things you can point at
// ---------------------------------------------------------------------------

/** One run of touching cells that all grow the same thing. */
export interface Patch {
	/**
	 * The patch's lowest cell index — stable for a given mosaic, so a selected
	 * patch survives a re-render without surviving a reshuffle.
	 */
	id: number;
	class: PlantingClass;
	/** How many cells it covers. */
	cells: number;
	/** Middle of the patch, in plan meters — where its glyph goes. */
	center: Vec2;
	/** How many of the yard's four sides the patch runs up against. */
	sides: number;
}

/** Every patch of a mosaic, plus which patch owns each cell. */
export interface PatchMap {
	grid: GridSpec;
	patches: Patch[];
	/** Row-major index into {@link patches}, or -1 where nothing grows. */
	owner: Int32Array;
}

/** The in-grid 4-neighbors of a cell, as row-major indices. */
function neighbors4(col: number, row: number, grid: GridSpec): number[] {
	const out: number[] = [];
	if (row > 0) out.push((row - 1) * grid.cols + col);
	if (col + 1 < grid.cols) out.push(row * grid.cols + col + 1);
	if (row + 1 < grid.rows) out.push((row + 1) * grid.cols + col);
	if (col > 0) out.push(row * grid.cols + col - 1);
	return out;
}

/**
 * Flood the mosaic into 4-connected same-class patches, in ascending cell
 * index — same mosaic in, same patches out, in the same order.
 */
export function mapPatches(mosaic: BiomeMosaic): PatchMap {
	const { grid, cells } = mosaic;
	const n = grid.cols * grid.rows;
	const owner = new Int32Array(n).fill(-1);
	const patches: Patch[] = [];
	const stack: number[] = [];

	for (let start = 0; start < n; start++) {
		const cls = cells[start];
		if (cls < 0 || owner[start] >= 0) continue;
		const index = patches.length;
		let count = 0;
		let sumCol = 0;
		let sumRow = 0;
		let left = false;
		let right = false;
		let top = false;
		let bottom = false;

		stack.length = 0;
		stack.push(start);
		owner[start] = index;
		while (stack.length > 0) {
			const i = stack.pop() as number;
			const col = i % grid.cols;
			const row = (i - col) / grid.cols;
			count++;
			sumCol += col;
			sumRow += row;
			if (col === 0) left = true;
			if (col === grid.cols - 1) right = true;
			if (row === 0) top = true;
			if (row === grid.rows - 1) bottom = true;
			for (const nb of neighbors4(col, row, grid)) {
				if (cells[nb] !== cls || owner[nb] >= 0) continue;
				owner[nb] = index;
				stack.push(nb);
			}
		}

		patches.push({
			id: start,
			class: PLANTING_CLASSES[cls],
			cells: count,
			center: [
				grid.origin[0] + (sumCol / count + 0.5) * grid.cellM,
				grid.origin[1] + (sumRow / count + 0.5) * grid.cellM
			],
			sides: Number(left) + Number(right) + Number(top) + Number(bottom)
		});
	}

	return { grid, patches, owner };
}

/** The patch under a plan point, or null where nothing grows. */
export function patchAtPoint(map: PatchMap, point: Vec2): Patch | null {
	const { grid, owner, patches } = map;
	const col = Math.floor((point[0] - grid.origin[0]) / grid.cellM);
	const row = Math.floor((point[1] - grid.origin[1]) / grid.cellM);
	if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return null;
	const i = owner[row * grid.cols + col];
	return i >= 0 ? patches[i] : null;
}

/** How many cells each class covers in a mosaic — 0 for the ones it left out. */
export function classCounts(mosaic: BiomeMosaic): Record<PlantingClass, number> {
	const counts = {} as Record<PlantingClass, number>;
	for (const cls of PLANTING_CLASSES) counts[cls] = 0;
	for (const c of mosaic.cells) if (c >= 0) counts[PLANTING_CLASSES[c]]++;
	return counts;
}

// ---------------------------------------------------------------------------
// Saying it out loud
// ---------------------------------------------------------------------------

/**
 * The patch's own share of a full bucket, averaged over its cells and over the
 * whole fortnight — the number the "dry / steady / damp" word comes off. NaN
 * when the series and the mosaic don't line up, or nothing is stored there.
 *
 * The series' grid is the mosaic's grid, so cell indices are shared.
 */
export function patchMoisturePct(series: MoistureSeries, map: PatchMap, patch: Patch): number {
	if (series.grid.cols !== map.grid.cols || series.grid.rows !== map.grid.rows) return NaN;
	const index = map.patches.indexOf(patch);
	if (index < 0) return NaN;
	let sum = 0;
	let seen = 0;
	for (let i = 0; i < map.owner.length; i++) {
		if (map.owner[i] !== index) continue;
		const cap = series.capacityMm[i];
		if (!Number.isFinite(cap) || cap <= 0) continue;
		for (const frame of series.frames) {
			const stored = frame[i];
			if (!Number.isFinite(stored)) continue;
			sum += (stored / cap) * 100;
			seen++;
		}
	}
	return seen > 0 ? sum / seen : NaN;
}

/** How wet the ground reads, in the word you'd use standing on it. */
export function dampWord(meanPct: number): string {
	if (!Number.isFinite(meanPct)) return 'unwatered';
	if (meanPct < 35) return 'dry';
	if (meanPct < 60) return 'steady';
	return 'damp';
}

/** What the soil feels like in the hand. */
export const SOIL_WORDS: Record<SoilTexture, string> = {
	sand: 'sandy',
	loam: 'loamy',
	clay: 'clay'
};

/** Whether a patch reads as a corner of the yard, an edge, or a patch in it. */
export function spotWord(patch: Patch): string {
	if (patch.sides >= 2) return 'corner';
	if (patch.sides === 1) return 'edge';
	return 'patch';
}

/**
 * The one sentence a clicked patch says: the ground, what suits it, and three
 * plants you could actually go and buy.
 */
export function patchSentence(patch: Patch, meanPct: number, soil: SoilTexture): string {
	const plants = EXAMPLE_PLANTS[patch.class].join(', ');
	return `This ${dampWord(meanPct)} ${SOIL_WORDS[soil]} ${spotWord(patch)} suits ${PLANTING_LABELS[patch.class]} — ${plants}.`;
}

// ---------------------------------------------------------------------------
// Drawing it
// ---------------------------------------------------------------------------

/**
 * The mosaic as raw RGBA, one pixel per cell, row-major. Cells nothing will
 * grow in stay fully transparent, the way the water layers leave unplanted
 * ground alone.
 */
export function plantingPixels(mosaic: BiomeMosaic): Uint8ClampedArray {
	const { grid, cells } = mosaic;
	const n = grid.cols * grid.rows;
	const rgb = PLANTING_CLASSES.map((cls) => {
		const hex = parseInt(PLANTING_COLORS[cls].slice(1), 16);
		return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
	});
	const px = new Uint8ClampedArray(n * 4);
	for (let i = 0; i < n; i++) {
		const c = cells[i];
		if (c < 0) continue;
		const o = i * 4;
		px[o] = rgb[c][0];
		px[o + 1] = rgb[c][1];
		px[o + 2] = rgb[c][2];
		px[o + 3] = 255;
	}
	return px;
}

/**
 * The mosaic as a PNG data URL the plan stretches over the whole yard — the
 * only thing in this module that needs a browser. Drawn once per mosaic and
 * kept, so panning and hovering never touch it.
 */
export function renderPlantingLayer(mosaic: BiomeMosaic): string {
	const { cols, rows } = mosaic.grid;
	const canvas = document.createElement('canvas');
	canvas.width = cols;
	canvas.height = rows;
	const ctx = canvas.getContext('2d');
	if (!ctx) return '';
	const img = ctx.createImageData(cols, rows);
	img.data.set(plantingPixels(mosaic));
	ctx.putImageData(img, 0, 0);
	return canvas.toDataURL('image/png');
}
