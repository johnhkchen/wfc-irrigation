/**
 * The hydraulic audit: what pressure each device actually sees once friction
 * and the lay of the land have taken their cut, and which zones physics will
 * quietly ruin.
 *
 * A materialized `DripSystem` is a tree rooted at the control-zone kit, so
 * pressure is a walk rather than a solve: start at the tap's static pressure,
 * and along every pipe segment subtract Hazen-Williams friction for the flow
 * that segment carries (taken straight from T-001-04's accumulation in
 * hydraulic-flow.ts — demand is never recomputed here) and the elevation head
 * between its two ends. Fittings and devices sit at the pressure of the part
 * feeding them.
 *
 * Two things are then worth saying out loud, both from
 * docs/knowledge/irrigation-numbers.md:
 * - a zone whose devices disagree about pressure by more than 20% of their
 *   average (NRCS CPS 442), and
 * - a device at the end of a run below the pressure its class needs to work.
 *
 * Units follow types.ts: meters, y-down, pressure in kPa, pipe and device flow
 * in liters/hour (Lph), head flow in liters/minute (Lpm). Pure and
 * framework-free — no DOM, no `Math.random`.
 */
import type { DeviceKind, DripPartRef, DripSystem, PipeClass } from './components';
import { PIPE_CLASSES, SWING_PIPE_MAX_M } from './components';
import { checkFlows } from './hydraulic-flow';
import { KIT_NODE_ID } from './materialize';
import { dist } from './geometry';
import { elevationAt } from './terrain';
import type { SprinklerLayout, Vec2, Yard } from './types';

// ---------------------------------------------------------------------------
// The constants, all from docs/knowledge/irrigation-numbers.md ("Hydraulics",
// "Drip / tape"). Imperial originals are kept in the formula because that is
// how the sources state it; everything crossing the module boundary is metric.
// ---------------------------------------------------------------------------

/**
 * Elevation head: **9.8 kPa per meter** (0.433 psi per ft; 1 psi = 2.31 ft).
 * SUBTRACT per meter of rise along the flow direction, ADD per meter of fall.
 */
export const KPA_PER_M_HEAD = 9.8;

/**
 * Hazen-Williams, as the sources state it:
 * `hf(ft per 100 ft) = 0.2083 × (100/C)^1.852 × Q(gpm)^1.852 / d(in)^4.866`,
 * with **C = 150 PVC, 140 polyethylene** — C and inner diameter both come from
 * the segment's `PipeClass` (components.ts `PIPE_CLASSES`).
 */
const HW_COEFFICIENT = 0.2083;
const HW_EXPONENT = 1.852;
const HW_DIAMETER_EXPONENT = 4.866;

/** Liters in one US gallon — the only volume bridge in this module. */
const LITERS_PER_GALLON = 3.785411784;
/** Millimeters in one inch. */
const MM_PER_INCH = 25.4;

/** Drip tape wants at least **28 kPa (4 psi)** at the end of the run (Rivulis; Penn State). */
export const TAPE_MIN_KPA = 28;
/** Point emitters want at least **103 kPa (15 psi)** at the end of the run (Rain Bird; NRCS). */
export const POINT_EMITTER_MIN_KPA = 103;
/**
 * A spray head wants at least **207 kPa (30 psi)** at the nozzle to throw its
 * rated radius (irrigation-numbers.md, "Sprinkler layout"). Below it the
 * stream falls short and the head-to-head overlap the whole layout is built on
 * stops being true.
 */
export const SPRAY_MIN_KPA = 207;

/**
 * Allowed pressure spread across one zone's devices: **20%** of the zone's
 * average device pressure (NRCS CPS 442 / NEH 623 Ch. 11).
 */
export const ZONE_VARIATION_FRACTION = 0.2;

/**
 * Pipe class assumed for a sprinkler lateral. Sprinkler layouts are placed
 * heads, not routed pipe, so there is no per-segment class to read; the buried
 * 1″ poly mainline is the honest stand-in for the run feeding a zone.
 */
export const SPRINKLER_LATERAL_CLASS: PipeClass = 'mainline';

