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
import { makeRng } from './geometry';
import type { Profiler } from './profile';
import { NOOP_PROFILER } from './profile';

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
export function buildSuitability(
	series: MoistureSeries,
	yard: Yard,
	profiler: Profiler = NOOP_PROFILER
): SuitabilityField {
	const endField = profiler.start('what grows where: the suitability field');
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

	endField();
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

// ---------------------------------------------------------------------------
// Part 2 (T-008-02): collapsing the field into a mosaic.
// ---------------------------------------------------------------------------

/**
 * A finished planting mosaic: one class per cell, or nothing.
 *
 * The suitability field says what *could* live in each cell; the mosaic says
 * what *does*. Same grid, same class order.
 */
export interface BiomeMosaic {
	grid: GridSpec;
	/**
	 * Row-major `grid.cols * grid.rows`: the index of the cell's
	 * {@link PlantingClass} in {@link PLANTING_CLASSES}, or `-1` outside the
	 * plantable mask (a cell whose suitability row is all zero).
	 */
	cells: Int8Array;
}

/**
 * How happily two classes sit side by side, indexed in
 * {@link PLANTING_CLASSES} order. Symmetric; 1 is the default "fine, no
 * opinion". A **zero is a hard ban** — the solver never places the pair as
 * 4-neighbors, so something else has to buffer between them.
 *
 * The non-default pairs, each with its reason:
 *
 * - `vegetables x vegetables = 2` — a vegetable bed wants to be a *bed*: one
 *   watering schedule, one set of paths, one thing to net against birds.
 * - `vegetables x perennials = 2` — perennials are the classic bed border,
 *   near the same water and worked from the same paths.
 * - `succulents x vegetables = 0` — vegetable watering (steady, near field
 *   capacity) is exactly what rots a succulent; they cannot share a wet edge.
 * - `succulents x lawn = 0` — same reason, plus lawn spray drifts sideways
 *   onto whatever is next to it. A `perennials` or `natives` cell has to sit
 *   between them.
 *
 * Every other pair, the diagonal included, is 1.
 */
export const ADJACENCY: readonly (readonly number[])[] = buildAdjacency();

function buildAdjacency(): number[][] {
	const k = PLANTING_CLASSES.length;
	const m: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(1));
	const set = (a: PlantingClass, b: PlantingClass, w: number): void => {
		const i = PLANTING_CLASSES.indexOf(a);
		const j = PLANTING_CLASSES.indexOf(b);
		m[i][j] = w;
		m[j][i] = w;
	};
	set('vegetables', 'vegetables', 2);
	set('vegetables', 'perennials', 2);
	set('succulents', 'vegetables', 0);
	set('succulents', 'lawn', 0);
	return m;
}

/** Restart budget before {@link collapseBiomes} gives up. */
export const MAX_COLLAPSE_RESTARTS = 50;

/**
 * The smallest patch worth calling a planting. Anything under this many
 * 4-connected cells is confetti and gets folded into its dominant neighbor.
 */
export const MIN_PATCH_CELLS = 4;

/**
 * Collapse a suitability field into a coherent planting mosaic.
 *
 * Ordinary observe/propagate wave-function collapse, same discipline as the
 * drip solver in `wfc.ts`: each cell's domain starts as the classes it has any
 * suitability for, we repeatedly collapse the least-uncertain undecided cell
 * (lowest Shannon entropy over its weighted domain, ties by cell index),
 * sample within it by suitability times how well the pick sits beside its
 * settled neighbors, and prune the forbidden pairs out of the neighbors'
 * domains. A cell whose domain empties is a contradiction: throw the whole
 * attempt away and restart from the next derived seed.
 *
 * A last pass sweeps up the confetti — patches under {@link MIN_PATCH_CELLS}
 * cells merge into whichever class borders them most.
 *
 * Deterministic: same field and seed in, bit-identical mosaic out.
 *
 * @throws if {@link MAX_COLLAPSE_RESTARTS} restarts all hit contradictions.
 */
