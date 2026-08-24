/**
 * Soil clock: gives the weekly water report time.
 *
 * Every analysis cell is a bucket of plant-available water (PAW). It fills
 * while its zone runs — no faster than the soil can drink, the rest running
 * off — drains whatever sits above field capacity, and is drawn down every day
 * by evapotranspiration. The result is a frame series: stored mm per cell at
 * every step of a fortnight.
 *
 * Conventions are types.ts's: meters, y down, depth in mm. Rasters are
 * row-major over `grid` exactly like `AnalysisGrid.mmPerWeek`, NaN where no
 * watered plot covers the cell. Nothing here touches the DOM, and nothing here
 * is random: same inputs, bit-identical series.
 *
 * The bucket numbers come from docs/knowledge/irrigation-numbers.md
 * (§ Soil buckets, § Scheduling & audit); each table below cites its line.
 */
import type {
	DripNetwork,
	GridSpec,
	Hydrozone,
	PlotKind,
	SoilTexture,
	SprinklerLayout,
	Yard
} from './types';
import { analyze } from './analysis';
import { bbox, pointInRing } from './geometry';

// ---------------------------------------------------------------------------
// The bucket tables
// ---------------------------------------------------------------------------

/**
 * Available water capacity — mm of plant-available water per meter of soil.
 *
 * irrigation-numbers.md § Soil buckets: "NRCS feel-method groupings: coarse
 * ~50-100 mm/m, medium ~125-175 mm/m, fine ~130-200 mm/m." Mid-band values,
 * with clay a touch under loam because the wilting point climbs faster than
 * field capacity does. (UNL PASSEL Table 3.1; USDA-NRCS)
 */
export const AWC_MM_PER_M: Record<SoilTexture, number> = {
	sand: 65,
	loam: 150,
	clay: 135
};

/**
 * Root depth the bucket is measured over, meters — how deep the watering has
 * to wet before the rest is out of reach. Turf is shallow, shrubs deeper, a
 * tree well deeper still. Hardscape has no bucket at all (NaN).
 */
export const ROOT_DEPTH_M: Record<PlotKind, number> = {
	lawn: 0.15,
	bed: 0.3,
	'tree-well': 0.6,
	structure: NaN,
	paving: NaN
};

/**
 * Basic intake rate, mm/hr — the fastest the soil will take water in. Anything
 * applied above this runs off.
 *
 * irrigation-numbers.md § Soil buckets: "fine sand 0.50-0.75 in/hr; sandy loam
 * 0.35-0.50; silt loam 0.25-0.40; clay 0.10-0.20 in/hr". Converted at 25.4
 * mm/in: sand 0.6 in/hr = 15, loam ~0.31 in/hr = 8, clay 0.15 in/hr = 3.8.
 * (UC ANR 8216)
 */
export const INTAKE_MM_PER_HR: Record<SoilTexture, number> = {
	sand: 15,
	loam: 8,
	clay: 3.8
};

/**
 * Half-life of the water sitting above field capacity, hours — how long
 * gravity takes to pull half the surplus down past the roots.
 *
 * irrigation-numbers.md § Soil buckets: "Drainage to field capacity: sand
 * ~24 h; silt/clay 2-3 days. Water above FC = deep percolation, lost."
 * (UMN Extension; Oklahoma State)
 */
export const DRAIN_HALF_LIFE_H: Record<SoilTexture, number> = {
	sand: 12,
	loam: 30,
	clay: 60
};

/**
 * Reference evapotranspiration, mm/day — the peak-summer default.
 * irrigation-numbers.md § Scheduling & audit: "ETL = ETo x KL". (UC ANR WUCOLS)
 */
export const ETO_MM_PER_DAY = 5;

/**
 * Landscape coefficient KL by plot kind — WUCOLS-flavored defaults, so the
 * draw on a cell is ETL = ETo x KL. Turf is thirsty and fully covered, a mixed
 * bed shades its own soil, a tree well sits in between.
 * irrigation-numbers.md § Scheduling & audit. (UC ANR WUCOLS)
 */
export const PLOT_KL: Record<PlotKind, number> = {
	lawn: 0.8,
	bed: 0.5,
	'tree-well': 0.7,
	structure: NaN,
	paving: NaN
};

/** Analysis raster cell size, meters — matches `analyze`'s default. */
export const ANALYSIS_CELL_M = 0.25;

/**
 * The pre-dawn hour the auto-generated program starts its runs at.
 * irrigation-numbers.md § Stations & electrical: "Watering window: pre-dawn to
 * mid-morning (Iowa State 5-9 am; U. Maryland 4-10 am)". With the default
 * 6-hour step this lands every run in the 04:00-06:00 part of the first frame
 * of its day.
 */
export const PRE_DAWN_HOUR = 4;

