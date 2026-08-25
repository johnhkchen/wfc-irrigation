/**
 * The schedule recommender: what the sliders should say.
 *
 * A zone's regimen is two numbers — how long the valve stays open, and how
 * many mornings a week it opens. There are not many sensible pairs, so rather
 * than guess we try them: for every zone, walk a small grid of candidates, run
 * each one through the soil clock for a fortnight (soilclock.ts), and keep the
 * one that leaves the ground closest to where those plants want it without
 * pouring water down the drain. Then say why, in words you could read out at
 * the kitchen table.
 *
 * The answer falls out of the soil, not out of a rule of thumb. Clay drinks
 * slowly and holds what it takes, so it comes out wanting fewer, longer
 * soakings; sand takes water fast and empties fast, so it comes out wanting
 * shorter drinks more often. Nothing here encodes that — the bucket model does.
 *
 * Every candidate also has to fit the morning: the stations take turns
 * (program.ts), and a run that cannot be packed into the watering window is
 * discarded before it is ever scored. If nothing fits, the closest candidate
 * comes back with a line saying the window is tight.
 *
 * Units follow types.ts: minutes, mm of water, meters, y down. Pure and
 * framework-free — no DOM, no `Math.random`; same inputs, same recommendations,
 * every time.
 */
import type { DripNetwork, Hydrozone, Regimen, SoilTexture, SprinklerLayout, Yard } from './types';
import type { MoistureSeries } from './soilclock';
import { simulate } from './soilclock';
import type { PlantWaterStyle } from './regime';
import { plantWaterStyle } from './regime';
import type { Program, WateringWindow } from './program';
import { DEFAULT_WINDOW, programForPlan } from './program';
import { buildStations } from './stations';
import type { Station } from './stations';
import { effectiveSupplyLpm } from './supply';
import { bbox, pointInRing } from './geometry';

// ---------------------------------------------------------------------------
// The search space and the score
// ---------------------------------------------------------------------------

/** Minutes per run we are willing to suggest: 5 to 60, in 5-minute steps. */
export const CANDIDATE_MINUTES: readonly number[] = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];

/** Mornings a week we are willing to suggest: one to every day. */
export const CANDIDATE_RUNS_PER_WEEK: readonly number[] = [1, 2, 3, 4, 5, 6, 7];

/**
 * Where in its bucket each kind of planting wants to sit, as a percentage of
 * the water the soil can hold for the plants.
 *
 * Steady plantings — lawn and mixed bed — are refilled once half that water is
 * gone (docs/knowledge/irrigation-numbers.md § Soil buckets: "50% of
 * plant-available water is the default refill trigger"), so they ride between
 * full and half full and average about three-quarters. Plants that want a real
 * dry-down between soakings sit lower, halfway down the bucket.
 */
export const TARGET_PCT: Record<PlantWaterStyle, number> = {
	steady: 75,
	'dry-down': 50
};

/**
 * What a millimeter of water off the surface costs against a percentage point
 * of moisture error. Runoff is the worse of the two wastes — it leaves the
 * property, often down the driveway — so it is weighted double.
 */
export const RUNOFF_WEIGHT = 2;

/** What a millimeter of water sunk past the roots costs. Wasted, but it stays home. */
export const DEEP_LOSS_WEIGHT = 1;

/** Days of soil clock each candidate is judged over. */
export const SEARCH_DAYS = 14;

/** Hours per soil-clock frame during the search. */
export const SEARCH_STEP_HOURS = 6;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** One zone's suggested schedule, and why. */
export interface Recommendation {
	zoneId: string;
	regimen: Regimen;
	/** Plain-voice reasons, always at least one. */
	rationale: string[];
}

/** Knobs for the search; every default reproduces the documented behavior. */
export interface RecommendOptions {
	/** The morning slice the runs must fit into. Defaults to {@link DEFAULT_WINDOW}. */
	window?: WateringWindow;
	/** Flow the system may draw, Lpm. Defaults to the yard's measured/stated supply. */
	capacityLpm?: number;
	/** How many stations may run at once. Defaults to 1 — sequential, the norm. */
	concurrency?: number;
	/** Seed for the station clustering, so the same plan gives the same stations. */
	seed?: number;
	/** Days of soil clock per candidate. Defaults to {@link SEARCH_DAYS}. */
	days?: number;
	/** Hours per frame. Defaults to {@link SEARCH_STEP_HOURS}. */
	stepHours?: number;
}

