import { describe, expect, it } from 'vitest';
import { LPH_PER_LPM, checkFlows } from './hydraulic-flow';
import type { DripSystem, PlacedDevice } from './components';
import { PIPE_CLASSES, controlZoneKit } from './components';
import { KIT_NODE_ID, materialize } from './materialize';
import { E, N, S, W } from './types';
import type { DripCell, DripNetwork, Hydrozone, Yard } from './types';
import { rectRing } from './geometry';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

// ---------------------------------------------------------------------------
// The hand-built network from materialize.test.ts: a spine running east from
// the source, with one branch dropping south off the middle of it. Two dead
// ends, both emitters — one inside the tree well (a 30 Lph bubbler), one bare
// (a 4 Lph point emitter on a ¼″ stub).
//
//   (0,0)─(1,0)─(2,0)─(3,0)─(4,0)      cellM 0.5, source at (0,0)
//                 │             │
//               (2,1)         (4,1)
//                 │             │
//               (2,2)─(3,2)*  (4,2)*   * = emitter
// ---------------------------------------------------------------------------

const cell = (col: number, row: number, band: number, connections: number, emitter = false) =>
	({ col, row, band, connections, emitter }) satisfies DripCell;

const net: DripNetwork = {
	zoneId: 'z-hand',
	grid: { origin: [0, 0], cellM: 0.5, cols: 5, rows: 3 },
	source: { col: 0, row: 0 },
	cells: [
		cell(0, 0, 0, E),
		cell(1, 0, 1, W | E),
		cell(2, 0, 2, W | E | S),
		cell(3, 0, 3, W | E),
		cell(4, 0, 4, W | S),
		cell(4, 1, 5, N | S),
		cell(4, 2, 6, N, true),
		cell(2, 1, 3, N | S),
		cell(2, 2, 4, N | E),
		cell(3, 2, 5, W, true)
	],
	emitterLph: 4,
	tubingM: 4.5,
	fittings: { elbows: 2, tees: 1, crosses: 0 },
	attempts: 1,
	notes: []
};

// The only plot is a tree well sitting on cell (4,2)'s center, [2.25, 1.25].
const handYard: Yard = {
	id: 'y-hand',
	name: 'Hand yard',
	size: [2.5, 1.5],
	plots: [
		{ id: 'p-tree', name: 'Tree well', kind: 'tree-well', ring: rectRing(2.05, 1.05, 0.4, 0.4) }
	],
	poc: [0.25, 0.25],
	supplyLpm: 20,
	soil: 'loam'
};

const handZone: Hydrozone = {
	id: 'z-hand',
	name: 'Hand zone',
	method: 'drip',
	plotIds: ['p-tree'],
	regimen: { minutes: 30, runsPerWeek: 3 }
};

// ---------------------------------------------------------------------------
// An overloaded stub: one ¼″ feeder carrying twice what its class is rated for.
// ---------------------------------------------------------------------------

const FEEDER_LIMIT_LPH = PIPE_CLASSES['feeder-6mm'].maxFlowLph;
const BUBBLER_LPH = 30;
/** Enough bubblers on one stub to ask it for exactly twice its rating. */
const OVERLOAD_COUNT = (FEEDER_LIMIT_LPH * 2) / BUBBLER_LPH;

function overloadedSystem(): DripSystem {
	const devices: PlacedDevice[] = Array.from({ length: OVERLOAD_COUNT }, (_, i) => ({
		id: `dev-${i + 1}`,
		kind: 'bubbler' as const,
		at: [1 + i * 0.1, 0] as [number, number],
		flowLph: BUBBLER_LPH
	}));
	return {
		zoneId: 'z-overload',
		kit: controlZoneKit('point-emitter'),
		segments: [{ id: 'seg-stub', class: 'feeder-6mm', from: [0, 0], to: [1, 0], lengthM: 1 }],
		fittings: [],
		bends: 0,
		devices,
		edges: [
			{ child: { kind: 'segment', id: 'seg-stub' }, parent: { kind: 'kit', id: KIT_NODE_ID } },
			...devices.map((d) => ({
				child: { kind: 'device' as const, id: d.id },
				parent: { kind: 'segment' as const, id: 'seg-stub' }
			}))
		],
		notes: []
	};
}

const OVERLOAD_TOTAL_LPH = FEEDER_LIMIT_LPH * 2;

