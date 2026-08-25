/**
 * Heatmap rendering for the plan view. Pure functions, no reactivity.
 *
 * The water raster (one value per analysis cell) becomes a tiny PNG — one
 * pixel per cell — returned as a data URL that the SVG stretches over the
 * whole yard. NaN cells (nothing planted there) stay fully transparent.
 */
import type { AnalysisGrid, GridSpec, MoistureSeries, Yard } from '#lib';
import { bbox, pointInRing, TARGET_MM_PER_WEEK } from '#lib';

/** The two layers drawn off the weekly water report. */
export type WaterHeatmapMode = 'depth' | 'vsTarget';

/** Every water layer the plan can wear, the soil clock's frames included. */
export type HeatmapMode = WaterHeatmapMode | 'moisture';

export interface Heatmap {
	/** PNG data URL at grid resolution. */
	url: string;
	/** Top of the depth ramp, mm/week (0 in vsTarget mode). */
	maxMm: number;
}

/** Sequential single-hue ramp for "how much lands", light (little) to dark (lots). */
export const DEPTH_STOPS = [
	'#eaf0f8',
	'#c9d6ea',
	'#a3bbd9',
	'#7b9cc4',
	'#5680ac',
	'#3a5c8c',
	'#2b4569'
] as const;

/** Diverging ramp for "next to its goal": dry terracotta, neutral middle, wet steel blue. */
export const DIVERGING_STOPS = ['#b55f3b', '#b6afa6', '#3e68a8'] as const;

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const DEPTH_RGB: Rgb[] = DEPTH_STOPS.map(hexToRgb);
const DIVERGING_RGB: Rgb[] = DIVERGING_STOPS.map(hexToRgb);

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Piecewise-linear interpolation through a list of color stops, t in [0, 1]. */
function rampColor(stops: Rgb[], t: number): Rgb {
	const x = clamp(t, 0, 1) * (stops.length - 1);
	const i = Math.min(stops.length - 2, Math.floor(x));
	const f = x - i;
	const a = stops[i];
	const b = stops[i + 1];
	return [
		Math.round(a[0] + (b[0] - a[0]) * f),
		Math.round(a[1] + (b[1] - a[1]) * f),
		Math.round(a[2] + (b[2] - a[2]) * f)
	];
}

/**
 * Weekly watering target (mm) at each grid cell center: the target of the
 * plot kind containing it, 0 where nothing planted sits. Mirrors the
 * first-plot-wins membership rule the analysis raster uses.
 */
export function buildTargetRaster(yard: Yard, grid: GridSpec): Float32Array {
	const out = new Float32Array(grid.cols * grid.rows);
	const planted = yard.plots.filter((p) => TARGET_MM_PER_WEEK[p.kind] > 0);
	for (const plot of planted) {
		const target = TARGET_MM_PER_WEEK[plot.kind];
		const bb = bbox(plot.ring);
		const c0 = clamp(Math.floor((bb.min[0] - grid.origin[0]) / grid.cellM), 0, grid.cols - 1);
		const c1 = clamp(Math.floor((bb.max[0] - grid.origin[0]) / grid.cellM), 0, grid.cols - 1);
		const r0 = clamp(Math.floor((bb.min[1] - grid.origin[1]) / grid.cellM), 0, grid.rows - 1);
		const r1 = clamp(Math.floor((bb.max[1] - grid.origin[1]) / grid.cellM), 0, grid.rows - 1);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * grid.cols + c;
				if (out[idx] > 0) continue;
				const px = grid.origin[0] + (c + 0.5) * grid.cellM;
				const py = grid.origin[1] + (r + 0.5) * grid.cellM;
				if (pointInRing([px, py], plot.ring)) out[idx] = target;
			}
		}
	}
	return out;
}

/** 98th percentile of the finite cells; 0 if there are none. */
function p98(values: Float32Array): number {
	const finite: number[] = [];
	for (const v of values) if (Number.isFinite(v)) finite.push(v);
	if (finite.length === 0) return 0;
	finite.sort((a, b) => a - b);
	return finite[Math.floor(0.98 * (finite.length - 1))];
}