/** Plot kinds that hold a bucket; everything else is hardscape. */
const WATERED_KINDS = new Set<PlotKind>(['lawn', 'bed', 'tree-well']);

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * One valve opening: zone, weekday (0-6), clock hour (0-23), minutes.
 * Deliberately local and minimal — the controller/program types live
 * elsewhere and this module does not depend on them.
 */
export interface ScheduledRun {
	zoneId: string;
	/** Day of the week, 0-6. A program is weekly and repeats across the run. */
	day: number;
	/** Clock hour the valve opens, 0-23. */
	startHour: number;
	/** Minutes the valve stays open. */
	minutes: number;
}

/** Knobs for what-if runs; every default reproduces the documented model. */
export interface SimulateOptions {
	/**
	 * Reference ET, mm/day. Defaults to {@link ETO_MM_PER_DAY}; 0 freezes the
	 * ET draw, which is how you watch drainage on its own.
	 */
	etoMmPerDay?: number;
	/**
	 * mm above field capacity every bucket starts at. Default 0 — full at field
	 * capacity, the documented initial condition. Positive values start the run
	 * mid-drain, e.g. the morning after a downpour.
	 */
	initialSurplusMm?: number;
}

/** Stored soil water over time, one raster per elapsed step. */
export interface MoistureSeries {
	grid: GridSpec;
	/** Hours of simulated time per frame. */
	stepHours: number;
	/**
	 * Stored plant-available water, mm per cell, row-major over `grid`.
	 * 0 = wilting point. Values transiently exceed `capacityMm` while surplus
	 * above field capacity is still draining. NaN off watered ground.
	 */
	frames: Float32Array[];
	/** Field capacity per cell, mm of PAW (AWC x root depth). NaN off watered ground. */
	capacityMm: Float32Array;
	/** Cumulative runoff per cell over the whole run, mm. NaN off watered ground. */
	runoffMm: Float32Array;
	/** Cumulative deep percolation per cell over the whole run, mm. NaN off watered ground. */
	deepPercMm: Float32Array;
}

// ---------------------------------------------------------------------------
// Programs
// ---------------------------------------------------------------------------

/**
 * The weekly program implied by the zones' regimens when no controller
 * program is given: run *i* of *n* lands on day `floor(i * 7 / n)` at the
 * pre-dawn hour, for `regimen.minutes`. Deterministic, and spread across the
 * week rather than bunched at the front of it.
 */
export function defaultProgram(zones: Hydrozone[]): ScheduledRun[] {
	const runs: ScheduledRun[] = [];
	for (const zone of zones) {
		const n = Math.max(0, Math.floor(zone.regimen.runsPerWeek));
		for (let i = 0; i < n; i++) {
			runs.push({
				zoneId: zone.id,
				day: Math.floor((i * 7) / n),
				startHour: PRE_DAWN_HOUR,
				minutes: zone.regimen.minutes
			});
		}
	}
	return runs;
}

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------

