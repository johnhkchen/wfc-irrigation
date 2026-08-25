/**
 * Moisture regime: is a zone getting the *kind* of watering its plants want?
 *
 * The flat under/ok/over verdict in `analysis.ts` weighs a week's water against
 * a target depth. It cannot tell a lawn from a manzanita: steady dampness near
 * field capacity is exactly right for turf and slowly fatal for low-water
 * natives, which want a deep soaking and then a genuine dry-down before the
 * next one (irrigation-numbers.md § Scheduling & audit, dry-down note).
 *
 * Given a {@link MoistureSeries} from the soil clock, this module reduces each
 * frame to a zone-mean moisture — stored PAW as a percentage of capacity,
 * averaged over the cells the zone's plots own — and reads the shape of that
 * curve against the regime the zone's plants actually want.
 *
 * Conventions are types.ts's: meters, y down, depth in mm. Pure and
 * framework-free: no DOM, nothing random.
 */
import type { Hydrozone, PlotKind, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import { bbox, pointInRing } from './geometry';

/** How a zone's moisture curve came out against the regime its plants want. */
export type RegimeFit = 'good' | 'too-wet' | 'too-dry' | 'whiplash';

/**
 * The moisture regime a zone's plants want.
 *
 * `steady` — hold near field capacity, refill before the bucket runs low
 * (turf, vegetables, most beds). `dry-down` — soak deeply, then let the soil
 * actually dry out before the next run (low-water natives, succulents, and
 * tree wells, which are watered deep and seldom).
 */
export type PlantWaterStyle = 'steady' | 'dry-down';

/** One zone's regime reading. */
export interface RegimeVerdict {
	zoneId: string;
	regimeFit: RegimeFit;
	/** Frames spent in the stress the zone's style cares about (see below). */
	stressFrames: number;
}

// ---------------------------------------------------------------------------
// Thresholds — every number here is a named constant so tests can reference it
// ---------------------------------------------------------------------------

/**
 * The refill line, % of plant-available water. A `steady` zone that drops
 * below this is running its plants into stress.
 *
 * irrigation-numbers.md § Soil buckets: "MAD: 50% of plant-available water is
 * the default refill trigger; most crops stress at 30-50% depletion."
 * (UMN; NRCS)
 */
export const MAD_PCT = 50;

/**
 * Share of frames a `steady` zone must spend at or above {@link MAD_PCT} to
 * pass. Below it, the zone is `too-dry`. A tenth of a fortnight of depletion
 * is a rough week's slip, not a broken schedule.
 */
export const STEADY_OK_FRACTION = 0.9;

/**
 * Above this — 100% of PAW — the bucket is over field capacity and the surplus
 * is on its way past the roots.
 *
 * irrigation-numbers.md § Soil buckets: "Water above FC = deep percolation,
 * lost." (UMN Extension; Oklahoma State)
 */
export const FIELD_CAPACITY_PCT = 100;

/**
 * Share of frames above field capacity that makes a zone `too-wet`. Draining
 * for a few hours after a run is normal; a quarter of the run soaking is not.
 */
export const TOO_WET_FRACTION = 0.25;

/**
 * Crossings of the {@link MAD_PCT} line — in either direction — that read as
 * whiplash: the zone dries past the refill trigger and is yanked back, over
 * and over, instead of being held. Eight is four full down-and-up cycles,
 * more than a fortnight of sane scheduling produces.
 */
export const WHIPLASH_CROSSINGS = 8;

/**
 * How low a `dry-down` zone must get for the dry half of a cycle to count,
 * % of PAW. Past 50% depletion is where the documented stress band ends
 * (irrigation-numbers.md § Soil buckets, "most crops stress at 30-50%
 * depletion") — these plants want to spend time below it.
 */
export const DRY_DOWN_TROUGH_PCT = 35;

/**
 * How much the bucket must refill after a trough, in percentage points of
 * PAW, for the wet half of the cycle to count as a deep soaking.
 *
 * irrigation-numbers.md § Scheduling & audit: "low-water natives/succulents
 * want deep, infrequent watering with genuine dry-down between events."
 */
export const DRY_DOWN_REWET_POINTS = 20;

/**
 * A `dry-down` zone that never drops below this, % of PAW, is being held damp
 * — the failure mode the dry-down note calls out: "steady dampness harms
 * them." Worse for these plants than a steady zone's own too-wet line.
 */
export const DRY_DOWN_DAMP_PCT = 60;

/** Parched line for a `dry-down` zone, % of PAW: past here even a native is running on empty. */
export const DRY_DOWN_PARCHED_PCT = 20;

/** Share of frames below {@link DRY_DOWN_PARCHED_PCT} that makes a `dry-down` zone `too-dry`. */
export const DRY_DOWN_PARCHED_FRACTION = 0.5;

/**
 * How long a `dry-down` zone may sit above {@link DRY_DOWN_DAMP_PCT} before
 * the whole stretch counts as stress, hours. Two days damp is the point where
 * "still wet from the last soaking" turns into "never dries out".
 */
export const DAMP_STRETCH_HOURS = 48;

/** Plot kinds that hold a bucket; everything else is hardscape (same rule as `analyze`). */
const WATERED_KINDS = new Set<PlotKind>(['lawn', 'bed', 'tree-well']);

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

/**
 * The regime a zone's plants want.
 *
 * A zone flagged `lowWater` is `dry-down` whatever it is planted with. Failing
 * that, a zone is `steady` unless every one of its plots is a tree well — deep
 * and infrequent is how tree wells are run.
 */
export function plantWaterStyle(zone: Hydrozone, yard: Yard): PlantWaterStyle {
	if (zone.lowWater) return 'dry-down';
	const kinds = yard.plots.filter((pl) => zone.plotIds.includes(pl.id)).map((pl) => pl.kind);
	if (kinds.length === 0) return 'steady';
	return kinds.every((k) => k === 'tree-well') ? 'dry-down' : 'steady';
}

// ---------------------------------------------------------------------------
// Zone-mean moisture
// ---------------------------------------------------------------------------

const clampi = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Which planted plot owns each cell of the series grid; -1 where none does.
 * First plot in yard order whose ring contains the cell center wins — exactly
 * the rule `analyze` and `simulate` use, so the three agree cell for cell.
 */
function cellOwners(series: MoistureSeries, yard: Yard): Int32Array {
	const { origin, cellM, cols, rows } = series.grid;
	const cx = (c: number): number => origin[0] + (c + 0.5) * cellM;
	const cy = (r: number): number => origin[1] + (r + 0.5) * cellM;
	const owner = new Int32Array(cols * rows).fill(-1);
	for (let pi = 0; pi < yard.plots.length; pi++) {
		const plot = yard.plots[pi];
		if (!WATERED_KINDS.has(plot.kind)) continue;
		const bb = bbox(plot.ring);
		const c0 = clampi(Math.floor((bb.min[0] - origin[0]) / cellM), 0, cols - 1);
		const c1 = clampi(Math.floor((bb.max[0] - origin[0]) / cellM), 0, cols - 1);
		const r0 = clampi(Math.floor((bb.min[1] - origin[1]) / cellM), 0, rows - 1);
		const r1 = clampi(Math.floor((bb.max[1] - origin[1]) / cellM), 0, rows - 1);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * cols + c;
				if (owner[idx] === -1 && pointInRing([cx(c), cy(r)], plot.ring)) owner[idx] = pi;
			}
		}
	}
	return owner;
}