/** Liters/hour in one liter/minute. */
const LPH_PER_LPM = 60;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Something about the pressure in this zone that a person should know. */
export interface HydraulicViolation {
	zoneId: string;
	kind: 'zone-variation' | 'end-of-run' | 'flow-cap' | 'swing-reach';
	/** The device node it is about, where it is about one device. */
	nodeId?: string;
	/** Plain kitchen-table English — this is what the UI shows. */
	message: string;
}

/** What every part of a zone sees, and the worst of it. */
export interface HydraulicAudit {
	/** Node id → pressure, kPa. Every part of the system appears, kit included. */
	nodePressures: Map<string, number>;
	/** The lowest-pressure device node, and the pipe run from the source to it. */
	worstPath: { nodeId: string; kPa: number; lengthM: number };
	violations: HydraulicViolation[];
}

// ---------------------------------------------------------------------------
// The two physical terms
// ---------------------------------------------------------------------------

/**
 * Friction loss down one run of pipe, kPa.
 *
 * Hazen-Williams gives a slope in feet of head per 100 feet of pipe, which is
 * dimensionless — so the metric answer is `slope × lengthM × 9.8 kPa/m`, with
 * no length conversion left to get wrong.
 */
export function frictionLossKPa(cls: PipeClass, flowLph: number, lengthM: number): number {
	if (flowLph <= 0 || lengthM <= 0) return 0;
	const spec = PIPE_CLASSES[cls];
	const gpm = flowLph / (LPH_PER_LPM * LITERS_PER_GALLON);
	const inches = spec.innerDiameterMm / MM_PER_INCH;
	const hfPer100Ft =
		(HW_COEFFICIENT *
			Math.pow(100 / spec.hazenWilliamsC, HW_EXPONENT) *
			Math.pow(gpm, HW_EXPONENT)) /
		Math.pow(inches, HW_DIAMETER_EXPONENT);
	return (hfPer100Ft / 100) * lengthM * KPA_PER_M_HEAD;
}

/**
 * Pressure change from the ground, kPa: negative going uphill, positive going
 * downhill. A yard with no `terrain` is flat by definition (types.ts), so the
 * term is exactly zero — not approximately.
 */
export function elevationHeadKPa(yard: Yard, from: Vec2, to: Vec2): number {
	if (!yard.terrain) return 0;
	const rise = elevationAt(yard.terrain, to) - elevationAt(yard.terrain, from);
	return -rise * KPA_PER_M_HEAD;
}

// ---------------------------------------------------------------------------
// Violations — shared by both audits
// ---------------------------------------------------------------------------

/** The end-of-run floor a device class has to clear, or null where none applies. */
function endOfRunFloorKPa(kind: DeviceKind): number | null {
	switch (kind) {
		case 'inline-tape':
			return TAPE_MIN_KPA;
		case 'emitter-pc':
		case 'emitter-basic':
		case 'flag-emitter':
			return POINT_EMITTER_MIN_KPA;
		// Bubblers and micro-sprays flood a basin off a regulated header; the
		// tape and point-emitter floors are the two irrigation-numbers.md states.
		default:
			return null;
	}
}

const round = (kPa: number): string => kPa.toFixed(0);

/**
 * The zone-variation check, over whatever device pressures a zone has. Comes
 * first in the violation list; the per-device end-of-run notes follow in
 * device order.
 */
function zoneVariationViolation(zoneId: string, pressures: number[]): HydraulicViolation | null {
	if (pressures.length < 2) return null;
	const min = Math.min(...pressures);
	const max = Math.max(...pressures);
	const avg = pressures.reduce((a, b) => a + b, 0) / pressures.length;
	const spread = max - min;
	if (avg <= 0 || spread <= ZONE_VARIATION_FRACTION * avg) return null;
	return {
		zoneId,
		kind: 'zone-variation',
		message:
			`Pressure in ${zoneId} runs from ${round(min)} to ${round(max)} kPa — a ${round(spread)} kPa ` +
			`spread on a ${round(avg)} kPa average, wider than the one-fifth that keeps watering even. ` +
			`Plants at one end of this zone will get noticeably more water than plants at the other.`
	};
}

