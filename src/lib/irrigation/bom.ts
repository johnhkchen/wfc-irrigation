/**
 * The shopping list. A finished `IrrigationPlan` plus the `DripSystem`s its
 * drip nets materialized into (see materialize.ts) collapse here into a flat,
 * stable parts list: heads by model/nozzle/arc, pipe by class in buyable
 * lengths, fittings and devices by kind, and one control-zone kit per drip
 * valve.
 *
 * Two rules make it a list you can actually shop from:
 * - **Pipe is bought, not measured.** Every class carries a +10% waste
 *   allowance and then rounds up to a 5 m increment, because that is how the
 *   rolls come off the shelf.
 * - **Swept bends are counted, not bought.** A turn 13 mm poly sweeps without
 *   a fitting has no elbow line; it shows up once as an informational count so
 *   the list still says how many corners the run makes.
 * - **Supply is listed the way it is dug.** The 19 mm laterals and the 25 mm
 *   mainline are broken out per station, and the trench itself is counted ONCE
 *   even where pipe and wire and two runs all share it — that is the number
 *   the person with the trencher is quoting from.
 * - **The order never moves.** Category in the fixed union order, then `item`
 *   ascending — so two calls on the same plan are deeply equal and a diff of
 *   two lists reads as real changes, not reshuffling.
 *
 * Units follow types.ts: meters, liters/hour for device flow. Pure and
 * framework-free — no DOM, no `Math.random`.
 */
import type { DeviceKind, DripSystem, FittingKind, PipeClass, DripZoneStyle } from './components';
import { DEVICE_CATALOG, FITTING_PORTS, PIPE_CLASSES, SWING_ASSEMBLY } from './components';
import type { Manifold } from './manifold';
import {
	MAINLINE_LABEL,
	MAINLINE_PIPE_CLASS,
	TRENCH_SHARED_NOTE,
	WIRE_LABEL,
	mainlineM,
	trenchPathM
} from './manifold';
import type { TrenchLedger } from './trenches';
import { openGround, recordTrench, trenchLedger, trenchSharingNote } from './trenches';
import { LATERAL_PIPE_CLASS } from './laterals';
import type { LayingMeters } from './laying';
import { addLaying, layingMeters, layingNote, layingTotalM, noLayingMeters } from './laying';
import type { Pass } from './passes';
import { digDayNote, digPasses, passesByNetwork } from './passes';
import type { IrrigationPlan, SprinklerHead } from './types';
import type { Profiler } from './profile';
import { NOOP_PROFILER } from './profile';

/** One line of the parts list: what to buy, how it is specified, how much. */
export interface BomLine {
	category: 'head' | 'pipe' | 'fitting' | 'device' | 'control-zone';
	/** The identity of the line — unique within its category, and what lines sort by. */
	item: string;
	/** How the item is specified when you buy it, in plain words. */
	spec: string;
	quantity: number;
	unit: 'each' | 'm';
}

/** Category order of the output — the union order of `BomLine['category']`. */
const CATEGORY_ORDER: readonly BomLine['category'][] = [
	'head',
	'pipe',
	'fitting',
	'device',
	'control-zone'
] as const;

/**
 * The `item` of the informational line that counts swept bends — turns the
 * 13 mm poly takes on its own (see bends.ts). It sits in the fitting category
 * so it reads next to the elbows it replaced, and costs nothing.
 */
export const SWEPT_BEND_ITEM = 'swept bends in poly';

/**
 * How a fitting is named on the list: its kind, plus the angle where the angle
 * is part of what you ask for at the counter.
 */
export function fittingItem(kind: FittingKind, angleDeg?: number): string {
	return angleDeg === undefined ? kind : `${kind} ${angleDeg}°`;
}

/** The `item` of the line that counts ground opened rather than parts bought. */
export const TRENCH_ITEM = 'trench';

/**
 * The `item` of the line that says how the pipe GETS THERE rather than what it
 * is. The meters-by-class lines above it say what to buy; this one says what
 * the day looks like — how much of it is trench, how much is sleeved under
 * something, how much is unrolled on grade (laying.ts).
 */