/** Render the water raster as a PNG data URL, one pixel per cell. */
export function renderHeatmap(
	grid: AnalysisGrid,
	mode: WaterHeatmapMode,
	targetRaster: Float32Array
): Heatmap {
	const { cols, rows, mmPerWeek } = grid;
	const canvas = document.createElement('canvas');
	canvas.width = cols;
	canvas.height = rows;
	const ctx = canvas.getContext('2d');
	if (!ctx) return { url: '', maxMm: 0 };
	const img = ctx.createImageData(cols, rows);
	const px = img.data;

	let maxMm = 0;
	if (mode === 'depth') {
		let maxTarget = 0;
		for (const t of targetRaster) if (t > maxTarget) maxTarget = t;
		maxMm = Math.max(1.5 * maxTarget, p98(mmPerWeek));
		if (maxMm <= 0) maxMm = 1;
	}

	for (let i = 0; i < cols * rows; i++) {
		const mm = mmPerWeek[i];
		let rgb: Rgb | null = null;
		if (Number.isFinite(mm)) {
			if (mode === 'depth') {
				rgb = rampColor(DEPTH_RGB, mm / maxMm);
			} else {
				const target = targetRaster[i];
				if (target > 0) {
					const t = clamp((mm - target) / target, -1, 1);
					rgb = rampColor(DIVERGING_RGB, (t + 1) / 2);
				}
			}
		}
		const o = i * 4;
		if (rgb) {
			px[o] = rgb[0];
			px[o + 1] = rgb[1];
			px[o + 2] = rgb[2];
			px[o + 3] = 255;
		} else {
			px[o + 3] = 0;
		}
	}

	ctx.putImageData(img, 0, 0);
	return { url: canvas.toDataURL('image/png'), maxMm };
}

// ---------------------------------------------------------------------------
// Soil moisture: one frame of the soil clock
// ---------------------------------------------------------------------------

/**
 * Stored water in a cell as a percentage of what the soil holds when full.
 * 0 = wilting point, 100 = field capacity; a cell still draining after a run
 * reads above 100. NaN where nothing is planted.
 */
export function moisturePct(storedMm: number, capacityMm: number): number {
	if (!Number.isFinite(storedMm) || !Number.isFinite(capacityMm) || capacityMm <= 0) return NaN;
	return Math.max(0, (storedMm / capacityMm) * 100);
}

/**
 * Render one soil-clock frame as a PNG data URL, one pixel per cell, through
 * the same steel-blue ramp the depth layer uses: light is dry ground, dark is
 * a full bucket. Anything still above field capacity sits at the dark end.
 * Cells with no bucket stay transparent.
 */
export function renderMoistureFrame(series: MoistureSeries, frame: number): string {
	const { cols, rows } = series.grid;
	const stored = series.frames[frame];
	if (!stored) return '';
	const canvas = document.createElement('canvas');
	canvas.width = cols;
	canvas.height = rows;
	const ctx = canvas.getContext('2d');
	if (!ctx) return '';
	const img = ctx.createImageData(cols, rows);
	const px = img.data;
	for (let i = 0; i < cols * rows; i++) {
		const pct = moisturePct(stored[i], series.capacityMm[i]);
		const o = i * 4;
		if (Number.isFinite(pct)) {
			const [r, g, b] = rampColor(DEPTH_RGB, pct / 100);
			px[o] = r;
			px[o + 1] = g;
			px[o + 2] = b;
			px[o + 3] = 255;
		} else {
			px[o + 3] = 0;
		}
	}
	ctx.putImageData(img, 0, 0);
	return canvas.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Telling the time in plain words
// ---------------------------------------------------------------------------

/** The fortnight starts on a Monday, so day 0 is Monday. */
const DAY_NAMES = [
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday',
	'Sunday'
] as const;

/** Short forms for the ticks under the scrubber. */
const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** What you would call the hour out loud, by the hour it starts at. */
function timeOfDay(hour: number): string {
	if (hour < 6) return 'before dawn';
	if (hour < 12) return 'morning';
	if (hour < 18) return 'midafternoon';
	return 'evening';
}

/**
 * The moment a frame sits at, in words you would say: "Thursday, before dawn".
 * The second week of the run says "next Thursday" so the two halves of the
 * fortnight never read the same. Never surfaces a frame number or an hour
 * count — those are the machine's business.
 */
export function momentLabel(frame: number, stepHours = 6): string {
	const hour = Math.max(0, Math.round(frame * stepHours));
	const day = Math.floor(hour / 24);
	const prefix = day >= 7 ? 'next ' : '';
	return `${prefix}${DAY_NAMES[day % 7]}, ${timeOfDay(hour % 24)}`;
}

/** One tick per day of the run: the frame it starts at, and "Mon" … "Sun". */
export function dayTicks(frameCount: number, stepHours = 6): { frame: number; label: string }[] {
	const framesPerDay = Math.max(1, Math.round(24 / stepHours));
	const ticks: { frame: number; label: string }[] = [];
	for (let frame = 0; frame < frameCount; frame += framesPerDay) {
		ticks.push({ frame, label: DAY_SHORT[Math.floor(frame / framesPerDay) % 7] });
	}
	return ticks;
}