// ---------------------------------------------------------------------------
// Which cells belong to a zone
// ---------------------------------------------------------------------------

/** Plot kinds that hold water for plants; everything else is hardscape. */
const WATERED_KINDS = new Set(['lawn', 'bed', 'tree-well']);

const clampi = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Indices into the series rasters of the cells a zone owns.
 *
 * The ownership rule is the one `analyze`, `simulate` and `regime` all use —
 * the first planted plot in yard order whose ring contains the cell center —
 * so the three agree cell for cell.
 */
function zoneCellIndices(series: MoistureSeries, yard: Yard, zone: Hydrozone): number[] {
	const { origin, cellM, cols, rows } = series.grid;
	const taken = new Uint8Array(cols * rows);
	const mine: number[] = [];
	const wanted = new Set(zone.plotIds);
	for (const plot of yard.plots) {
		if (!WATERED_KINDS.has(plot.kind)) continue;
		const bb = bbox(plot.ring);
		const c0 = clampi(Math.floor((bb.min[0] - origin[0]) / cellM), 0, cols - 1);
		const c1 = clampi(Math.floor((bb.max[0] - origin[0]) / cellM), 0, cols - 1);
		const r0 = clampi(Math.floor((bb.min[1] - origin[1]) / cellM), 0, rows - 1);
		const r1 = clampi(Math.floor((bb.max[1] - origin[1]) / cellM), 0, rows - 1);
		const ours = wanted.has(plot.id);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * cols + c;
				if (taken[idx]) continue;
				const at: [number, number] = [origin[0] + (c + 0.5) * cellM, origin[1] + (r + 0.5) * cellM];
				if (!pointInRing(at, plot.ring)) continue;
				taken[idx] = 1;
				if (ours && Number.isFinite(series.capacityMm[idx]) && series.capacityMm[idx] > 0) {
					mine.push(idx);
				}
			}
		}
	}
	return mine;
}