export const LAYING_ITEM = 'pipe laying';

/**
 * The `item` of the line that says what the DAY looks like rather than what
 * goes in the ground: how many times somebody sets a trencher down, how long
 * the longest cut is, and which stubs are short enough to be dug by hand
 * (passes.ts). The laying line above it counts the meters; this one counts the
 * setups those meters are cut in.
 */
export const DIG_DAY_ITEM = 'dig day';

/**
 * The `item` of the control-zone line. `headworks.ts` resolves its kit glyphs
 * against exactly this string, so the plan and the list cannot drift apart.
 */
export const CONTROL_ZONE_ITEM = 'control-zone kit';

/**
 * How many valves a drip zone runs off — what the kit line counts.
 *
 * Read off the plan's own station list (`stations.ts`), which is where the
 * valve cut actually lives. A plan handed over without one (a hand-built
 * fixture, a caller that only has the materialized systems) still buys the
 * zone the one kit its system plainly needs, rather than none.
 */
function dripValveCount(plan: IrrigationPlan, zoneId: string): number {
	const valves = (plan.stations ?? []).filter(
		(station) => station.zoneId === zoneId && station.emitterCells !== undefined
	).length;
	return Math.max(1, valves);
}

/** How one network's share of the dig day reads: `3 trench runs, 22.0 m`. */
function runWord(passes: readonly Pass[]): string {
	const meters = passes.reduce((sum, pass) => sum + pass.lengthM, 0);
	return `${passes.length} ${passes.length === 1 ? 'trench run' : 'trench runs'}, ${meters.toFixed(1)} m`;
}

/** Waste allowance on every pipe run: cut ends, bends, and the piece you ruin. */
export const PIPE_WASTE_FACTOR = 1.1;

/** Pipe is sold in 5 m increments — round every class up to one. */
export const PIPE_ROLL_INCREMENT_M = 5;

/** How an arc is named on a nozzle: quarter, half, full-ish, and true full circle. */
export type ArcBand = 'Q' | 'H' | 'F' | '360';

/**
 * The arc band a head's `arcDeg` is bought as. Boundaries are exact:
 * `Q` ≤ 135°, `H` 135–225°, `F` 225–<360°, `360` = a full circle.
 */
export function arcBand(arcDeg: number): ArcBand {
	if (arcDeg <= 135) return 'Q';
	if (arcDeg <= 225) return 'H';
	if (arcDeg < 360) return 'F';
	return '360';
}

/** Plain words for an arc band, for the `spec` column. */
const ARC_WORDS: Readonly<Record<ArcBand, string>> = {
	Q: 'quarter circle',
	H: 'half circle',
	F: 'part circle',
	'360': 'full circle'
};

/** Buyable length of a pipe class: laid meters, +10% waste, rounded up to 5 m. */
export function pipeQuantityM(totalM: number): number {
	return Math.ceil((totalM * PIPE_WASTE_FACTOR) / PIPE_ROLL_INCREMENT_M) * PIPE_ROLL_INCREMENT_M;
}

/**
 * The supply half of the plan, for a list that wants to price it: the routed
 * sprinkler laterals as parts (`materializeLaterals`, one per station) and the
 * manifold whose mainline feeds them.
 *
 * Kept apart from `systems` on purpose. A lateral system's devices are
 * sprinkler heads, and the heads are already counted off the layouts they were
 * placed in — counting them a second time here would buy every head twice.
 * Its pipe and its fittings are real and unlisted, so those do get counted.
 */
export interface SupplyParts {
	/** One materialized lateral per sprinkler station; `zoneId` carries the station id. */
	lateralSystems?: DripSystem[];
	/** The valve boxes and the mainline out to them. */
	manifold?: Manifold;
}

