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
 * fills with the zone's OTHER stations' cycles (§"Scheduling & audit").
 *
 * A zone is watered as one event. A lawn split across three valves should look
 * like one lawn being watered for twenty minutes, not like three patches
 * flickering on and off all morning, so a zone's stations are scheduled
 * back-to-back and only a zone that has run out of its own stations to cycle
 * lends its soak to somebody else.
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
import type { DripNetwork, Hydrozone, IrrigationPlan, SoilTexture, SprinklerLayout } from './types';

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
	/**
	 * The zone this station belongs to. A zone's stations are scheduled as one
	 * event — see {@link packWindow}. Left off, every run is treated as being on
	 * the same zone, which is the old zone-blind round robin.
	 */
	zoneId?: string;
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
	/** Which zone's event this station belongs to. */
	zoneId: string;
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
	const base = { stationId: run.stationId, zoneId: run.zoneId ?? '', index };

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
 * and a station never overlaps itself.
 *
 * A ZONE RUNS AS ONE EVENT. Zones are taken in the order they first appear in
 * `runs`, and only the zone in hand may start a cycle, so the lawn finishes
 * before the beds begin instead of the yard flickering on and off zone by zone
 * all morning. Within that zone the old rule stands: whenever a slot frees, the
 * ready station with the fewest completed cycles takes it, ties going to
 * whichever came first in `runs` — which is how one station's soak gets filled
 * by its own zone's other stations.
 *
 * The one way another zone gets in early: when the zone in hand is down to a
 * single station still owing cycles, that station's soak is time it cannot fill
 * itself, so any other zone's ready station may take the slot rather than let
 * the morning idle. That is exactly the shape of a yard of one-station zones,
 * where the packing is the plain round robin it always was.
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

	const owes = (i: number) => done[i] < plans[i].cycleMinutes.length;
	const pending = (i: number) => owes(i) && !busy.has(i);
	const anyLeft = () => plans.some((_, i) => owes(i));

	// Zones in the order they first appear in `runs`; unlabelled runs share one.
	const zoneOrder: string[] = [];
	for (const p of plans) if (!zoneOrder.includes(p.zoneId)) zoneOrder.push(p.zoneId);
	/** The zone being watered right now: the first one that still owes cycles. */
	const zoneInHand = () =>
		zoneOrder.find((z) => plans.some((p, i) => p.zoneId === z && owes(i))) ?? '';

	let now = window.startMin;
	while (anyLeft()) {
		for (const [i, endsAt] of [...busy]) if (endsAt <= now) busy.delete(i);

		while (busy.size < slots) {
			const zone = zoneInHand();
			const stillOwed = plans.filter((p, i) => p.zoneId === zone && owes(i)).length;
			const ready = (i: number) => pending(i) && readyAt[i] <= now;
			// Fewest completed cycles first, ties to the earlier run.
			const bestOf = (allow: (i: number) => boolean): number => {
				let best = -1;
				for (let i = 0; i < plans.length; i++) {
					if (!ready(i) || !allow(i)) continue;
					if (best < 0 || done[i] < done[best]) best = i;
				}
				return best;
			};
			let pick = bestOf((i) => plans[i].zoneId === zone);
			// A lone station cannot fill its own soak — let another zone borrow it,
			// but only for a cycle that is back off the clock before the zone in
			// hand wants its slot again. A borrowed cycle that outlasts the soak
			// would push the zone's own tail out of its event.
			if (pick < 0 && stillOwed <= 1) {
				let gapEnd = Infinity;
				for (let i = 0; i < plans.length; i++) {
					if (plans[i].zoneId === zone && owes(i)) gapEnd = Math.min(gapEnd, readyAt[i]);
				}
				pick = bestOf((i) => now + plans[i].cycleMinutes[done[i]] <= gapEnd);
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
 *
 * Each run carries its zone, so the packer keeps a zone's stations together —
 * zones are watered in the order `stations` lists them.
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
		return {
			stationId: station.id,
			zoneId: station.zoneId,
			minutes,
			precipMmPerHr: precip,
			intakeMmPerHr: intake
		};
	});

	return packWindow(runs, window, concurrency);
}

/** One controller's schedule, and which patch of ground it stands on. */
export interface IslandProgram {
	/** `island-1`, `island-2` (islands.ts). */
	islandId: string;
	/**
	 * False where this patch runs on battery hose-end timers at the bib rather
	 * than off the timer on the wall — see `ElectricalPlan.hoseEndTimers`. The
	 * schedule is the same shape either way; what differs is which box you walk
	 * to to set it.
	 */
	wired: boolean;
	/** Null on a patch with planting and no tap: there is nothing to schedule. */
	program: Program | null;
}

/**
 * A watering schedule PER CONTROLLER, which on a partitioned lot is the only
 * schedule that means anything.
 *
 * The window is a constraint on one timer, not on a property: two patches on
 * two timers both water from four to nine, and packing them into one window
 * together would invent a conflict that does not exist and refuse a plan that
 * is perfectly buildable. So each island packs its own stations into the whole
 * window.
 *
 * A yard with one system comes back as one entry — the same {@link Program}
 * {@link programForPlan} has always given it — so a caller need not know which
 * kind of yard it is holding.
 */
export function programsByIsland(
	plan: IrrigationPlan,
	window: WateringWindow = DEFAULT_WINDOW,
	concurrency = 1
): IslandProgram[] {
	const pack = (
		stations: Station[],
		zones: Hydrozone[],
		sprinklers: SprinklerLayout[],
		dripNets: DripNetwork[]
	): Program =>
		programForPlan(stations, zones, sprinklers, dripNets, plan.yard.soil, window, concurrency);

	if (!plan.systems) {
		return [
			{
				islandId: 'island-1',
				wired: true,
				program: pack(plan.stations ?? [], plan.zones, plan.sprinklers, plan.dripNets)
			}
		];
	}

	return plan.systems.map((system) => ({
		islandId: system.islandId,
		wired: system.wired,
		program: system.plan
			? pack(system.plan.stations ?? [], system.zones, system.plan.sprinklers, system.plan.dripNets)
			: null
	}));
}