/**
 * Zone-mean moisture per frame, % of PAW: stored / capacity x 100, averaged
 * over the zone's cells. Cells off watered ground (NaN capacity) sit out.
 * A zone that owns no cells gets an empty curve.
 */
export function zoneMoisturePct(
	series: MoistureSeries,
	yard: Yard,
	zone: Hydrozone,
	owner?: Int32Array
): number[] {
	const owners = owner ?? cellOwners(series, yard);
	const mine: number[] = [];
	for (let i = 0; i < owners.length; i++) {
		const pi = owners[i];
		if (pi < 0) continue;
		if (!zone.plotIds.includes(yard.plots[pi].id)) continue;
		const cap = series.capacityMm[i];
		if (Number.isFinite(cap) && cap > 0) mine.push(i);
	}
	if (mine.length === 0) return [];
	return series.frames.map((frame) => {
		let sum = 0;
		let n = 0;
		for (const i of mine) {
			const stored = frame[i];
			if (!Number.isFinite(stored)) continue;
			sum += (stored / series.capacityMm[i]) * 100;
			n++;
		}
		return n === 0 ? NaN : sum / n;
	});
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

/** Frames whose value satisfies `pred`. NaN frames never count. */
function countWhere(pct: number[], pred: (v: number) => boolean): number {
	let n = 0;
	for (const v of pct) if (Number.isFinite(v) && pred(v)) n++;
	return n;
}

/** Times the curve steps across the MAD line, in either direction. */
function madCrossings(pct: number[]): number {
	let crossings = 0;
	let prev: boolean | null = null;
	for (const v of pct) {
		if (!Number.isFinite(v)) continue;
		const below = v < MAD_PCT;
		if (prev !== null && below !== prev) crossings++;
		prev = below;
	}
	return crossings;
}

/** A trough at or under the dry line, later followed by a deep enough rewetting. */
function hasDryDownCycle(pct: number[]): boolean {
	let trough = Infinity;
	for (const v of pct) {
		if (!Number.isFinite(v)) continue;
		if (v <= DRY_DOWN_TROUGH_PCT) trough = Math.min(trough, v);
		if (trough < Infinity && v - trough >= DRY_DOWN_REWET_POINTS) return true;
	}
	return false;
}

/**
 * Frames belonging to a stretch that stayed above the damp line for more than
 * {@link DAMP_STRETCH_HOURS} straight. The whole stretch counts, not just its
 * overtime — the plants were damp for all of it.
 */
function dampStretchFrames(pct: number[], stepHours: number): number {
	let stressed = 0;
	let run = 0;
	const close = (): void => {
		if (run * stepHours > DAMP_STRETCH_HOURS) stressed += run;
		run = 0;
	};
	for (const v of pct) {
		if (Number.isFinite(v) && v > DRY_DOWN_DAMP_PCT) run++;
		else close();
	}
	close();
	return stressed;
}

/** Read one moisture curve against one style. Exported so tests can drive it directly. */
export function scoreCurve(
	pct: number[],
	style: PlantWaterStyle,
	stepHours: number
): { regimeFit: RegimeFit; stressFrames: number } {
	const frames = countWhere(pct, () => true);
	if (frames === 0) return { regimeFit: 'good', stressFrames: 0 };

	if (style === 'steady') {
		const stressFrames = countWhere(pct, (v) => v < MAD_PCT);
		const soaked = countWhere(pct, (v) => v > FIELD_CAPACITY_PCT);
		// Precedence: drowning beats yo-yoing beats merely running dry.
		if (soaked / frames >= TOO_WET_FRACTION) return { regimeFit: 'too-wet', stressFrames };
		if (madCrossings(pct) >= WHIPLASH_CROSSINGS) return { regimeFit: 'whiplash', stressFrames };
		const ok = frames - stressFrames;
		if (ok / frames < STEADY_OK_FRACTION) return { regimeFit: 'too-dry', stressFrames };
		return { regimeFit: 'good', stressFrames };
	}

	const stressFrames = dampStretchFrames(pct, stepHours);
	// Held damp the whole run — the failure the dry-down note names, and worse
	// for these plants than the same curve would be under a steady zone.
	const everDry = countWhere(pct, (v) => v < DRY_DOWN_DAMP_PCT) > 0;
	if (!everDry) return { regimeFit: 'too-wet', stressFrames };
	const parched = countWhere(pct, (v) => v < DRY_DOWN_PARCHED_PCT);
	if (parched / frames >= DRY_DOWN_PARCHED_FRACTION) return { regimeFit: 'too-dry', stressFrames };
	if (hasDryDownCycle(pct)) return { regimeFit: 'good', stressFrames };
	// It moves, but never completes a cycle: rewetted before the soil dries.
	return { regimeFit: 'whiplash', stressFrames };
}

/**
 * Score every zone's moisture regime against the style its plants want.
 *
 * Zones come back in the order given. A zone whose plots cover none of the
 * series' watered cells scores `good` with no stress frames — there is nothing
 * to read, and a missing curve is not evidence of harm.
 */
export function regimeVerdicts(
	series: MoistureSeries,
	yard: Yard,
	zones: Hydrozone[]
): RegimeVerdict[] {
	const owners = cellOwners(series, yard);
	return zones.map((zone) => {
		const pct = zoneMoisturePct(series, yard, zone, owners);
		const { regimeFit, stressFrames } = scoreCurve(
			pct,
			plantWaterStyle(zone, yard),
			series.stepHours
		);
		return { zoneId: zone.id, regimeFit, stressFrames };
	});
}