export function collapseBiomes(
	field: SuitabilityField,
	seed: number,
	profiler: Profiler = NOOP_PROFILER
): BiomeMosaic {
	const endMosaic = profiler.start('what grows where: collapse the mosaic');
	const { grid, weights } = field;
	const k = PLANTING_CLASSES.length;
	const n = grid.cols * grid.rows;

	// The plantable mask and each cell's starting domain.
	const base = new Uint8Array(n * k);
	const plantable = new Uint8Array(n);
	for (let i = 0; i < n; i++) {
		let any = 0;
		for (let c = 0; c < k; c++) {
			if (weights[i * k + c] > 0) {
				base[i * k + c] = 1;
				any = 1;
			}
		}
		plantable[i] = any;
	}

	const dom = new Uint8Array(n * k);
	const cells = new Int8Array(n);
	const entropy = new Float64Array(n);
	const wbuf = new Float64Array(k);

	/** Shannon entropy of cell `i`'s remaining domain, weighted by suitability. */
	const entropyOf = (i: number): number => {
		let total = 0;
		for (let c = 0; c < k; c++) if (dom[i * k + c]) total += weights[i * k + c];
		if (total <= 0) return 0;
		let h = 0;
		for (let c = 0; c < k; c++) {
			if (!dom[i * k + c]) continue;
			const p = weights[i * k + c] / total;
			if (p > 0) h -= p * Math.log(p);
		}
		return h;
	};

	const domainSize = (i: number): number => {
		let s = 0;
		for (let c = 0; c < k; c++) s += dom[i * k + c];
		return s;
	};

	for (let attempt = 0; attempt < MAX_COLLAPSE_RESTARTS; attempt++) {
		// Derived seed per restart: the golden-ratio step keeps successive
		// attempts far apart in the generator's state, not merely adjacent.
		const rng = makeRng((seed + attempt * 0x9e3779b1) >>> 0);
		dom.set(base);
		cells.fill(-1);
		for (let i = 0; i < n; i++) entropy[i] = plantable[i] ? entropyOf(i) : 0;

		let ok = true;
		for (;;) {
			// -- Observe: the undecided plantable cell with the lowest entropy,
			// ties broken by ascending cell index so the walk is input-only.
			let pick = -1;
			let bestH = Infinity;
			for (let i = 0; i < n; i++) {
				if (!plantable[i] || cells[i] >= 0) continue;
				if (entropy[i] < bestH) {
					bestH = entropy[i];
					pick = i;
				}
			}
			if (pick < 0) break; // every plantable cell is settled

			// -- Sample: suitability x how well each candidate sits beside the
			// neighbors that have already settled.
			const col = pick % grid.cols;
			const row = (pick - col) / grid.cols;
			let total = 0;
			for (let c = 0; c < k; c++) {
				let w = dom[pick * k + c] ? weights[pick * k + c] : 0;
				if (w > 0) {
					for (const nb of neighbors4(col, row, grid)) {
						const cls = cells[nb];
						if (cls >= 0) w *= ADJACENCY[c][cls];
					}
				}
				wbuf[c] = w;
				total += w;
			}
			if (total <= 0) {
				ok = false;
				break;
			}
			let r = rng() * total;
			let chosen = -1;
			for (let c = 0; c < k; c++) {
				if (wbuf[c] <= 0) continue;
				r -= wbuf[c];
				chosen = c;
				if (r <= 0) break;
			}
			cells[pick] = chosen;
			for (let c = 0; c < k; c++) dom[pick * k + c] = c === chosen ? 1 : 0;
			entropy[pick] = 0;

			// -- Propagate: undecided neighbors lose whatever the pick forbids.
			for (const nb of neighbors4(col, row, grid)) {
				if (!plantable[nb] || cells[nb] >= 0) continue;
				let changed = false;
				for (let c = 0; c < k; c++) {
					if (dom[nb * k + c] && ADJACENCY[chosen][c] === 0) {
						dom[nb * k + c] = 0;
						changed = true;
					}
				}
				if (!changed) continue;
				if (domainSize(nb) === 0) {
					ok = false;
					break;
				}
				entropy[nb] = entropyOf(nb);
			}
			if (!ok) break;
		}

		if (ok) {
			mergeSmallPatches(cells, weights, grid, k);
			endMosaic();
			return { grid, cells };
		}
	}

	endMosaic();
	throw new Error(
		`collapseBiomes: no contradiction-free mosaic in ${MAX_COLLAPSE_RESTARTS} restarts (seed ${seed})`
	);
}

