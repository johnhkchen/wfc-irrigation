/**
 * The electrical half of the plan: the timer, the valves, and the wire.
 *
 * Once a yard is split into stations (stations.ts) the electricals stop being
 * a guess and become a count. Every station is one valve, every valve is one
 * wire back to the timer, and the timer has to have a slot for every station.
 * The sizes are not arbitrary: controllers are sold as a 4-station base that
 * grows in 3-station modules, so a 5-station yard buys a 7 and a 14-station
 * yard buys a 16 (Hunter Pro-C pattern, docs/knowledge/irrigation-numbers.md
 * §"Stations & electrical").
 *
 * Wire is laid in the same trench as the pipe — beside it or a few inches
 * under, never above — so this module measures wire the way the trench
 * measures: along the routed mainline from the tap out to the valve box the
 * solenoid sits in (manifold.ts), plus a couple of meters of slack for the
 * splice. Crow-flies was the old answer and it was always short; T-009-02
 * replaced it with the ground the trencher actually opens.
 *
 * Units follow types.ts: meters, liters/minute. Current is amps, voltage VAC.
 * Pure and framework-free — no DOM, no `Math.random`; the same stations always
 * give the same plan.
 */
import type { Station } from './stations';
import type { BomLine } from './bom';
import type { Manifold } from './manifold';
import { planManifold, trenchPathM, valveBoxOf } from './manifold';
import { yardAtTap } from './supply';
import type { DripNetwork, IrrigationPlan, SprinklerLayout, Vec2, Yard } from './types';
import { HOSE_END_TIMER, HOSE_END_TIMER_ITEM, hoseEndTimerSpecLine } from './components';

/**
 * Controller sizes you can actually buy: a 4-station base plus 3-station
 * expansion modules (Hunter Pro-C 4→16, irrigation-numbers.md §"Stations &
 * electrical"). Past 16 the Pro-C keeps going to 23 with an outdoor cabinet,
 * which is a different box than the one this planner recommends.
 */
export const CONTROLLER_SIZES: readonly number[] = [4, 7, 10, 13, 16] as const;

/**
 * Solenoid draw, amps (Hunter 606800 class): it pulls hard for the instant it
 * opens, then settles down to hold (370 mA inrush / 210 mA holding).
 */
export const SOLENOID_INRUSH_A = 0.37;
export const SOLENOID_HOLDING_A = 0.21;

/** What the 24 VAC transformer in an X-Core/Pro-C can supply, amps. */
export const TRANSFORMER_AMPS = 1.0;

/**
 * The controller's own hard limit: a master valve plus two station solenoids
 * energized at once, and no more — so nothing above two stations at a time is
 * wired-able regardless of what the amps say.
 */
export const MAX_CONCURRENT_STATIONS = 2;

/**
 * How far 18 AWG direct-burial wire carries a valve signal, meters, one way —
 * ~800 ft before voltage drop starts dropping valves. Past it, thicker wire.
 */
export const MAX_18_AWG_M = 240;

/** Slack at each end of a run, meters: splices, the sweep into the box, mistakes. */
export const WIRE_SLACK_M = 2;

export type WireGauge = '18 AWG' | '16 AWG';

/** One valve's wire: where the valve sits and how much wire reaches it. */
export interface WireRun {
	stationId: string;
	/** The valve box this solenoid sits in, plan meters. */
	valveAt: Vec2;
	/** Ground between the tap and that box, meters — the trench, not the crow. */
	trenchM: number;
	/** What to buy: the trench plus {@link WIRE_SLACK_M} of slack. */
	lengthM: number;
	gauge: WireGauge;
}

/** Everything electric the yard needs. */
export interface ElectricalPlan {
	/**
	 * The controller size to buy — a member of `CONTROLLER_SIZES`, or `0` on a
	 * patch running on battery timers, where there is no wall controller at all.
	 */
	controllerStations: number;
	/** One solenoid valve per station. Zero on battery timers: the timer IS the valve. */
	solenoids: number;
	wireRuns: WireRun[];
	/** Whether the 24 VAC transformer can carry the stations you want at once. */
	transformerOk: boolean;
	/**
	 * Battery hose-end timers at the bib, one per station — set where wire
	 * cannot reach this ground from the main controller (components.ts
	 * `HOSE_END_TIMER`). Absent on every wired plan, which is the ordinary one.
	 */
	hoseEndTimers?: number;
	notes: string[];
}

