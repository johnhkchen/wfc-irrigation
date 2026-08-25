/**
 * The morning program: what turns on, when, in one watering window.
 *
 * Stations take turns — one valve at a time is the norm, because the tap can
 * only feed one (docs/knowledge/irrigation-numbers.md §"Stations & electrical").
 * So a yard's stations have to queue up inside a single pre-dawn window, and a
 * station whose heads rain faster than the soil drinks cannot simply run its
 * minutes straight through: past the soil's basic intake rate the extra water
 * runs off down the driveway. The fix the trade uses is cycle-and-soak — water
 * a while, wait a while, repeat — and the waiting is free time a controller
 * fills with OTHER stations' cycles (§"Scheduling & audit").
 *
 * This module packs one morning. Spreading a zone's runs across the weekdays is
 * somebody else's job: `WateringWindow.days` is carried through as display
 * metadata and never scheduled against.
 *
 * Units follow types.ts: clock times and durations in MINUTES from midnight,
 * precipitation and soil intake in mm/hr, flow in liters/minute. Pure and
 * framework-free — no DOM, no `Math.random`; the packer is deterministic, so
 * the same runs always give the same timeline.
 */
import type { Station } from './stations';
import { headModel } from './catalog';
import type { DripNetwork, Hydrozone, SoilTexture, SprinklerLayout } from './types';

/**
 * The slice of the morning watering is allowed to use.
 *
 * Extension guidance is pre-dawn to mid-morning — Iowa State says 5–9 am, the
 * University of Maryland 4–10 am — for low wind, low evaporation, and foliage
 * that dries once the sun is up (irrigation-numbers.md §"Stations & electrical").
 */
export interface WateringWindow {
	/** Window opens, minutes from midnight. */
	startMin: number;
	/** Window closes, minutes from midnight. */
	endMin: number;
	/**
	 * Which days this program runs, 0–6 with 0 = Sunday. Display metadata only:
	 * nothing here schedules across days, it packs one morning.
	 */
	days?: number[];
}

/** 4:00–9:00, Monday/Wednesday/Friday — inside the extension's pre-dawn-to-mid-morning band. */
export const DEFAULT_WINDOW: WateringWindow = { startMin: 240, endMin: 540, days: [1, 3, 5] };

/**
 * How fast each soil drinks, mm/hr — the basic intake rate. Water applied
 * faster than this puddles and runs off.
 *
 * Midpoints of irrigation-numbers.md §"Soil buckets": loam (silt loam)
 * 0.25–0.40 in/hr ≈ 6–10 mm/hr, sand (fine sand) 0.50–0.75 ≈ 12.7–19.1,
 * clay 0.10–0.20 ≈ 2.5–5.1.
 */
export const SOIL_INTAKE_MM_PER_HR: Record<SoilTexture, number> = {
	sand: 16,
	loam: 8,
	clay: 4
};

/** One station's ask: how long it wants to run, how hard it rains, what the ground can take. */
export interface StationRun {
	stationId: string;
	/** Total valve-open minutes this station wants, before any cycling. */
	minutes: number;
	/** What its heads put down while running, mm/hr. Drip is 0 — nothing to run off. */
	precipMmPerHr: number;
	/** What the soil under it can drink, mm/hr. */
	intakeMmPerHr: number;
}

/** One packed morning: who runs when, and whether it all fit. */
export interface Program {
	entries: { stationId: string; startMin: number; minutes: number; cycle: number }[];
	/** True when every entry ends by `window.endMin`. */
	fits: boolean;
	/** Plain-voice things to do about it when it does not fit. */
	remedies: string[];
}

/** A station's cycles, worked out but not yet placed on the clock. */
interface Plan {
	stationId: string;
	/** Position in the caller's `runs`, which is how every tie is broken. */
	index: number;
	/** Minutes of each cycle, in order. */
	cycleMinutes: number[];
	/** Minutes of rest owed after each cycle before the next may start. */
	soakMinutes: number[];
}

/**
 * Split one station's run into cycles and soaks.
 *
 * The rule: if the heads rain no faster than the soil drinks (or put down
 * nothing at all, as drip does), it is one straight cycle and no soak. Above
 * that, the station runs `n = ceil(precip / intake)` cycles, its minutes split
 * as evenly as whole minutes allow with the earlier cycles taking the extra
 * minute, and the next cycle may not begin sooner than
 * `ceil(cycleMinutes × (precip − intake) / intake)` minutes after the last one
 * ended. That wait is exactly what it takes for the soil to swallow the surplus
 * of the cycle just run, so the station's average rate over water-plus-wait
 * never beats the ground.
 */
function planCycles(run: StationRun, index: number): Plan {
	const minutes = Math.max(0, Math.round(run.minutes));
	const { precipMmPerHr: precip, intakeMmPerHr: intake } = run;
	const base = { stationId: run.stationId, index };

	if (minutes === 0) return { ...base, cycleMinutes: [], soakMinutes: [] };
	if (!(precip > 0) || !(intake > 0) || precip <= intake) {
		return { ...base, cycleMinutes: [minutes], soakMinutes: [0] };
	}

	// Never more cycles than there are whole minutes to hand out.
	const count = Math.max(1, Math.min(Math.ceil(precip / intake), minutes));
	const even = Math.floor(minutes / count);
	const extra = minutes % count;
	const cycleMinutes = Array.from({ length: count }, (_, i) => even + (i < extra ? 1 : 0));
	const soakMinutes = cycleMinutes.map((m) => Math.ceil((m * (precip - intake)) / intake));
	return { ...base, cycleMinutes, soakMinutes };
}