/** Does this zone actually put water on the ground? */
function watersAnything(
	zone: Hydrozone,
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[]
): boolean {
	const heads = sprinklers.some((l) => l.zoneId === zone.id && l.heads.length > 0);
	const emitters = dripNets.some((n) => n.zoneId === zone.id && n.cells.some((c) => c.emitter));
	return heads || emitters;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** What one candidate cost, broken out so the rationale can talk about it. */
interface Scored {
	regimen: Regimen;
	/** Mean moisture over the fortnight, % of what the soil holds for plants. */
	meanPct: number;
	/** Zone-mean water that ran off over the fortnight, mm. */
	runoffMm: number;
	/** Zone-mean water that sank past the roots over the fortnight, mm. */
	deepMm: number;
	score: number;
}

/** Mean of a raster over a set of cells, ignoring anything that is not a number. */
function meanOver(raster: Float32Array, cells: number[]): number {
	let sum = 0;
	let n = 0;
	for (const i of cells) {
		const v = raster[i];
		if (Number.isFinite(v)) {
			sum += v;
			n++;
		}
	}
	return n === 0 ? 0 : sum / n;
}

/**
 * Score one candidate: how far the ground sat from where those plants want it,
 * plus what it wasted getting there.
 *
 * `|mean %PAW − target|` in percentage points, plus {@link RUNOFF_WEIGHT} per
 * mm of runoff and {@link DEEP_LOSS_WEIGHT} per mm sunk past the roots, both
 * averaged over the zone's cells across the whole fortnight. Lower is better.
 */
function scoreSeries(
	series: MoistureSeries,
	cells: number[],
	target: number
): Omit<Scored, 'regimen'> {
	let sum = 0;
	let frames = 0;
	for (const frame of series.frames) {
		let cellSum = 0;
		let n = 0;
		for (const i of cells) {
			const stored = frame[i];
			const cap = series.capacityMm[i];
			if (!Number.isFinite(stored) || !Number.isFinite(cap) || cap <= 0) continue;
			cellSum += (stored / cap) * 100;
			n++;
		}
		if (n === 0) continue;
		sum += cellSum / n;
		frames++;
	}
	const meanPct = frames === 0 ? 0 : sum / frames;
	const runoffMm = meanOver(series.runoffMm, cells);
	const deepMm = meanOver(series.deepPercMm, cells);
	const score = Math.abs(meanPct - target) + RUNOFF_WEIGHT * runoffMm + DEEP_LOSS_WEIGHT * deepMm;
	return { meanPct, runoffMm, deepMm, score };
}

/**
 * Deterministic ordering: lowest score wins; ties go to the candidate that
 * uses less water (`minutes × runsPerWeek`), then to the one that runs fewer
 * mornings.
 */
function better(a: Scored, b: Scored | null): boolean {
	if (b === null) return true;
	const EPS = 1e-9;
	if (a.score < b.score - EPS) return true;
	if (a.score > b.score + EPS) return false;
	const aWater = a.regimen.minutes * a.regimen.runsPerWeek;
	const bWater = b.regimen.minutes * b.regimen.runsPerWeek;
	if (aWater !== bWater) return aWater < bWater;
	return a.regimen.runsPerWeek < b.regimen.runsPerWeek;
}

// ---------------------------------------------------------------------------
// Rationale
// ---------------------------------------------------------------------------

/** How each soil behaves, said the way a neighbor would say it. */
function soilLine(soil: SoilTexture, regimen: Regimen): string {
	const runs = regimen.runsPerWeek;
	const times = runs === 1 ? 'one soaking' : `${runs} soakings`;
	if (soil === 'clay') {
		return `clay drinks slowly and holds on for days — ${times} a week, taken slow, beats a sprinkle every morning`;
	}
	if (soil === 'sand') {
		return `sand takes water straight in and lets it go just as fast — short drinks, more often, is the only thing that stays put`;
	}
	return `loam sits between sand and clay — it takes a decent soaking and holds it a few days`;
}

/** What the plants in this zone are after. */
function styleLine(style: PlantWaterStyle): string {
	return style === 'dry-down'
		? 'these plants would rather dry out between drinks, so we let the ground get about half empty before the next one'
		: 'grass and mixed beds like the ground staying damp, so we top it up before it drops past half full';
}

/** The pick itself, in numbers anyone can read off a controller. */
function pickLine(regimen: Regimen): string {
	const runs = regimen.runsPerWeek === 1 ? '1 morning' : `${regimen.runsPerWeek} mornings`;
	return `so: ${runs} a week, ${regimen.minutes} minutes each time`;
}

/** Water this schedule still cannot get into the ground, when there is enough to mention. */
const WASTE_MENTION_MM = 1;

// ---------------------------------------------------------------------------
// recommendSchedules
// ---------------------------------------------------------------------------

/**
 * Suggest a schedule for every zone that waters something.
 *
 * Per zone: 84 candidates (`minutes` 5…60 by 5, `runsPerWeek` 1…7). Anything
 * the packer cannot fit into the watering window is dropped before scoring —
 * feasibility depends on the minutes alone, since packing one morning never
 * looks at how many mornings there are. Whatever survives is simulated for a
 * fortnight with that candidate standing in for the zone's own regimen, and
 * scored by {@link scoreSeries}. Zones are decided in order, each one packed
 * against the choices already made, so the whole recommended set fits together.
 *
 * When no candidate fits at all, the one that overruns the window least comes
 * back instead, with a line saying so.
 */
export function recommendSchedules(
	yard: Yard,
	zones: Hydrozone[],
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	opts: RecommendOptions = {}
): Recommendation[] {
	const window = opts.window ?? DEFAULT_WINDOW;
	const capacityLpm = opts.capacityLpm ?? effectiveSupplyLpm(yard);
	const concurrency = opts.concurrency ?? 1;
	const days = opts.days ?? SEARCH_DAYS;
	const stepHours = opts.stepHours ?? SEARCH_STEP_HOURS;
	const stations = buildStations(sprinklers, dripNets, capacityLpm, opts.seed ?? 1);

	/** Regimens as they stand right now: decided where we have decided, original elsewhere. */
	const settled = new Map<string, Regimen>(zones.map((z) => [z.id, z.regimen]));
	const withRegimen = (id: string, regimen: Regimen): Hydrozone[] =>
		zones.map((z) => ({ ...z, regimen: z.id === id ? regimen : (settled.get(z.id) ?? z.regimen) }));

	const out: Recommendation[] = [];
	for (const zone of zones) {
		if (!watersAnything(zone, sprinklers, dripNets)) continue;
		const rec = recommendZone(yard, zone, sprinklers, dripNets, stations, withRegimen, {
			window,
			concurrency,
			days,
			stepHours
		});
		if (!rec) continue;
		settled.set(zone.id, rec.regimen);
		out.push(rec);
	}
	return out;
}

/** One zone's search. Returns null when the zone owns no ground we can score. */
function recommendZone(
	yard: Yard,
	zone: Hydrozone,
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	stations: Station[],
	withRegimen: (id: string, regimen: Regimen) => Hydrozone[],
	cfg: { window: WateringWindow; concurrency: number; days: number; stepHours: number }
): Recommendation | null {
	const style = plantWaterStyle(zone, yard);
	const target = TARGET_PCT[style];

	// How far past the window each run length pushes the morning. Packing never
	// reads runsPerWeek, so this is keyed on minutes alone.
	const overrunByMinutes = new Map<number, number>();
	for (const minutes of CANDIDATE_MINUTES) {
		const program: Program = programForPlan(
			stations,
			withRegimen(zone.id, { minutes, runsPerWeek: 1 }),
			sprinklers,
			dripNets,
			yard.soil,
			cfg.window,
			cfg.concurrency
		);
		const lastEnd = program.entries.reduce(
			(end, e) => Math.max(end, e.startMin + e.minutes),
			cfg.window.startMin
		);
		overrunByMinutes.set(minutes, program.fits ? 0 : lastEnd - cfg.window.endMin);
	}

	const leastOverrun = Math.min(...overrunByMinutes.values());
	const windowTight = leastOverrun > 0;
	/** The run lengths we are allowed to consider: those that fit, or the closest. */
	const allowed = CANDIDATE_MINUTES.filter((m) => overrunByMinutes.get(m) === leastOverrun);

	let cells: number[] | null = null;
	let best: Scored | null = null;
	for (const minutes of allowed) {
		for (const runsPerWeek of CANDIDATE_RUNS_PER_WEEK) {
			const regimen: Regimen = { minutes, runsPerWeek };
			const series = simulate(
				yard,
				withRegimen(zone.id, regimen),
				sprinklers,
				dripNets,
				undefined,
				cfg.days,
				cfg.stepHours
			);
			cells ??= zoneCellIndices(series, yard, zone);
			if (cells.length === 0) return null;
			const scored: Scored = { regimen, ...scoreSeries(series, cells, target) };
			if (better(scored, best)) best = scored;
		}
	}
	if (!best) return null;

	const rationale = [soilLine(yard.soil, best.regimen), styleLine(style), pickLine(best.regimen)];
	const wasted = best.runoffMm + best.deepMm;
	if (wasted >= WASTE_MENTION_MM) {
		rationale.push(
			'longer than that in one go and the extra runs off or sinks past the roots — water the ground cannot hold'
		);
	}
	if (windowTight) {
		rationale.push(
			`the morning is tight — every zone has to take its turn before ${clockTime(cfg.window.endMin)}, so this is as close as the schedule gets`
		);
	}
	return { zoneId: zone.id, regimen: best.regimen, rationale };
}

/** Minutes from midnight as a clock time, e.g. 540 -> "9:00". */
function clockTime(minutes: number): string {
	const h = Math.floor(minutes / 60) % 24;
	const m = minutes % 60;
	return `${h}:${String(m).padStart(2, '0')}`;
}