/** What one valve's own pipe comes to. */
export interface StationPipe {
	/** The station id — `${zoneId}-s1`, `-s2`, … */
	stationId: string;
	/** 19 mm lateral laid from this valve out to its heads, meters. */
	lateralM: number;
	/**
	 * Mainline between the tap and the box this valve sits in, meters. Valves
	 * sharing a box share these meters: the total buys each one once.
	 */
	mainlineM: number;
}

/**
 * Pipe per station: the lateral each valve lays, and the mainline it leans on
 * to get water. Stations appear in the order their laterals were materialized,
 * then any station that has only a mainline (a drip valve in the same box), in
 * manifold order — so two calls on the same plan read identically.
 */
export function stationPipeMeters(supply: SupplyParts): StationPipe[] {
	const { lateralSystems = [], manifold } = supply;
	const byStation = new Map<string, StationPipe>();
	const add = (stationId: string): StationPipe => {
		let row = byStation.get(stationId);
		if (!row) {
			row = {
				stationId,
				lateralM: 0,
				mainlineM: manifold ? trenchPathM(manifold, stationId) : 0
			};
			byStation.set(stationId, row);
		}
		return row;
	};

	for (const system of lateralSystems) {
		const row = add(system.zoneId);
		for (const segment of system.segments) {
			if (segment.class === LATERAL_PIPE_CLASS) row.lateralM += segment.lengthM;
		}
	}
	for (const box of manifold?.boxes ?? []) for (const id of box.stationIds) add(id);
	return [...byStation.values()];
}

/** The per-station figures, said in one line for a `spec` column. */
const perStation = (rows: readonly StationPipe[], pick: (row: StationPipe) => number): string =>
	rows
		.filter((row) => pick(row) > 0)
		.map((row) => `${row.stationId} ${pick(row).toFixed(1)}`)
		.join(', ');

/** Nozzles are dialed, but bought by the 0.1 m mark on the chart. */
const nozzleM = (head: SprinklerHead): number => Math.round(head.radiusM * 10) / 10;

/** Ascending by code unit — locale-independent, so the order is the same everywhere. */
const byItem = (a: BomLine, b: BomLine): number => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0);

/**
 * Every run that puts something in the ground on this yard, on the trench
 * raster, in the order it is dug: the mainline, the wire that rides in the
 * mainline's own trench, each station's lateral, and each drip line.
 *
 * The wire is not a separate dig. It goes in beside the mainline pipe, so it
 * claims the mainline's meters rather than adding any — which is what makes it
 * show up in the sharing ("shared by the mainline and the valve wire") without
 * moving the total a person is quoting.
 *
 * A drip line laid on its own finer raster claims nothing here; see
 * trenches.ts on why a 0.4 m cell is not a 0.5 m cell.
 */
export function trenchAccount(plan: IrrigationPlan, manifold: Manifold): TrenchLedger {
	const ground = openGround(manifold.grid);
	for (const run of manifold.runs) {
		recordTrench(ground, MAINLINE_LABEL, run.net);
		recordTrench(ground, WIRE_LABEL, run.net);
	}
	for (const lateral of plan.laterals) recordTrench(ground, lateral.stationId, lateral.net);
	for (const net of plan.dripNets) recordTrench(ground, `the ${net.zoneId} drip line`, net);
	return trenchLedger(ground);
}

/** One network's meters, by how they get into the ground. */
export interface NetworkLaying {
	/** The drip zone, the sprinkler station, or `MAINLINE_LABEL`. */
	id: string;
	meters: LayingMeters;
}

/**
 * How every meter of pipe on this plan gets into the ground, per network and
 * for the plan as a whole (T-022-01).
 *
 * It reads exactly the meters the pipe lines of {@link billOfMaterials}
 * measure and no others — each drip system's segments, each station's 19 mm
 * lateral, and the mainline — so `layingTotalM` of `total` is the summed
 * meters-by-class down to floating point. Two columns of one number, which is
 * the only way a person quoting the job can trust either.
 *
 * The mainline and the sprinkler laterals are pressurized pipe and so are dug
 * by definition, geometry unasked (laying.ts rule 1). Only the low-pressure
 * drip side has a choice to make, and that is where the surface and sleeve
 * meters come from.
 */
