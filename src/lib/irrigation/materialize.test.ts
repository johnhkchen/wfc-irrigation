import { describe, expect, it } from 'vitest';
import { FACING_NOTE, KIT_NODE_ID, materialize } from './materialize';
import { MIN_JUNCTION_SPACING_M, junctionsOf } from './repair';
import type { DripPartRef, DripSystem, SourceSpec } from './components';
import { POINT_EMITTER_REGULATOR_KPA } from './components';
import { E, N, S, W } from './types';
import type { DripCell, DripNetwork, Hydrozone, Yard } from './types';
import { rectRing } from './geometry';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

// ---------------------------------------------------------------------------
// A hand-built network: a spine running east from the source, with one branch
// dropping south off the middle of it. Two dead ends, both emitters.
//
//   (0,0)─(1,0)─(2,0)─(3,0)─(4,0)      cellM 0.5, source at (0,0)
//                 │             │      9 cell-to-cell edges = 4.5 m of tubing
//               (2,1)         (4,1)
//                 │             │
//               (2,2)─(3,2)*  (4,2)*   * = emitter
// ---------------------------------------------------------------------------

const cell = (col: number, row: number, band: number, connections: number, emitter = false) =>
	({ col, row, band, connections, emitter }) satisfies DripCell;

const cells: DripCell[] = [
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
];

const net: DripNetwork = {
	zoneId: 'z-hand',
	grid: { origin: [0, 0], cellM: 0.5, cols: 5, rows: 3 },
	source: { col: 0, row: 0 },
	cells,
	emitterLph: 4,
	tubingM: 4.5,
	fittings: { elbows: 2, tees: 1, crosses: 0 },
	attempts: 1,
	notes: []
};

