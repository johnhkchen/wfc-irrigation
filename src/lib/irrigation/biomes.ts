/**
 * Biomes: which plants could live in each cell, and how happily.
 *
 * Whittaker's biome diagram reads a place off two axes — mean temperature and
 * annual precipitation — and names what grows there. This is the same idea
 * with the two things a yard actually varies:
 *
 * - **Axis 1, moisture regime.** The soil clock ({@link MoistureSeries}) gives
 *   every cell a fortnight of stored plant-available water. Two numbers
 *   summarize it: the cell's *mean % PAW* over the series, and whether real
 *   *dry-down troughs* happen — the soil genuinely drying out and being soaked
 *   again, not merely sitting damp at some average. The two ends of this axis
 *   are the dry-down note in irrigation-numbers.md § Scheduling & audit:
 *   low-water natives and succulents want deep, infrequent water with a true
 *   dry-down between events and are harmed by steady dampness, while
 *   vegetables and turf want steady moisture near field capacity.
 * - **Axis 2, soil texture.** The same mean moisture reads differently in
 *   sand than in clay: succulents rot in heavy clay however dry the average
 *   says it is, and vegetables sulk in it too.
 *
 * The two combine per cell into a weight for each of the seven
 * {@link PlantingClass}es:
 *
 * ```
 * weight = band(meanPctPaw) x dryDownGate x CLASS_SOIL[class][soil]
 * ```
 *
 * `band` is 1.0 inside the class's {@link CLASS_MOISTURE} band and fades
 * linearly to 0 over {@link BAND_FADE_POINTS} percentage points outside it.
 * `dryDownGate` is 0 when a class that *needs* dry-down never gets one, or a
 * class that does not *tolerate* it gets one anyway; 1 otherwise. The seven
 * weights of a cell are then normalized to sum to 1, so a cell says how it
 * would split its planting, not how strongly it feels. Cells off watered
 * ground (NaN capacity) get an all-zero row.
 *
 * Everything here is pure and framework-free — no DOM, nothing random, same
 * series in, bit-identical field out. T-008-02 collapses this field into a
 * mosaic, so the shape of {@link SuitabilityField} is the contract.
 */