export function layingAccount(
	plan: IrrigationPlan,
	systems: DripSystem[],
	supply: SupplyParts = {}
): { total: LayingMeters; byNetwork: NetworkLaying[] } {
	const yard = plan.yard;
	const byNetwork: NetworkLaying[] = [];
	const total = noLayingMeters();
	for (const system of systems) {
		const meters = layingMeters(system.segments, yard);
		byNetwork.push({ id: system.zoneId, meters });
		addLaying(total, meters);
	}
	for (const system of supply.lateralSystems ?? []) {
		const meters = layingMeters(
			system.segments.filter((segment) => segment.class === LATERAL_PIPE_CLASS),
			yard
		);
		if (layingTotalM(meters) <= 0) continue;
		byNetwork.push({ id: system.zoneId, meters });
		addLaying(total, meters);
	}
	const mainM = supply.manifold ? mainlineM(supply.manifold) : 0;
	if (mainM > 0) {
		const meters = { ...noLayingMeters(), dig: mainM };
		byNetwork.push({ id: MAINLINE_LABEL, meters });
		addLaying(total, meters);
	}
	return { total, byNetwork };
}

/**
 * Flatten a plan and its materialized drip systems into a parts list.
 *
 * `systems` are the `DripSystem`s the plan's `dripNets` materialized into —
 * pipe, fittings and devices are counted off those, not off the raw networks,
 * because that is where the parts actually exist.
 *
 * `supply` is the other half of the plumbing: the routed sprinkler laterals and
 * the mainline out to the valve boxes. Leave it out and the list is the drip
 * side alone, exactly as it was before T-009-02.
 */