function endOfRunViolation(
	zoneId: string,
	nodeId: string,
	kind: DeviceKind,
	kPa: number
): HydraulicViolation | null {
	const floor = endOfRunFloorKPa(kind);
	if (floor === null || kPa >= floor) return null;
	const what = kind === 'inline-tape' ? 'drip tape' : 'emitter';
	return {
		zoneId,
		kind: 'end-of-run',
		nodeId,
		message:
			`The ${what} at ${nodeId} only sees ${round(kPa)} kPa, and it needs ${floor} kPa to put ` +
			`water out at the rate it is rated for. Shorten this run or split the zone.`
	};
}

/** The worst device node, or an empty stand-in for a zone with no devices. */
function worstOf(
	nodes: Array<{ nodeId: string; kPa: number; lengthM: number }>,
	staticKPa: number
): HydraulicAudit['worstPath'] {
	if (nodes.length === 0) return { nodeId: '', kPa: staticKPa, lengthM: 0 };
	let worst = nodes[0];
	for (const n of nodes) if (n.kPa < worst.kPa) worst = n;
	return worst;
}

// ---------------------------------------------------------------------------
// Drip
// ---------------------------------------------------------------------------

const refKey = (ref: DripPartRef): string => `${ref.kind}:${ref.id}`;

/** What one walk of a part graph found: every node's pressure, and the devices. */
interface SystemWalk {
	nodePressures: Map<string, number>;
	deviceNodes: Array<{ nodeId: string; kPa: number; lengthM: number }>;
}

/**
 * The walk both audits share: breadth-first from the kit node, subtracting
 * Hazen-Williams friction for the flow the rollup gave each segment and adding
 * the elevation head across it. Fittings and devices read the pressure of
 * whatever feeds them.
 *
 * `seen` is what keeps a malformed graph from spinning: a part is priced
 * exactly once, by the first parent that reaches it.
 */
function walkFromKit(
	system: DripSystem,
	yard: Yard,
	inletKPa: number,
	segmentFlows: Record<string, number>
): SystemWalk {
	const segmentById = new Map(system.segments.map((s) => [s.id, s]));
	const childrenOf = new Map<string, DripPartRef[]>();
	for (const e of system.edges) {
		const list = childrenOf.get(refKey(e.parent));
		if (list) list.push(e.child);
		else childrenOf.set(refKey(e.parent), [e.child]);
	}

	const nodePressures = new Map<string, number>();
	const deviceNodes: SystemWalk['deviceNodes'] = [];
	const seen = new Set<string>();

	const kitRef: DripPartRef = { kind: 'kit', id: KIT_NODE_ID };
	nodePressures.set(KIT_NODE_ID, inletKPa);
	seen.add(refKey(kitRef));

	const queue: Array<{ ref: DripPartRef; kPa: number; lengthM: number }> = [
		{ ref: kitRef, kPa: inletKPa, lengthM: 0 }
	];
	while (queue.length > 0) {
		const { ref, kPa, lengthM } = queue.shift()!;
		for (const child of childrenOf.get(refKey(ref)) ?? []) {
			const childKey = refKey(child);
			if (seen.has(childKey)) continue;
			seen.add(childKey);

			let childKPa = kPa;
			let childLengthM = lengthM;
			if (child.kind === 'segment') {
				const seg = segmentById.get(child.id);
				if (!seg) continue;
				childKPa =
					kPa -
					frictionLossKPa(seg.class, segmentFlows[seg.id] ?? 0, seg.lengthM) +
					elevationHeadKPa(yard, seg.from, seg.to);
				childLengthM = lengthM + seg.lengthM;
			}

			nodePressures.set(child.id, childKPa);
			if (child.kind === 'device') {
				deviceNodes.push({ nodeId: child.id, kPa: childKPa, lengthM: childLengthM });
			}
			queue.push({ ref: child, kPa: childKPa, lengthM: childLengthM });
		}
	}

	return { nodePressures, deviceNodes };
}

