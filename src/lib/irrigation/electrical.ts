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
 * under, never above — so this module measures wire the way it measures pipe:
 * from the point of connection out to the valve, plus a couple of meters of
 * slack for the splice. This prototype routes the mainline straight, so the
 * wire run is a straight line too; a real trench would be longer.
 *
 * Units follow types.ts: meters, liters/minute. Current is amps, voltage VAC.
 * Pure and framework-free — no DOM, no `Math.random`; the same stations always
 * give the same plan.
 */
import type { Station } from './stations';
import type { BomLine } from './bom';
import type { DripNetwork, SprinklerHead, SprinklerLayout, Vec2, Yard } from './types';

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
	valveAt: Vec2;
	lengthM: number;
	gauge: WireGauge;
}

/** Everything electric the yard needs. */
export interface ElectricalPlan {
	/** The controller size to buy — a member of `CONTROLLER_SIZES`. */
	controllerStations: number;
	/** One solenoid valve per station. */
	solenoids: number;
	wireRuns: WireRun[];
	/** Whether the 24 VAC transformer can carry the stations you want at once. */
	transformerOk: boolean;
	notes: string[];
}

/**
 * The wire to run for a given length: 18 AWG is the default and reaches 240 m
 * (800 ft) one way; past that the voltage drop needs thicker wire.
 */
export function wireGauge(lengthM: number): WireGauge {
	return lengthM <= MAX_18_AWG_M ? '18 AWG' : '16 AWG';
}

const distance = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Where a drip network's valve goes: the center of its band-0 source cell. */
function sourceCellCenter(net: DripNetwork): Vec2 {
	const { origin, cellM } = net.grid;
	return [origin[0] + (net.source.col + 0.5) * cellM, origin[1] + (net.source.row + 0.5) * cellM];
}

/**
 * Where a sprinkler station's valve goes: at the head closest to the point of
 * connection, so the valve sits at the near end of the run it feeds. Ties go
 * to the lower id, so the answer never depends on list order.
 */
function nearestHead(headIds: string[], heads: Map<string, SprinklerHead>, poc: Vec2): Vec2 {
	let best: SprinklerHead | null = null;
	let bestD = Infinity;
	for (const id of headIds) {
		const head = heads.get(id);
		if (!head) continue;
		const d = distance(head.at, poc);
		if (d < bestD || (d === bestD && best !== null && head.id < best.id)) {
			best = head;
			bestD = d;
		}
	}
	if (!best) throw new Error(`planElectrical: no known heads for station wiring: ${headIds[0]}`);
	return best.at;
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
	opts: { concurrency?: number } = {}
): ElectricalPlan {
	const concurrency = opts.concurrency ?? 1;
	const notes: string[] = [];

	const heads = new Map<string, SprinklerHead>();
	for (const layout of sprinklers) for (const head of layout.heads) heads.set(head.id, head);
	const netByZone = new Map<string, DripNetwork>();
	for (const net of dripNets) netByZone.set(net.zoneId, net);

	const controllerStations = controllerFor(stations.length);
	if (stations.length > controllerStations) {
		notes.push(
			`${stations.length} valves is more than one timer this size holds — plan on a second timer alongside it.`
		);
	}

	const wireRuns: WireRun[] = [];
	for (const station of stations) {
		let valveAt: Vec2;
		if (station.headIds && station.headIds.length > 0) {
			valveAt = nearestHead(station.headIds, heads, yard.poc);
		} else {
			const net = netByZone.get(station.zoneId);
			if (!net) {
				throw new Error(`planElectrical: no heads or drip network for station ${station.id}`);
			}
			valveAt = sourceCellCenter(net);
		}
		// Wire follows the mainline trench, which this prototype routes straight.
		const lengthM = distance(yard.poc, valveAt) + WIRE_SLACK_M;
		const gauge = wireGauge(lengthM);
		if (gauge === '16 AWG') {
			notes.push(
				`${station.id}: that run is past ${MAX_18_AWG_M} m — use thicker wire (16 AWG) so the valve still gets enough power.`
			);
		}
		wireRuns.push({ stationId: station.id, valveAt, lengthM, gauge });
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
	const lines: BomLine[] = [
		{
			category: 'device',
			item: `sprinkler timer, ${plan.controllerStations} stations`,
			spec: `${plan.controllerStations}-station outdoor timer, 24 VAC`,
			quantity: 1,
			unit: 'each'
		}
	];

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
