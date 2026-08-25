/**
 * The shopping list. A finished `IrrigationPlan` plus the `DripSystem`s its
 * drip nets materialized into (see materialize.ts) collapse here into a flat,
 * stable parts list: heads by model/nozzle/arc, pipe by class in buyable
 * lengths, fittings and devices by kind, and one control-zone kit per drip
 * system.
 *
 * Two rules make it a list you can actually shop from:
 * - **Pipe is bought, not measured.** Every class carries a +10% waste
 *   allowance and then rounds up to a 5 m increment, because that is how the
 *   rolls come off the shelf.
 * - **Swept bends are counted, not bought.** A turn 13 mm poly sweeps without
 *   a fitting has no elbow line; it shows up once as an informational count so
 *   the list still says how many corners the run makes.
 * - **The order never moves.** Category in the fixed union order, then `item`
 *   ascending — so two calls on the same plan are deeply equal and a diff of
 *   two lists reads as real changes, not reshuffling.
 *
 * Units follow types.ts: meters, liters/hour for device flow. Pure and
 * framework-free — no DOM, no `Math.random`.
 */
import type { DeviceKind, DripSystem, FittingKind, PipeClass, DripZoneStyle } from './components';
import { DEVICE_CATALOG, FITTING_PORTS, PIPE_CLASSES } from './components';
import type { IrrigationPlan, SprinklerHead } from './types';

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

/** Nozzles are dialed, but bought by the 0.1 m mark on the chart. */
const nozzleM = (head: SprinklerHead): number => Math.round(head.radiusM * 10) / 10;

/** Ascending by code unit — locale-independent, so the order is the same everywhere. */
const byItem = (a: BomLine, b: BomLine): number => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0);

/**
 * Flatten a plan and its materialized drip systems into a parts list.
 *
 * `systems` are the `DripSystem`s the plan's `dripNets` materialized into —
 * pipe, fittings and devices are counted off those, not off the raw networks,
 * because that is where the parts actually exist.
 */
export function billOfMaterials(plan: IrrigationPlan, systems: DripSystem[]): BomLine[] {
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
	const pipeM = new Map<PipeClass, number>();
	for (const system of systems) {
		for (const segment of system.segments) {
			pipeM.set(segment.class, (pipeM.get(segment.class) ?? 0) + segment.lengthM);
		}
	}
	for (const [cls, totalM] of pipeM) {
		lines.push({
			category: 'pipe',
			item: cls,
			spec: `${PIPE_CLASSES[cls].innerDiameterMm} mm inside, ${totalM.toFixed(1)} m laid plus 10% waste`,
			quantity: pipeQuantityM(totalM),
			unit: 'm'
		});
	}

	// --- Fittings: one line per kind ----------------------------------------
	const fittings = new Map<FittingKind, number>();
	for (const system of systems) {
		for (const fitting of system.fittings) {
			fittings.set(fitting.kind, (fittings.get(fitting.kind) ?? 0) + 1);
		}
	}
	for (const [kind, count] of fittings) {
		const ports = FITTING_PORTS[kind];
		lines.push({
			category: 'fitting',
			item: kind,
			spec: `${ports} pipe ${ports === 1 ? 'port' : 'ports'}`,
			quantity: count,
			unit: 'each'
		});
	}

	// --- Swept bends: informational, nothing to buy --------------------------
	const bends = systems.reduce((n, system) => n + system.bends, 0);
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

	// --- Control zones: one kit per drip system ------------------------------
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
		lines.push({
			category: 'control-zone',
			item: 'control-zone kit',
			spec: `${list(styles)}: backflow, valve, ${list(meshes)} mesh filter, ${list(pressures)} kPa regulator, header`,
			quantity: systems.length,
			unit: 'each'
		});
	}

	// --- Fixed order: category, then item ------------------------------------
	return CATEGORY_ORDER.flatMap((category) =>
		lines.filter((line) => line.category === category).sort(byItem)
	);
}