const clampi = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Run the soil clock.
 *
 * Each frame, in order: whatever runs start in it are applied (capped at the
 * soil's intake rate, the excess booked as runoff), then any storage above
 * field capacity decays toward deep percolation, then ET takes its slice.
 *
 * Inflow is not re-derived from head or emitter physics — it is `analyze`'s
 * weekly mm raster for that zone alone, divided down to mm per minute of run
 * time, so a run of *m* minutes lands *m* minutes' worth wherever the analysis
 * layer says that zone's water goes.
 *
 * @param program Weekly schedule. Omitted, the zones' regimens generate one
 *   (see {@link defaultProgram}). Either way it repeats every 7 days for the
 *   length of the run.
 * @param days Days of simulated time.
 * @param stepHours Hours per frame; `days * 24 / stepHours` frames come back.
 * @param opts What-if knobs; the defaults are the documented model.
 */
export function simulate(
	yard: Yard,
	zones: Hydrozone[],
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	program?: ScheduledRun[],
	days = 14,
	stepHours = 6,
	opts?: SimulateOptions
): MoistureSeries {
	const eto = opts?.etoMmPerDay ?? ETO_MM_PER_DAY;
	const initialSurplusMm = opts?.initialSurplusMm ?? 0;
	const cellM = ANALYSIS_CELL_M;
	const cols = Math.max(1, Math.ceil(yard.size[0] / cellM - 1e-9));
	const rows = Math.max(1, Math.ceil(yard.size[1] / cellM - 1e-9));
	const n = cols * rows;
	const grid: GridSpec = { origin: [0, 0], cellM, cols, rows };
	const frameCount = Math.max(0, Math.round((days * 24) / stepHours));

	// --- Which watered plot owns each cell (same rule as analyze: first plot
	// in yard order whose ring contains the cell center wins).
	const planted = yard.plots.filter((pl) => WATERED_KINDS.has(pl.kind));
	const cellKind = new Array<PlotKind | null>(n).fill(null);
	for (const plot of planted) {
		const bb = bbox(plot.ring);
		const c0 = clampi(Math.floor(bb.min[0] / cellM), 0, cols - 1);
		const c1 = clampi(Math.floor(bb.max[0] / cellM), 0, cols - 1);
		const r0 = clampi(Math.floor(bb.min[1] / cellM), 0, rows - 1);
		const r1 = clampi(Math.floor(bb.max[1] / cellM), 0, rows - 1);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * cols + c;
				if (
					cellKind[idx] === null &&
					pointInRing([(c + 0.5) * cellM, (r + 0.5) * cellM], plot.ring)
				) {
					cellKind[idx] = plot.kind;
				}
			}
		}
	}

	// --- Buckets: capacity, ET draw per frame, initial storage at field capacity.
	const awc = AWC_MM_PER_M[yard.soil];
	const intake = INTAKE_MM_PER_HR[yard.soil];
	const halfLife = DRAIN_HALF_LIFE_H[yard.soil];
	/** Fraction of the above-FC surplus that drains away in one frame. */
	const drainFrac = 1 - Math.pow(2, -stepHours / halfLife);

	const capacityMm = new Float32Array(n);
	const etPerFrame = new Float64Array(n);
	const stored = new Float64Array(n);
	const runoff = new Float64Array(n);
	const deepPerc = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const kind = cellKind[i];
		if (kind === null) {
			capacityMm[i] = NaN;
			stored[i] = NaN;
			continue;
		}
		capacityMm[i] = awc * ROOT_DEPTH_M[kind];
		etPerFrame[i] = (eto * PLOT_KL[kind] * stepHours) / 24;
		stored[i] = capacityMm[i] + initialSurplusMm; // every cell starts full
	}

	// --- Inflow: analyze's weekly raster per zone, reduced to mm per run-minute.
	const perMinuteMm = new Map<string, Float32Array>();
	const zoneById = new Map(zones.map((z) => [z.id, z]));
	for (const zone of zones) {
		const weekMinutes = zone.regimen.minutes * zone.regimen.runsPerWeek;
		const raster = new Float32Array(n);
		if (weekMinutes > 0) {
			const report = analyze(
				yard,
				[zone],
				sprinklers.filter((l) => l.zoneId === zone.id),
				dripNets.filter((d) => d.zoneId === zone.id)
			);
			const weekly = report.grid.mmPerWeek;
			for (let i = 0; i < n; i++) {
				const mm = weekly[i];
				raster[i] = Number.isFinite(mm) ? mm / weekMinutes : 0;
			}
		}
		perMinuteMm.set(zone.id, raster);
	}

	// --- Program: bucket the runs by the frame they start in, repeating the
	// weekly schedule for as long as the run lasts.
	const weekly = program ?? defaultProgram(zones);
	const runsByFrame: ScheduledRun[][] = Array.from({ length: frameCount }, () => []);
	const weeks = Math.ceil(days / 7);
	for (let w = 0; w < weeks; w++) {
		for (const run of weekly) {
			if (!zoneById.has(run.zoneId)) continue;
			const hour = (run.day + w * 7) * 24 + run.startHour;
			const frame = Math.floor(hour / stepHours);
			if (frame >= 0 && frame < frameCount) runsByFrame[frame].push(run);
		}
	}

	// --- Step.
	const frames: Float32Array[] = [];
	for (let f = 0; f < frameCount; f++) {
		// Inflow, capped at the intake rate.
		for (const run of runsByFrame[f]) {
			const rate = perMinuteMm.get(run.zoneId);
			if (!rate) continue;
			const hours = run.minutes / 60;
			if (hours <= 0) continue;
			const cap = intake * hours;
			for (let i = 0; i < n; i++) {
				const gross = rate[i] * run.minutes;
				if (gross <= 0 || Number.isNaN(stored[i])) continue;
				const soaked = Math.min(gross, cap);
				stored[i] += soaked;
				runoff[i] += gross - soaked;
			}
		}

		// Drainage of everything above field capacity, then ET.
		for (let i = 0; i < n; i++) {
			if (Number.isNaN(stored[i])) continue;
			const surplus = stored[i] - capacityMm[i];
			if (surplus > 0) {
				const drained = surplus * drainFrac;
				stored[i] -= drained;
				deepPerc[i] += drained;
			}
			stored[i] = Math.max(0, stored[i] - etPerFrame[i]);
		}

		frames.push(Float32Array.from(stored));
	}

	const runoffMm = new Float32Array(n);
	const deepPercMm = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const off = cellKind[i] === null;
		runoffMm[i] = off ? NaN : runoff[i];
		deepPercMm[i] = off ? NaN : deepPerc[i];
	}

	return { grid, stepHours, frames, capacityMm, runoffMm, deepPercMm };
}
