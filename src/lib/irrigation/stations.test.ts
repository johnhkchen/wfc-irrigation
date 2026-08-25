import { describe, expect, it } from 'vitest';
import { buildStations, stationCount } from './stations';
import type { Station } from './stations';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { IrrigationPlan } from './types';

/** The sample yard's tap: what T-003-01 says this house can safely give. */
const CAPACITY_LPM = 30;

const LPH_PER_LPM = 60;

const plan: IrrigationPlan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);

const forZone = (zoneId: string): Station[] => stations.filter((s) => s.zoneId === zoneId);

/** What each zone asks for, computed from the plan rather than typed in. */
const zoneFlows = new Map<string, number>();
for (const layout of plan.sprinklers) {
	zoneFlows.set(
		layout.zoneId,
		layout.heads.reduce((sum, h) => sum + h.flowLpm, 0)
	);
}
for (const net of plan.dripNets) {
	const emitters = net.cells.filter((c) => c.emitter).length;
	zoneFlows.set(net.zoneId, (emitters * net.emitterLph) / LPH_PER_LPM);
}

const cellKey = (c: { col: number; row: number }) => `${c.col},${c.row}`;

describe('buildStations', () => {
	it('splits the front lawn into as many stations as the tap forces', () => {
		const flow = zoneFlows.get('z-front')!;
		expect(flow).toBeGreaterThan(70);
		expect(flow).toBeLessThan(72);
		// The rule, not the number: sum the flow, divide by capacity, round up.
		expect(forZone('z-front')).toHaveLength(Math.ceil(flow / CAPACITY_LPM));
		expect(forZone('z-front')).toHaveLength(3);
	});

	it('gives every zone ceil(zone flow / capacity) stations', () => {
		for (const [zoneId, flow] of zoneFlows) {
			expect(forZone(zoneId).length, zoneId).toBe(stationCount(flow, CAPACITY_LPM));
		}
	});

	it('puts each drip zone on a single station', () => {
		expect(forZone('z-bed')).toHaveLength(1);
		expect(forZone('z-trees')).toHaveLength(1);
	});

	it('keeps every station within capacity', () => {
		expect(stations.length).toBeGreaterThan(0);
		for (const s of stations) {
			expect(s.flowLpm, s.id).toBeLessThanOrEqual(CAPACITY_LPM + 1e-6);
		}
	});

	it('never merges zones onto one station', () => {
		const zoneIds = new Set(stations.map((s) => s.zoneId));
		expect(zoneIds).toEqual(new Set([...zoneFlows.keys()]));
		for (const s of stations) expect(s.id.startsWith(`${s.zoneId}-s`)).toBe(true);
	});

	it('numbers stations west-to-east within a zone', () => {
		for (const zoneId of zoneFlows.keys()) {
			const ids = forZone(zoneId).map((s) => s.id);
			expect(ids).toEqual(ids.map((_, i) => `${zoneId}-s${i + 1}`));
		}
	});

	it('partitions a sprinkler zone: every head once, on exactly one station', () => {
		for (const layout of plan.sprinklers) {
			const assigned = forZone(layout.zoneId).flatMap((s) => s.headIds ?? []);
			expect(new Set(assigned).size, layout.zoneId).toBe(assigned.length);
			expect(new Set(assigned)).toEqual(new Set(layout.heads.map((h) => h.id)));
		}
	});

	it('partitions a drip zone: every pipe cell once, on exactly one station', () => {
		for (const net of plan.dripNets) {
			const assigned = forZone(net.zoneId).flatMap((s) => (s.emitterCells ?? []).map(cellKey));
			expect(new Set(assigned).size, net.zoneId).toBe(assigned.length);
			expect(new Set(assigned)).toEqual(new Set(net.cells.map(cellKey)));
		}
	});

	it("adds up to the zone's flow", () => {
		for (const [zoneId, flow] of zoneFlows) {
			const sum = forZone(zoneId).reduce((acc, s) => acc + s.flowLpm, 0);
			expect(sum, zoneId).toBeCloseTo(flow, 6);
		}
	});

	it('is deterministic for a given seed', () => {
		const a = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 7);
		const b = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 7);
		expect(a).toEqual(b);
	});

	it('refuses a capacity that cannot run anything', () => {
		expect(() => buildStations(plan.sprinklers, plan.dripNets, 0)).toThrow(/positive/);
	});
});