const yardWithSupply = (supplyLpm: number): Yard => ({ ...handYard, supplyLpm });

describe('checkFlows', () => {
	it('rolls each device up every segment between it and the kit', () => {
		const system = materialize(net, handZone, handYard);
		const report = checkFlows(system, handYard);

		const bubbler = system.devices.find((d) => d.kind === 'bubbler')!;
		const emitter = system.devices.find((d) => d.kind === 'emitter-pc')!;
		expect(bubbler.flowLph).toBe(30);
		expect(emitter.flowLph).toBe(4);

		// The segment leaving the kit carries the whole zone; each branch carries
		// exactly its own leaf; the ¼″ stub carries just its emitter.
		const parentOf = new Map(system.edges.map((e) => [`${e.child.kind}:${e.child.id}`, e.parent]));
		const trunk = system.segments.find((s) => parentOf.get(`segment:${s.id}`)!.kind === 'kit')!;
		const stub = system.segments.find((s) => s.class === 'feeder-6mm')!;

		expect(report.segmentFlows[trunk.id]).toBe(34);
		expect(report.segmentFlows[stub.id]).toBe(4);

		// Exact equality on every entry: trunk 34, the bubbler's branch 30 the
		// whole way down, the emitter's branch 4 the whole way down.
		const bubblerPath = pathSegments(system, bubbler.id);
		const emitterPath = pathSegments(system, emitter.id);
		const expected: Record<string, number> = { [trunk.id]: 34 };
		for (const id of bubblerPath) if (id !== trunk.id) expected[id] = 30;
		for (const id of emitterPath) if (id !== trunk.id) expected[id] = 4;
		expect(report.segmentFlows).toEqual(expected);
		expect(Object.keys(report.segmentFlows).sort()).toEqual(
			system.segments.map((s) => s.id).sort()
		);

		expect(report.violations).toEqual([]);
	});

	it('flags a segment asked for more than its class is rated for', () => {
		const system = overloadedSystem();
		const report = checkFlows(system, yardWithSupply(100));

		expect(report.segmentFlows).toEqual({ 'seg-stub': OVERLOAD_TOTAL_LPH });
		expect(report.violations).toEqual([
			{
				kind: 'segment-capacity',
				segmentId: 'seg-stub',
				flowLph: OVERLOAD_TOTAL_LPH,
				limitLph: FEEDER_LIMIT_LPH
			}
		]);
	});

	it('flags a system that asks the tap for more than it can give', () => {
		const system = overloadedSystem();
		const totalLpm = OVERLOAD_TOTAL_LPH / LPH_PER_LPM;
		const supplyLpm = totalLpm / 2;
		const report = checkFlows(system, yardWithSupply(supplyLpm));

		expect(report.violations).toContainEqual({ kind: 'supply', totalLpm, supplyLpm });
		expect(report.violations.filter((v) => v.kind === 'supply')).toHaveLength(1);

		// Headroom is not a violation: the same system against a big enough tap.
		const roomy = checkFlows(system, yardWithSupply(totalLpm * 2));
		expect(roomy.violations.filter((v) => v.kind === 'supply')).toEqual([]);
	});
});

describe('checkFlows over the sample yard', () => {
	it('leaves the fence bed well inside its 30 Lpm supply', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const bedNet = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
		const bedZone = sampleZones.find((z) => z.id === 'z-bed')!;
		const system = materialize(bedNet, bedZone, sampleYard);

		const report = checkFlows(system, sampleYard);
		expect(report.violations).toEqual([]);

		const totalLpm = system.devices.reduce((sum, d) => sum + d.flowLph, 0) / LPH_PER_LPM;
		expect(totalLpm).toBeLessThan(sampleYard.supplyLpm);
	});
});

/** Segment ids on a device's path back to the kit, nearest device first. */
function pathSegments(system: DripSystem, deviceId: string): string[] {
	const parentOf = new Map(system.edges.map((e) => [`${e.child.kind}:${e.child.id}`, e.parent]));
	const ids: string[] = [];
	let at = parentOf.get(`device:${deviceId}`);
	while (at && at.kind !== 'kit') {
		if (at.kind === 'segment') ids.push(at.id);
		at = parentOf.get(`${at.kind}:${at.id}`);
	}
	return ids;
}