/**
 * Walk a materialized drip system from the tap and say what every part sees.
 *
 * Pressure starts at `staticKPa` at the control-zone kit — the audit reports
 * the raw physics of the pipe, so the kit's regulator is deliberately not
 * applied here. Each segment costs Hazen-Williams friction at the flow
 * T-001-04 accumulated for it, plus (or minus) the elevation head between its
 * two ends; fittings and devices read the pressure of whatever feeds them.
 */
export function auditDrip(system: DripSystem, yard: Yard, staticKPa: number): HydraulicAudit {
	const { segmentFlows } = checkFlows(system, yard);
	const { nodePressures, deviceNodes } = walkFromKit(system, yard, staticKPa, segmentFlows);

	const violations: HydraulicViolation[] = [];
	const variation = zoneVariationViolation(
		system.zoneId,
		deviceNodes.map((n) => n.kPa)
	);
	if (variation) violations.push(variation);
	for (const device of system.devices) {
		const kPa = nodePressures.get(device.id);
		if (kPa === undefined) continue;
		const v = endOfRunViolation(system.zoneId, device.id, device.kind, kPa);
		if (v) violations.push(v);
	}

	return { nodePressures, worstPath: worstOf(deviceNodes, staticKPa), violations };
}

// ---------------------------------------------------------------------------
// Sprinklers
// ---------------------------------------------------------------------------

/**
 * Say what pressure each sprinkler head sees.
 *
 * SIMPLIFICATION, and it is a real one: a sprinkler layout is placed heads, not
 * routed pipe — nothing in `SprinklerLayout` says where the lateral actually
 * runs. So each head's path is approximated as the STRAIGHT run from the yard's
 * point of connection to that head, carrying the zone's accumulated downstream
 * flow: the head's own discharge plus every head farther from the POC than it
 * is. That is the same rollup a real trunk-and-branch lateral would give if the
 * pipe ran radially, and it is pessimistic for heads near the POC (they carry
 * the whole zone over their whole distance) and honest for the far ones, which
 * are the heads an audit is actually about. Friction and elevation are then the
 * same two terms `auditDrip` uses, over `SPRINKLER_LATERAL_CLASS` pipe.
 *
 * Heads are not tape and not point emitters, so only the `zone-variation` check
 * applies; there is no end-of-run floor for a spray or rotor here.
 */
export function auditSprinklers(
	layout: SprinklerLayout,
	yard: Yard,
	staticKPa: number
): HydraulicAudit {
	// Farthest-first ordering is what makes "everything downstream of me" a
	// plain suffix sum. Ties break on the head's own order, so the result is
	// stable for a given layout.
	const ordered = layout.heads
		.map((head, index) => ({ head, index, lengthM: dist(yard.poc, head.at) }))
		.sort((a, b) => a.lengthM - b.lengthM || a.index - b.index);

	let downstreamLph = 0;
	const carriedLph = new Array<number>(ordered.length);
	for (let i = ordered.length - 1; i >= 0; i--) {
		downstreamLph += ordered[i].head.flowLpm * LPH_PER_LPM;
		carriedLph[i] = downstreamLph;
	}

	const nodePressures = new Map<string, number>();
	const deviceNodes: Array<{ nodeId: string; kPa: number; lengthM: number }> = [];
	for (let i = 0; i < ordered.length; i++) {
		const { head, lengthM } = ordered[i];
		const kPa =
			staticKPa -
			frictionLossKPa(SPRINKLER_LATERAL_CLASS, carriedLph[i], lengthM) +
			elevationHeadKPa(yard, yard.poc, head.at);
		nodePressures.set(head.id, kPa);
		deviceNodes.push({ nodeId: head.id, kPa, lengthM });
	}

	const violations: HydraulicViolation[] = [];
	const variation = zoneVariationViolation(
		layout.zoneId,
		deviceNodes.map((n) => n.kPa)
	);
	if (variation) violations.push(variation);

	return { nodePressures, worstPath: worstOf(deviceNodes, staticKPa), violations };
}