/**
 * The wire to run for a given length: 18 AWG is the default and reaches 240 m
 * (800 ft) one way; past that the voltage drop needs thicker wire.
 */
export function wireGauge(lengthM: number): WireGauge {
	return lengthM <= MAX_18_AWG_M ? '18 AWG' : '16 AWG';
}

/** Smallest buyable controller that has a slot for every station. */
function controllerFor(stationCount: number): number {
	for (const size of CONTROLLER_SIZES) if (size >= stationCount) return size;
	return CONTROLLER_SIZES[CONTROLLER_SIZES.length - 1];
}

/**
 * Size the controller, place one valve per station, and measure the wire.
 *
 * `opts.concurrency` is how many stations you intend to have open at once.
 * The norm is one — the supply cannot feed two zones anyway — and the answer
 * only gets interesting above that, where both the controller's master-valve
 * -plus-two rule and the transformer's 1.0 A budget start to bite.
 */
export function planElectrical(
	stations: Station[],
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	yard: Yard,
	opts: { concurrency?: number; manifold?: Manifold; wired?: boolean } = {}
): ElectricalPlan {
	const concurrency = opts.concurrency ?? 1;
	const notes: string[] = [];

	// A patch the wire cannot reach is not a wiring problem to be solved with
	// thicker wire; it is a patch with no wire. Say so and buy the timer that
	// needs none. Nothing else about the station changes — same valve count,
	// same program — so this is a substitution, not a different plan.
	if (opts.wired === false) return batteryTimers(stations, notes);

	// A caller holding a plan already has the manifold and should pass it; one
	// that does not gets it placed here rather than being quietly handed
	// straight-line wire lengths that no trench would ever measure.
	const manifold = opts.manifold ?? planManifold(stations, sprinklers, dripNets, yard);

	const controllerStations = controllerFor(stations.length);
	if (stations.length > controllerStations) {
		notes.push(
			`${stations.length} valves is more than one timer this size holds — plan on a second timer alongside it.`
		);
	}

	const wireRuns: WireRun[] = [];
	for (const station of stations) {
		const box = valveBoxOf(manifold, station.id);
		const valveAt: Vec2 = box ? box.at : manifold.tapAt;
		// Wire follows the pipe: the routed mainline trench from the tap to the
		// box, and two meters of slack for the splice inside it.
		const trenchM = trenchPathM(manifold, station.id);
		const lengthM = trenchM + WIRE_SLACK_M;
		const gauge = wireGauge(lengthM);
		if (gauge === '16 AWG') {
			notes.push(
				`${station.id}: that run is past ${MAX_18_AWG_M} m — use thicker wire (16 AWG) so the valve still gets enough power.`
			);
		}
		wireRuns.push({ stationId: station.id, valveAt, trenchM, lengthM, gauge });
	}

	// One solenoid holds at 0.21 A; the one that is just opening pulls 0.37 A.
	const drawA = SOLENOID_INRUSH_A + SOLENOID_HOLDING_A * (concurrency - 1);
	const transformerOk = concurrency <= MAX_CONCURRENT_STATIONS && drawA <= TRANSFORMER_AMPS;
	if (!transformerOk) {
		notes.push(
			`Running ${concurrency} valves at once is more than this timer can power — water them one after another.`
		);
	}

	return {
		controllerStations,
		solenoids: stations.length,
		wireRuns,
		transformerOk,
		notes
	};
}

/**
 * The electricals of a patch wire cannot get to: one battery timer per station,
 * screwed to the bib, and no wire, no transformer and no wall controller at all.
 *
 * A hose-end timer holds {@link HOSE_END_TIMER}`.outlets` stations. Past that
 * it is more timers, not a bigger one — which is a genuine cost of the slab
 * and belongs in the notes rather than being quietly rounded away.
 */