/**
 * Lay the cycles out on the clock, deterministically — no rng anywhere.
 *
 * Time starts at `window.startMin`. At most `concurrency` stations run at once
 * and a station never overlaps itself. Whenever a slot frees, the ready station
 * with the fewest completed cycles takes it, ties going to whichever came first
 * in `runs`. When cycles are still owed but nobody is ready, the clock jumps to
 * the earliest station that will be — idle soak, and the only way soaking ever
 * costs the window anything.
 *
 * `entries` come back sorted by start time, ties by input order. `fits` is true
 * when the last entry ends by `window.endMin`; when it does not, the whole
 * overflowing timeline is still returned, along with a remedy that names the
 * shortfall in minutes.
 */
export function packWindow(runs: StationRun[], window: WateringWindow, concurrency = 1): Program {
	const slots = Math.max(1, Math.floor(concurrency));
	const plans = runs.map(planCycles);

	/** Per-station bookkeeping: cycles done, and the earliest minute it may start again. */
	const done = plans.map(() => 0);
	const readyAt = plans.map(() => window.startMin);
	const busy = new Map<number, number>(); // plan index -> minute it frees up

	const placed: Array<{
		stationId: string;
		startMin: number;
		minutes: number;
		cycle: number;
		index: number;
	}> = [];

	const pending = (i: number) => done[i] < plans[i].cycleMinutes.length && !busy.has(i);
	const anyLeft = () => plans.some((p, i) => done[i] < p.cycleMinutes.length);

	let now = window.startMin;
	while (anyLeft()) {
		for (const [i, endsAt] of [...busy]) if (endsAt <= now) busy.delete(i);

		while (busy.size < slots) {
			let pick = -1;
			for (let i = 0; i < plans.length; i++) {
				if (!pending(i) || readyAt[i] > now) continue;
				if (pick < 0 || done[i] < done[pick]) pick = i;
			}
			if (pick < 0) break;

			const cycle = done[pick];
			const minutes = plans[pick].cycleMinutes[cycle];
			placed.push({
				stationId: plans[pick].stationId,
				startMin: now,
				minutes,
				cycle,
				index: plans[pick].index
			});
			done[pick] = cycle + 1;
			busy.set(pick, now + minutes);
			readyAt[pick] = now + minutes + plans[pick].soakMinutes[cycle];
		}

		// Next moment anything can change: a valve closing, or a soak ending.
		let next = Infinity;
		for (const endsAt of busy.values()) if (endsAt > now) next = Math.min(next, endsAt);
		for (let i = 0; i < plans.length; i++) {
			if (pending(i) && readyAt[i] > now) next = Math.min(next, readyAt[i]);
		}
		if (!Number.isFinite(next)) break; // Nothing left that can ever start.
		now = next;
	}

	placed.sort((a, b) => a.startMin - b.startMin || a.index - b.index || a.cycle - b.cycle);
	const entries = placed.map(({ stationId, startMin, minutes, cycle }) => ({
		stationId,
		startMin,
		minutes,
		cycle
	}));

	const lastEnd = entries.reduce(
		(end, e) => Math.max(end, e.startMin + e.minutes),
		window.startMin
	);
	const fits = entries.every((e) => e.startMin + e.minutes <= window.endMin);
	const remedies: string[] = [];
	if (!fits) {
		const over = lastEnd - window.endMin;
		remedies.push(`needs ${over} more minutes: add a second morning, or split across two days`);
	}
	return { entries, fits, remedies };
}

/**
 * Turn a solved plan into a morning program.
 *
 * A zone's regimen minutes are its whole valve-open budget for one run. When a
 * zone sits on several stations they share that budget by flow: matched
 * precipitation means every head puts down the same depth per minute, so a
 * station's share of the zone's flow is its share of the zone's ground, and
 * `round(zone minutes × station flow / zone flow)` (never less than 1) leaves
 * every part of the zone equally watered.
 *
 * Precipitation comes from the head model the layout actually used; drip
 * stations report 0, because a dripline meters water into the soil rather than
 * raining it onto the surface and has nothing to run off.
 */
export function programForPlan(
	stations: Station[],
	zones: Hydrozone[],
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	soil: SoilTexture,
	window: WateringWindow,
	concurrency = 1
): Program {
	const intake = SOIL_INTAKE_MM_PER_HR[soil];
	const zoneById = new Map(zones.map((z) => [z.id, z]));
	const layoutByZone = new Map(sprinklers.map((l) => [l.zoneId, l]));
	const dripZones = new Set(dripNets.map((n) => n.zoneId));

	const zoneFlow = new Map<string, number>();
	const zoneStations = new Map<string, number>();
	for (const s of stations) {
		zoneFlow.set(s.zoneId, (zoneFlow.get(s.zoneId) ?? 0) + s.flowLpm);
		zoneStations.set(s.zoneId, (zoneStations.get(s.zoneId) ?? 0) + 1);
	}

	const runs: StationRun[] = stations.map((station) => {
		const zone = zoneById.get(station.zoneId);
		const total = zoneFlow.get(station.zoneId) ?? 0;
		// A zone that draws nothing measurable (drip pipe with no emitters on it)
		// still has to run: share its minutes evenly instead of by flow.
		const share = total > 0 ? station.flowLpm / total : 1 / (zoneStations.get(station.zoneId) ?? 1);
		const minutes = Math.max(1, Math.round((zone?.regimen.minutes ?? 0) * share));
		const layout = layoutByZone.get(station.zoneId);
		const precip =
			layout && !dripZones.has(station.zoneId) ? headModel(layout.modelId).precipMmPerHr : 0;
		return { stationId: station.id, minutes, precipMmPerHr: precip, intakeMmPerHr: intake };
	});

	return packWindow(runs, window, concurrency);
}