// ---------------------------------------------------------------------------
// Sprinkler laterals — the routed pipe, not the straight line
// ---------------------------------------------------------------------------

/**
 * Walk a routed sprinkler lateral from its valve and say what every head sees.
 *
 * This is `auditDrip`'s walk over `materializeLaterals`' part graph, read with
 * a sprinkler's rules instead of a dripper's. The kit node of a lateral system
 * IS the valve — that is what materialization puts at the band-0 source cell —
 * so pressure starts there at `valveKPa`, and each segment costs Hazen-Williams
 * friction (C = 140, from the `lateral-19mm` class) for the flow T-001-04's
 * rollup accumulated on it, plus the elevation head between its two ends. The
 * hydraulically farthest head is whichever one that walk leaves lowest, and it
 * comes back as `worstPath`.
 *
 * Two things get said out loud, and they are the two the ticket asks for:
 * - a segment carrying more than its pipe class is rated for, and
 * - the worst head sitting under {@link SPRAY_MIN_KPA}.
 *
 * The zone-variation check does NOT apply: heads on one valve are meant to be
 * matched-precipitation, and the spread that matters to them is the nozzle
 * floor above, not the 20% band a drip zone is held to.
 */
export function auditLateral(system: DripSystem, yard: Yard, valveKPa: number): HydraulicAudit {
	const { segmentFlows } = checkFlows(system, yard);
	const { nodePressures, deviceNodes } = walkFromKit(system, yard, valveKPa, segmentFlows);

	const violations: HydraulicViolation[] = [];
	for (const segment of system.segments) {
		const flowLph = segmentFlows[segment.id] ?? 0;
		const limitLph = PIPE_CLASSES[segment.class].maxFlowLph;
		if (flowLph <= limitLph) continue;
		violations.push({
			zoneId: system.zoneId,
			kind: 'flow-cap',
			nodeId: segment.id,
			message:
				`One run of ${segment.class} on ${system.zoneId} is being asked to carry ` +
				`${Math.round(flowLph / 60)} litres a minute, and that size of pipe is only good for ` +
				`${Math.round(limitLph / 60)}. Split this valve, or run a bigger pipe to it.`
		});
	}

	// The last eighteen inches (T-023-01). The lateral is allowed to pass a head
	// rather than bend to it, and the flexible swing pipe closes the gap — but
	// only up to what a swing assembly IS. Past that the plan is quietly asking
	// somebody to plumb a head with pipe nobody sells for the job, and it says
	// so here rather than letting the drawing imply it is fine.
	//
	// It costs no pressure and so moves no number in this walk: a head is
	// specified at the pressure at its own inlet, and the swing joint is inside
	// that allowance already (components.ts `SWING_ASSEMBLY.lossKPa`). This is a
	// check on the geometry, sitting beside the hydraulics because a person
	// reading a station reads both in one place.
	for (const swing of system.swings ?? []) {
		if (swing.lengthM <= SWING_PIPE_MAX_M + 1e-9) continue;
		violations.push({
			zoneId: system.zoneId,
			kind: 'swing-reach',
			nodeId: swing.headId,
			message:
				`The sprinkler ${swing.headId} on ${system.zoneId} stands ` +
				`${swing.lengthM.toFixed(2)} m from the nearest pipe, and a swing joint reaches ` +
				`${SWING_PIPE_MAX_M.toFixed(2)} m. Run the lateral nearer this head, or move it.`
		});
	}

	const worst = worstOf(deviceNodes, valveKPa);
	if (deviceNodes.length > 0 && worst.kPa < SPRAY_MIN_KPA) {
		violations.push({
			zoneId: system.zoneId,
			kind: 'end-of-run',
			nodeId: worst.nodeId,
			message:
				`The last sprinkler on ${system.zoneId} only sees ${round(worst.kPa)} kPa at the end of ` +
				`${worst.lengthM.toFixed(1)} m of pipe, and a spray head needs ${SPRAY_MIN_KPA} kPa to ` +
				`throw as far as this layout assumes. Shorten the run or split the valve.`
		});
	}

	return { nodePressures, worstPath: worst, violations };
}