import type { GridSpec, SoilTexture, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import { DRY_DOWN_REWET_POINTS, DRY_DOWN_TROUGH_PCT } from './regime';

/**
 * The planting classes, in the fixed order the legend and colorway index into
 * (T-008-03). Driest first, thirstiest last.
 */
export type PlantingClass =
	'succulents' | 'natives' | 'mediterranean' | 'lawn' | 'perennials' | 'vegetables' | 'fruit-trees';

/** The seven classes in their fixed order. */
export const PLANTING_CLASSES: readonly PlantingClass[] = [
	'succulents',
	'natives',
	'mediterranean',
	'lawn',
	'perennials',
	'vegetables',
	'fruit-trees'
] as const;

/** Where a class sits on the moisture axis. */
export interface ClassMoisture {
	/** Happy band of series-mean stored water, % of PAW: [lo, hi] inclusive. */
	meanPctPaw: readonly [number, number];
	/** Can this class survive the soil genuinely drying out between soakings? */
	toleratesDryDown: boolean;
	/** Does it *want* that dry-down — is steady dampness harm rather than care? */
	needsDryDown: boolean;
}

/**
 * Axis 1 per class. Anchored to irrigation-numbers.md § Scheduling & audit:
 * "low-water natives/succulents want deep, infrequent watering with genuine
 * dry-down between events; steady dampness harms them. Vegetables/turf want
 * steady moisture near FC." The bands walk from the dry end of that sentence
 * to the wet end; tests read these numbers rather than restating them.
 */
export const CLASS_MOISTURE: Record<PlantingClass, ClassMoisture> = {
	succulents: { meanPctPaw: [5, 35], toleratesDryDown: true, needsDryDown: true },
	natives: { meanPctPaw: [15, 50], toleratesDryDown: true, needsDryDown: true },
	mediterranean: { meanPctPaw: [25, 55], toleratesDryDown: true, needsDryDown: false },
	lawn: { meanPctPaw: [50, 85], toleratesDryDown: false, needsDryDown: false },
	perennials: { meanPctPaw: [35, 75], toleratesDryDown: true, needsDryDown: false },
	vegetables: { meanPctPaw: [55, 90], toleratesDryDown: false, needsDryDown: false },
	'fruit-trees': { meanPctPaw: [40, 80], toleratesDryDown: true, needsDryDown: false }
};

/**
 * Axis 2 per class: how well the class does in each soil texture, as a
 * multiplier in [0, 1]. Succulents want the sharp drainage of sand and rot in
 * clay; lawns and perennials are easy-going; vegetables want loam and dislike
 * heavy clay.
 */
export const CLASS_SOIL: Record<PlantingClass, Record<SoilTexture, number>> = {
	succulents: { sand: 1.0, loam: 0.7, clay: 0.3 },
	natives: { sand: 1.0, loam: 0.9, clay: 0.6 },
	mediterranean: { sand: 0.9, loam: 1.0, clay: 0.5 },
	lawn: { sand: 0.7, loam: 1.0, clay: 0.8 },
	perennials: { sand: 0.7, loam: 1.0, clay: 0.8 },
	vegetables: { sand: 0.7, loam: 1.0, clay: 0.4 },
	'fruit-trees': { sand: 0.8, loam: 1.0, clay: 0.6 }
};

/**
 * How far outside its band a class fades to nothing, in percentage points of
 * PAW. Ten points is about one watering's worth of storage — close enough to
 * the band to be worth a try, past it a different plant belongs there.
 */
export const BAND_FADE_POINTS = 10;

/** Per-cell planting weights over the whole grid. */
export interface SuitabilityField {
	grid: GridSpec;
	/** The classes each row indexes, in {@link PLANTING_CLASSES} order. */
	classes: readonly PlantingClass[];
	/**
	 * Row-major cells x 7 weights, cell-major stride 7: cell (c, r)'s weight
	 * for `classes[k]` lives at `((r * grid.cols + c) * 7) + k`. Each cell's
	 * seven weights sum to 1, or are all zero where nothing can be planted.
	 */
	weights: Float32Array;
}

/** One admitted class for a cell. */
export interface ClassWeight {
	class: PlantingClass;
	weight: number;
}

/**
 * Band membership: 1.0 inside [lo, hi], fading linearly to 0 over
 * {@link BAND_FADE_POINTS} outside either end.
 */
function bandWeight(meanPct: number, band: readonly [number, number]): number {
	const [lo, hi] = band;
	if (meanPct >= lo && meanPct <= hi) return 1;
	const dist = meanPct < lo ? lo - meanPct : meanPct - hi;
	return Math.max(0, 1 - dist / BAND_FADE_POINTS);
}

/**
 * Does this curve show a genuine dry-down — a trough at or under
 * {@link DRY_DOWN_TROUGH_PCT} that is later soaked back up by at least
 * {@link DRY_DOWN_REWET_POINTS} percentage points?
 *
 * Same test `regime.ts` applies to a zone's curve, cell by cell here. A cell
 * held flat at a low value is *not* dry-down: it never dries out and refills,
 * it is simply always thirsty.
 */
function hasDryDownTrough(pct: readonly number[]): boolean {
	let trough = Infinity;
	for (const v of pct) {
		if (!Number.isFinite(v)) continue;
		if (v <= DRY_DOWN_TROUGH_PCT) trough = Math.min(trough, v);
		if (trough < Infinity && v - trough >= DRY_DOWN_REWET_POINTS) return true;
	}
	return false;
}

/**
 * Cross a moisture series with the yard's soil into per-cell planting weights.
 *
 * The grid is the series' own, so a suitability field lines up cell for cell
 * with the moisture layer it came from.
 */
export function buildSuitability(series: MoistureSeries, yard: Yard): SuitabilityField {
	const { grid, frames, capacityMm } = series;
	const n = grid.cols * grid.rows;
	const k = PLANTING_CLASSES.length;
	const weights = new Float32Array(n * k);
	const soil = yard.soil;
	const pct: number[] = new Array(frames.length);

	for (let i = 0; i < n; i++) {
		const cap = capacityMm[i];
		if (!Number.isFinite(cap) || cap <= 0) continue;

		// The cell's own moisture curve, % of PAW.
		let sum = 0;
		let seen = 0;
		for (let f = 0; f < frames.length; f++) {
			const stored = frames[f][i];
			const v = Number.isFinite(stored) ? (stored / cap) * 100 : NaN;
			pct[f] = v;
			if (Number.isFinite(v)) {
				sum += v;
				seen++;
			}
		}
		if (seen === 0) continue;

		const meanPct = sum / seen;
		const dryDown = hasDryDownTrough(pct);

		// Raw weights, then normalize across the classes of this cell.
		const raw = new Array<number>(k);
		let total = 0;
		for (let c = 0; c < k; c++) {
			const cls = PLANTING_CLASSES[c];
			const moisture = CLASS_MOISTURE[cls];
			let w = bandWeight(meanPct, moisture.meanPctPaw);
			if (moisture.needsDryDown && !dryDown) w = 0;
			if (!moisture.toleratesDryDown && dryDown) w = 0;
			w *= CLASS_SOIL[cls][soil];
			raw[c] = w;
			total += w;
		}
		if (total <= 0) continue;
		for (let c = 0; c < k; c++) weights[i * k + c] = raw[c] / total;
	}

	return { grid, classes: PLANTING_CLASSES, weights };
}

/**
 * What could live in one cell: only the classes with a weight above zero,
 * heaviest first, weights summing to 1. A cell off watered ground, or one no
 * class will have, returns `[]`.
 */
export function suitabilityAt(field: SuitabilityField, col: number, row: number): ClassWeight[] {
	const { grid, classes, weights } = field;
	if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return [];
	const base = (row * grid.cols + col) * classes.length;
	const out: ClassWeight[] = [];
	for (let c = 0; c < classes.length; c++) {
		const w = weights[base + c];
		if (w > 0) out.push({ class: classes[c], weight: w });
	}
	out.sort((a, b) => b.weight - a.weight || classes.indexOf(a.class) - classes.indexOf(b.class));
	return out;
}