// The only plot is a tree well sitting on cell (4,2)'s center, [2.25, 1.25].
const yard: Yard = {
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

const zone: Hydrozone = {
	id: 'z-hand',
	name: 'Hand zone',
	method: 'drip',
	plotIds: ['p-tree'],
	regimen: { minutes: 30, runsPerWeek: 3 }
};

const sourceFacing = (facingDeg: number): SourceSpec => ({
	at: [0.25, 0.25],
	facingDeg,
	staticKPa: 300,
	maxFlowLpm: 20
});

/** Walk `parent` refs from a part up to the kit; returns false if it never gets there. */
function reachesKit(system: DripSystem, start: DripPartRef): boolean {
	const parentOf = new Map<string, DripPartRef>();
	for (const e of system.edges) parentOf.set(`${e.child.kind}:${e.child.id}`, e.parent);
	let at = start;
	for (let hops = 0; hops <= system.edges.length; hops++) {
		if (at.kind === 'kit') return at.id === KIT_NODE_ID;
		const up = parentOf.get(`${at.kind}:${at.id}`);
		if (!up) return false;
		at = up;
	}
	return false; // a cycle — the tree property is broken
}

/** Geometry only: what the parts are and where, ignoring notes. */
const shapeOf = (s: DripSystem) => ({
	segments: s.segments,
	fittings: s.fittings,
	bends: s.bends,
	devices: s.devices,
	edges: s.edges
});

describe('materialize', () => {
	it('collapses straight runs into segments, fittings, and devices', () => {
		const system = materialize(net, zone, yard, sourceFacing(0));

		const laterals = system.segments.filter((s) => s.class === 'lateral-13mm');
		const feeders = system.segments.filter((s) => s.class === 'feeder-6mm');
		expect(laterals).toHaveLength(5);
		expect(feeders).toHaveLength(1);
		expect(feeders[0].lengthM).toBeCloseTo(0.3, 12);
		expect(system.segments).toHaveLength(6);

		// One tee where the branch leaves the spine. Both corners are isolated
		// turns in 13 mm poly, so the tubing sweeps them and buys nothing.
		expect(system.fittings.filter((f) => f.kind === 'tee')).toHaveLength(1);
		expect(system.fittings.filter((f) => f.kind === 'elbow')).toHaveLength(0);
		expect(system.fittings).toHaveLength(1);
		expect(system.bends).toBe(2);
		expect(system.fittings.find((f) => f.kind === 'tee')!.at).toEqual([1.25, 0.25]);

		// The emitter inside the tree well is a bubbler; the bare one a point emitter.
		const bubblers = system.devices.filter((d) => d.kind === 'bubbler');
		const points = system.devices.filter((d) => d.kind === 'emitter-pc');
		expect(bubblers).toHaveLength(1);
		expect(points).toHaveLength(1);
		expect(system.devices).toHaveLength(2);
		expect(bubblers[0].flowLph).toBe(30);
		expect(bubblers[0].at).toEqual([2.25, 1.25]); // on the line, no stub
		expect(points[0].flowLph).toBe(net.emitterLph);

		// One kit, and it is the point-emitter one (no tape in this zone).
		expect(system.kit.regulatorKPa).toBe(POINT_EMITTER_REGULATOR_KPA);
		expect(system.kit.style).toBe('point-emitter');
		expect(system.edges.filter((e) => e.parent.kind === 'kit').map((e) => e.parent.id)).toEqual([
			KIT_NODE_ID
		]);

		// Every meter of solved tubing is accounted for by a lateral.
		const laid = laterals.reduce((sum, s) => sum + s.lengthM, 0);
		expect(Math.abs(laid - net.tubingM)).toBeLessThan(1e-6);

		// Every device walks back to the valve.
		for (const d of system.devices) {
			expect(reachesKit(system, { kind: 'device', id: d.id }), d.id).toBe(true);
		}
	});

	it('notes a supply line that leaves the tap against its facing, without moving it', () => {
		const east = materialize(net, zone, yard, sourceFacing(0));
		const west = materialize(net, zone, yard, sourceFacing(180));
		const none = materialize(net, zone, yard);

		// The first segment runs east, so an east-facing tap is fine.
		expect(east.notes).not.toContain(FACING_NOTE);
		expect(none.notes).not.toContain(FACING_NOTE);
		expect(west.notes).toContain(FACING_NOTE);

		// The violating layout is noted, never altered.
		expect(shapeOf(west)).toEqual(shapeOf(east));
	});
});

describe('materialize over the sample yard', () => {
	it('materializes every planned drip net', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		expect(plan.dripNets.length).toBeGreaterThan(0);

		for (const dripNet of plan.dripNets) {
			const dripZone = sampleZones.find((z) => z.id === dripNet.zoneId)!;
			const system = materialize(dripNet, dripZone, sampleYard);

			const laid = system.segments
				.filter((s) => s.class === 'lateral-13mm')
				.reduce((sum, s) => sum + s.lengthM, 0);
			// Taut, not rectilinear (T-015-03): what is laid is the pulled-taut
			// length of every run, which is never more than the grid's own
			// cell-to-cell count and is less wherever a staircase collapsed.
			//
			// Plus the junction nudge (T-023-02, repair.ts): where the raster left
			// two junctions inside a spade's width of each other, materialization
			// slides the deeper one a few centimeters further along its pipe so
			// both can be dug out and repaired. That moves real meters — a fitting
			// that is not where the raster put it is fed by pipe that is not the
			// length the raster measured — and it is bounded by the spacing
			// itself, one nudge per junction and never more than
			// MIN_JUNCTION_SPACING_M of pipe apiece.
			const nudgeM = MIN_JUNCTION_SPACING_M * junctionsOf(system).length;
			expect(laid, `${dripNet.zoneId} tubing`).toBeGreaterThan(0);
			expect(laid, `${dripNet.zoneId} tubing`).toBeLessThanOrEqual(dripNet.tubingM + nudgeM + 1e-6);
			expect(laid, `${dripNet.zoneId} tubing`).toBeGreaterThanOrEqual(
				(dripNet.tautM ?? dripNet.tubingM) - nudgeM - 1e-6
			);
			// And it is a NUDGE: without any junctions to space there is nothing
			// to move, and then the two numbers are still exactly equal.
			if (junctionsOf(system).length < 2)
				expect(laid, `${dripNet.zoneId} tubing`).toBeCloseTo(dripNet.tautM ?? dripNet.tubingM, 6);

			expect(system.devices.length, `${dripNet.zoneId} devices`).toBeGreaterThan(0);
			for (const d of system.devices) {
				expect(reachesKit(system, { kind: 'device', id: d.id }), `${dripNet.zoneId} ${d.id}`).toBe(
					true
				);
			}
		}
	});
});