function batteryTimers(stations: Station[], notes: string[]): ElectricalPlan {
	const timers = Math.ceil(stations.length / HOSE_END_TIMER.outlets);
	notes.push(
		"Wire can't cross the slab — this patch runs on battery timers at the bib, not off the timer on the wall."
	);
	if (stations.length > 0) {
		notes.push(
			`${timers} ${HOSE_END_TIMER_ITEM}${timers === 1 ? '' : 's'} (${hoseEndTimerSpecLine()}), ` +
				`one per valve. Change the cells about once a year.`
		);
	}
	return {
		controllerStations: 0,
		solenoids: 0,
		wireRuns: [],
		transformerOk: true,
		hoseEndTimers: timers,
		notes
	};
}

/** Ascending by code unit — locale-independent, so the order is the same everywhere. */
const byItem = (a: BomLine, b: BomLine): number => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0);

/**
 * The electrical shopping list: the timer, the valves, and the wire by gauge.
 *
 * Wire is bought by the meter like pipe, so the runs are summed per gauge and
 * rounded up to a whole meter. All three land in the `device` category — the
 * parts list has no electrical bucket, and these are devices you buy each
 * (except the wire, which carries `unit: 'm'`).
 */
export function electricalBom(plan: ElectricalPlan): BomLine[] {
	const lines: BomLine[] = [];
	if (plan.controllerStations > 0) {
		lines.push({
			category: 'device',
			item: `sprinkler timer, ${plan.controllerStations} stations`,
			spec: `${plan.controllerStations}-station outdoor timer, 24 VAC`,
			quantity: 1,
			unit: 'each'
		});
	}
	if (plan.hoseEndTimers) {
		lines.push({
			category: 'device',
			item: HOSE_END_TIMER_ITEM,
			spec: hoseEndTimerSpecLine(),
			quantity: plan.hoseEndTimers,
			unit: 'each'
		});
	}

	if (plan.solenoids > 0) {
		lines.push({
			category: 'device',
			item: 'valve solenoid',
			spec: `24 VAC, ${Math.round(SOLENOID_INRUSH_A * 1000)} mA opening / ${Math.round(
				SOLENOID_HOLDING_A * 1000
			)} mA holding`,
			quantity: plan.solenoids,
			unit: 'each'
		});
	}

	const wireM = new Map<WireGauge, number>();
	for (const run of plan.wireRuns) {
		wireM.set(run.gauge, (wireM.get(run.gauge) ?? 0) + run.lengthM);
	}
	for (const [gauge, totalM] of wireM) {
		lines.push({
			category: 'device',
			item: `${gauge} wire`,
			spec: 'multi-strand direct burial, laid in the pipe trench beside the pipe',
			quantity: Math.ceil(totalM),
			unit: 'm'
		});
	}

	return lines.sort(byItem);
}

/** One patch's electricals, and which patch. */
export interface IslandElectrical {
	/** `island-1`, `island-2` (islands.ts). */
	islandId: string;
	/** Null on a patch with planting and no tap — no valves, so nothing to power. */
	electrical: ElectricalPlan | null;
}

/**
 * The electricals PER ISLAND, which is per controller, which is the only way
 * to ask on a partitioned lot.
 *
 * Wire is trenched in the pipe's own ditch, so it cannot cross a slab any more
 * than the pipe can. That makes the answer simple and hard: exactly one island
 * — the one the main tap stands on — is wired back to the timer on the wall,
 * and every other one runs on battery hose-end timers at its own bib. Nothing
 * is being traded off here; there is no route at any price.
 *
 * A yard with one system comes back as one wired entry, exactly what
 * {@link planElectrical} has always given it.
 */
export function electricalByIsland(
	plan: IrrigationPlan,
	opts: { concurrency?: number } = {}
): IslandElectrical[] {
	if (!plan.systems) {
		return [
			{
				islandId: 'island-1',
				electrical: planElectrical(plan.stations ?? [], plan.sprinklers, plan.dripNets, plan.yard, {
					...opts,
					manifold: plan.manifold
				})
			}
		];
	}

	return plan.systems.map((system) => ({
		islandId: system.islandId,
		electrical:
			system.plan && system.tap
				? planElectrical(
						system.plan.stations ?? [],
						system.plan.sprinklers,
						system.plan.dripNets,
						yardAtTap(plan.yard, system.tap),
						{ ...opts, manifold: system.plan.manifold, wired: system.wired }
					)
				: null
	}));
}