export function billOfMaterials(
	plan: IrrigationPlan,
	systems: DripSystem[],
	supply: SupplyParts = {},
	profiler: Profiler = NOOP_PROFILER
): BomLine[] {
	const endBom = profiler.start('the bill of materials');
	const lines: BomLine[] = [];

	// --- Heads: one line per model / set nozzle / arc band ------------------
	const heads = new Map<string, { head: SprinklerHead; band: ArcBand; count: number }>();
	for (const layout of plan.sprinklers) {
		for (const head of layout.heads) {
			const band = arcBand(head.arcDeg);
			const k = `${head.modelId} ${nozzleM(head).toFixed(1)}m ${band}`;
			const seen = heads.get(k);
			if (seen) seen.count++;
			else heads.set(k, { head, band, count: 1 });
		}
	}
	for (const [item, { head, band, count }] of heads) {
		lines.push({
			category: 'head',
			item,
			spec: `${nozzleM(head).toFixed(1)} m nozzle, ${ARC_WORDS[band]}`,
			quantity: count,
			unit: 'each'
		});
	}

	// --- Pipe: one line per class, in lengths you can buy -------------------
	const stationPipe = stationPipeMeters(supply);
	const pipeM = new Map<PipeClass, number>();
	const pipeDetail = new Map<PipeClass, string>();
	for (const system of systems) {
		for (const segment of system.segments) {
			pipeM.set(segment.class, (pipeM.get(segment.class) ?? 0) + segment.lengthM);
		}
	}

	const lateralM = stationPipe.reduce((sum, row) => sum + row.lateralM, 0);
	if (lateralM > 0) {
		pipeM.set(LATERAL_PIPE_CLASS, (pipeM.get(LATERAL_PIPE_CLASS) ?? 0) + lateralM);
		pipeDetail.set(LATERAL_PIPE_CLASS, `per valve: ${perStation(stationPipe, (r) => r.lateralM)}`);
	}
	// The mainline is shared: every valve leans on the legs between the tap and
	// its box, so the per-station figures overlap and the total buys each meter
	// once. That is what the two halves of this line are saying.
	const mainM = supply.manifold ? mainlineM(supply.manifold) : 0;
	if (mainM > 0) {
		pipeM.set(MAINLINE_PIPE_CLASS, (pipeM.get(MAINLINE_PIPE_CLASS) ?? 0) + mainM);
		pipeDetail.set(
			MAINLINE_PIPE_CLASS,
			`to each valve: ${perStation(stationPipe, (r) => r.mainlineM)} (valves in one box share these meters)`
		);
	}

	for (const [cls, totalM] of pipeM) {
		const detail = pipeDetail.get(cls);
		lines.push({
			category: 'pipe',
			item: cls,
			spec:
				`${PIPE_CLASSES[cls].innerDiameterMm} mm inside, ${totalM.toFixed(1)} m laid plus 10% waste` +
				(detail ? ` — ${detail}` : ''),
			quantity: pipeQuantityM(totalM),
			unit: 'm'
		});
	}

	// --- Laying: the same meters, said the way the person laying them says it -
	const laying = layingAccount(plan, systems, supply);
	if (layingTotalM(laying.total) > 0) {
		const perNetwork = laying.byNetwork
			.map((row) => `${row.id} ${layingNote(row.meters)}`)
			.join('; ');
		lines.push({
			category: 'pipe',
			item: LAYING_ITEM,
			spec:
				`${layingNote(laying.total)} — the same meters the classes above buy` +
				(perNetwork ? `. Per run: ${perNetwork}` : ''),
			quantity: Math.ceil(layingTotalM(laying.total)),
			unit: 'm'
		});
	}

	// --- The dig day: how many times the machine is set down -----------------
	//     The same trenched meters the laying line just counted, cut into the
	//     passes they are really dug in (T-024-01). Only a plan with a manifold
	//     has a trench raster to say who shares what, so only that plan gets a
	//     day; a drip-only list is exactly what it was.
	if (supply.manifold) {
		const endDay = profiler.start('the dig day');
		const passes = digPasses(plan);
		endDay();
		if (passes.length > 0) {
			const perNetwork = passesByNetwork(passes)
				.map((row) => `${row.id} ${runWord(row.passes)}`)
				.join('; ');
			lines.push({
				category: 'pipe',
				item: DIG_DAY_ITEM,
				spec:
					`${digDayNote(passes)}. The same trenched meters the line above lays, ` +
					`cut the way they are dug` +
					(perNetwork ? `. Per run: ${perNetwork}` : ''),
				quantity: passes.length,
				unit: 'each'
			});
		}
	}

	// --- Trench: ground opened, counted once, and who shares it ---------------
	if (supply.manifold) {
		const ledger = trenchAccount(plan, supply.manifold);
		if (ledger.totalM > 0) {
			const sharing = trenchSharingNote(ledger);
			lines.push({
				category: 'pipe',
				item: TRENCH_ITEM,
				spec:
					`${ledger.totalM.toFixed(1)} m of ground to open — ${TRENCH_SHARED_NOTE}, and a meter ` +
					`two runs both follow is dug once` +
					(sharing ? `. ${sharing}` : ''),
				quantity: Math.ceil(ledger.totalM),
				unit: 'm'
			});
		}
	}

	// --- Fittings: one line per kind, and per angle where the angle is the part.
	//     A poly elbow is just an elbow — the tubing decides how far it turns.
	//     A PVC elbow is 22.5°, 45° or 90° and you buy the one you need, so the
	//     line says which (see bends.ts `PVC_FITTING_ANGLES`).
	const fittings = new Map<string, { kind: FittingKind; angleDeg?: number; count: number }>();
	for (const system of [...systems, ...(supply.lateralSystems ?? [])]) {
		for (const fitting of system.fittings) {
			const item = fittingItem(fitting.kind, fitting.angleDeg);
			const seen = fittings.get(item);
			if (seen) seen.count++;
			else fittings.set(item, { kind: fitting.kind, angleDeg: fitting.angleDeg, count: 1 });
		}
	}
	for (const [item, { kind, angleDeg, count }] of fittings) {
		const ports = FITTING_PORTS[kind];
		lines.push({
			category: 'fitting',
			item,
			spec:
				`${ports} pipe ${ports === 1 ? 'port' : 'ports'}` +
				(angleDeg === undefined ? '' : `, turns ${angleDeg}°`),
			quantity: count,
			unit: 'each'
		});
	}

	// --- Swept bends: informational, nothing to buy --------------------------
	const bends = [...systems, ...(supply.lateralSystems ?? [])].reduce(
		(n, system) => n + system.bends,
		0
	);
	if (bends > 0) {
		lines.push({
			category: 'fitting',
			item: SWEPT_BEND_ITEM,
			spec: 'no fitting needed — the poly sweeps these turns; nothing to buy',
			quantity: bends,
			unit: 'each'
		});
	}

	// --- Devices: one line per kind -----------------------------------------
	const devices = new Map<DeviceKind, number>();
	for (const system of systems) {
		for (const device of system.devices) {
			devices.set(device.kind, (devices.get(device.kind) ?? 0) + 1);
		}
	}
	for (const [kind, count] of devices) {
		const spec = DEVICE_CATALOG[kind];
		const compensation = spec.pressureCompensating ? 'pressure-compensating' : 'non-compensating';
		const wetted = spec.wettedRadiusM === undefined ? '' : `, wets ${spec.wettedRadiusM} m out`;
		lines.push({
			category: 'device',
			item: kind,
			spec: `${compensation}${wetted}`,
			quantity: count,
			unit: 'each'
		});
	}

	// --- Swing joints: the last eighteen inches, one per head ----------------
	//     Counted off the swings themselves and not off the head list, because
	//     the swing is what is actually plumbed: a head the plan could not reach
	//     has no assembly to buy. They are NOT pipe — never meters off a roll,
	//     never a meter of trench — which is exactly why they are a device line
	//     and not a `lateral-19mm` one (components.ts `SWING_ASSEMBLY`).
	const swings = [...systems, ...(supply.lateralSystems ?? [])].reduce(
		(n, system) => n + (system.swings?.length ?? 0),
		0
	);
	if (swings > 0) {
		lines.push({
			category: 'device',
			item: SWING_ASSEMBLY.item,
			spec: SWING_ASSEMBLY.spec,
			quantity: swings,
			unit: 'each'
		});
	}

	// --- Control zones: one kit per drip VALVE -------------------------------
	//     The kit is the assembly the water steps down through on its way from
	//     line pressure into drip tubing, and it lives AT a valve (T-016-04). A
	//     drip zone is ordinarily one valve and so one kit; a zone whose flow
	//     needed two valves is two runs of drip off two solenoids, and honestly
	//     takes two kits — the line says so rather than quietly buying one.
	if (systems.length > 0) {
		const styles = new Set<DripZoneStyle>();
		const meshes = new Set<number>();
		const pressures = new Set<number>();
		for (const system of systems) {
			styles.add(system.kit.style);
			meshes.add(system.kit.filterMesh);
			pressures.add(system.kit.regulatorKPa);
		}
		const list = (values: Iterable<string | number>): string =>
			[...values].map(String).sort().join('/');
		const split: string[] = [];
		let kits = 0;
		for (const system of systems) {
			const valves = dripValveCount(plan, system.zoneId);
			kits += valves;
			if (valves > 1) split.push(`${system.zoneId} runs off ${valves} valves`);
		}
		lines.push({
			category: 'control-zone',
			item: CONTROL_ZONE_ITEM,
			spec:
				`${list(styles)}: backflow, valve, ${list(meshes)} mesh filter, ` +
				`${list(pressures)} kPa regulator, header — one per drip valve` +
				(split.length > 0 ? `, and ${split.join(', ')}` : ''),
			quantity: kits,
			unit: 'each'
		});
	}

	// --- Fixed order: category, then item ------------------------------------
	const ordered = CATEGORY_ORDER.flatMap((category) =>
		lines.filter((line) => line.category === category).sort(byItem)
	);
	endBom();
	return ordered;
}
