/**
 * Flow accumulation: what every pipe in a materialized drip system is actually
 * being asked to carry, and where that ask is too much.
 *
 * A `DripSystem` is a tree rooted at the control-zone kit (see materialize.ts),
 * so hydraulics is a rollup rather than a solve: a segment carries exactly the
 * flow of the devices hanging below it. Walking each device up its `edges`
 * parent chain and adding its discharge to every segment on the way gives that
 * number for the whole system in one pass over the tree.
 *
 * Two things are then worth saying out loud:
 * - a segment carrying more than its pipe class is rated for (`maxFlowLph` in
 *   components.ts), and
 * - a system asking the tap for more than the yard's supply can give.
 *
 * Units follow types.ts: device and pipe flow in liters/hour (Lph), supply in
 * liters/minute (Lpm) — 1 Lpm = 60 Lph. Pure and framework-free — no DOM, no
 * `Math.random`.
 */
import type { DripPartRef, DripSystem } from './components';
import { PIPE_CLASSES } from './components';
import type { Yard } from './types';

/** Liters/hour in one liter/minute — the only unit bridge in this module. */
export const LPH_PER_LPM = 60;

/** Something the system is being asked to carry that it should not be. */
export type FlowViolation =
	| {
			kind: 'segment-capacity';
			segmentId: string;
			/** What the rollup says this segment carries, Lph. */
			flowLph: number;
			/** What its pipe class is rated for, Lph. */
			limitLph: number;
	  }
	| {
			kind: 'supply';
			/** What the whole system asks the tap for, Lpm. */
			totalLpm: number;
			/** What the yard's tap can give, Lpm. */
			supplyLpm: number;
	  };

/** The rollup: every segment's accumulated flow, plus whatever it breaks. */
export interface FlowReport {
	/** Segment id → accumulated flow, liters/hour. Every segment appears, even at zero. */
	segmentFlows: Record<string, number>;
	violations: FlowViolation[];
}

const refKey = (ref: DripPartRef): string => `${ref.kind}:${ref.id}`;

/**
 * Roll device flow up the tree and check it against the pipe classes and the
 * yard's supply.
 *
 * Violations come back in a stable order: segment capacity in `system.segments`
 * order, then the single supply violation if there is one.
 */
export function checkFlows(system: DripSystem, yard: Yard): FlowReport {
	const parentOf = new Map<string, DripPartRef>();
	for (const e of system.edges) parentOf.set(refKey(e.child), e.parent);

	const segmentFlows: Record<string, number> = {};
	for (const s of system.segments) segmentFlows[s.id] = 0;

	// Each device pushes its discharge up every part between it and the kit.
	// The hop budget is the tree's own size: a well-formed chain reaches the kit
	// well inside it, and a malformed one stops instead of spinning.
	const maxHops = system.edges.length + 1;
	for (const device of system.devices) {
		let at = parentOf.get(refKey({ kind: 'device', id: device.id }));
		for (let hops = 0; at && hops < maxHops; hops++) {
			if (at.kind === 'kit') break;
			if (at.kind === 'segment' && at.id in segmentFlows) {
				segmentFlows[at.id] += device.flowLph;
			}
			at = parentOf.get(refKey(at));
		}
	}

	const violations: FlowViolation[] = [];
	for (const segment of system.segments) {
		const flowLph = segmentFlows[segment.id];
		const limitLph = PIPE_CLASSES[segment.class].maxFlowLph;
		if (flowLph > limitLph) {
			violations.push({ kind: 'segment-capacity', segmentId: segment.id, flowLph, limitLph });
		}
	}

	const totalLpm = system.devices.reduce((sum, d) => sum + d.flowLph, 0) / LPH_PER_LPM;
	if (totalLpm > yard.supplyLpm) {
		violations.push({ kind: 'supply', totalLpm, supplyLpm: yard.supplyLpm });
	}

	return { segmentFlows, violations };
}