/** The in-grid 4-neighbors of a cell, as row-major indices, N E S W. */
function neighbors4(col: number, row: number, grid: GridSpec): number[] {
	const out: number[] = [];
	if (row > 0) out.push((row - 1) * grid.cols + col);
	if (col + 1 < grid.cols) out.push(row * grid.cols + col + 1);
	if (row + 1 < grid.rows) out.push((row + 1) * grid.cols + col);
	if (col > 0) out.push(row * grid.cols + col - 1);
	return out;
}

/**
 * Fold confetti away: every 4-connected same-class patch under
 * {@link MIN_PATCH_CELLS} cells becomes whichever class borders it most,
 * repeating until nothing moves.
 *
 * A merge is only taken when the target class is genuinely plantable in every
 * cell of the patch and creates no forbidden adjacency on the patch's new
 * edge; when no candidate clears both, the patch is left as it is (better a
 * small patch than a banned pair or a plant in soil that will not have it).
 * Patches are visited in ascending cell index and candidates ranked by border
 * length then class order, so the sweep is input-only.
 *
 * This terminates: a taken merge always joins the patch to at least one
 * adjacent patch of the target class, so the sum of squared patch sizes
 * strictly increases and is bounded by `n^2`.
 */
function mergeSmallPatches(
	cells: Int8Array,
	weights: Float32Array,
	grid: GridSpec,
	k: number
): void {
	const n = grid.cols * grid.rows;
	const patch = new Int32Array(n);
	const stack: number[] = [];
	const members: number[] = [];

	for (let round = 0; round < n; round++) {
		patch.fill(-1);
		let moved = false;

		for (let start = 0; start < n; start++) {
			if (cells[start] < 0 || patch[start] >= 0) continue;
			const cls = cells[start];

			// Flood the patch.
			members.length = 0;
			stack.length = 0;
			stack.push(start);
			patch[start] = start;
			while (stack.length > 0) {
				const i = stack.pop() as number;
				members.push(i);
				const col = i % grid.cols;
				const row = (i - col) / grid.cols;
				for (const nb of neighbors4(col, row, grid)) {
					if (cells[nb] !== cls || patch[nb] >= 0) continue;
					patch[nb] = start;
					stack.push(nb);
				}
			}
			if (members.length >= MIN_PATCH_CELLS) continue;

			// How much of each class the patch borders on.
			const border = new Array<number>(k).fill(0);
			for (const i of members) {
				const col = i % grid.cols;
				const row = (i - col) / grid.cols;
				for (const nb of neighbors4(col, row, grid)) {
					if (patch[nb] === start) continue;
					const oc = cells[nb];
					if (oc >= 0 && oc !== cls) border[oc]++;
				}
			}

			// Candidates: most-bordering first, class order to break ties.
			const candidates: number[] = [];
			for (let c = 0; c < k; c++) if (border[c] > 0) candidates.push(c);
			candidates.sort((a, b) => border[b] - border[a] || a - b);

			for (const target of candidates) {
				let fits = true;
				for (const i of members) {
					if (weights[i * k + target] <= 0) {
						fits = false;
						break;
					}
					const col = i % grid.cols;
					const row = (i - col) / grid.cols;
					for (const nb of neighbors4(col, row, grid)) {
						if (patch[nb] === start) continue;
						const oc = cells[nb];
						if (oc >= 0 && ADJACENCY[target][oc] === 0) {
							fits = false;
							break;
						}
					}
					if (!fits) break;
				}
				if (!fits) continue;
				// The patch keeps its flood mark for the rest of this round (so it
				// is visited once), and next round re-floods it into its new home.
				for (const i of members) cells[i] = target;
				moved = true;
				break;
			}
		}

		if (!moved) return;
	}
}
