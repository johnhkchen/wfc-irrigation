import { describe, expect, it } from 'vitest';
import {
	CONTROLLER_SIZES,
	electricalBom,
	planElectrical,
	wireGauge,
	MAX_18_AWG_M
} from './electrical';
import { buildStations } from './stations';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

/** The sample yard's tap: what T-003-01 says this house can safely give. */
const CAPACITY_LPM = 30;

const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);
const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard);

describe('planElectrical', () => {
	it('buys the smallest timer with a slot for every station', () => {
		expect(stations.length).toBeGreaterThan(0);
		expect(CONTROLLER_SIZES).toContain(electrical.controllerStations);
		expect(electrical.controllerStations).toBeGreaterThanOrEqual(stations.length);
		// The rule, not the number: nothing smaller in the catalog would fit.
		const smaller = CONTROLLER_SIZES.filter((s) => s < electrical.controllerStations);
		for (const size of smaller) expect(size).toBeLessThan(stations.length);
	});

	it('runs one wire to one valve per station', () => {
		expect(electrical.solenoids).toBe(stations.length);
		expect(electrical.wireRuns).toHaveLength(stations.length);
		const wired = electrical.wireRuns.map((r) => r.stationId).sort();
		expect(wired).toEqual(stations.map((s) => s.id).sort());
	});

	it('keeps every run inside what 18 AWG carries', () => {
		for (const run of electrical.wireRuns) {
			expect(run.lengthM, run.stationId).toBeGreaterThan(0);
			expect(run.lengthM, run.stationId).toBeLessThanOrEqual(MAX_18_AWG_M);
			expect(run.gauge, run.stationId).toBe('18 AWG');
		}
	});

	it('puts a drip station’s valve at its network source cell', () => {
		const net = plan.dripNets[0];
		const station = stations.find((s) => s.zoneId === net.zoneId)!;
		const run = electrical.wireRuns.find((r) => r.stationId === station.id)!;
		const { origin, cellM } = net.grid;
		expect(run.valveAt[0]).toBeCloseTo(origin[0] + (net.source.col + 0.5) * cellM, 9);
		expect(run.valveAt[1]).toBeCloseTo(origin[1] + (net.source.row + 0.5) * cellM, 9);
	});

	it('sizes the transformer against how many valves open at once', () => {
		const at = (concurrency: number) =>
			planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard, { concurrency })
				.transformerOk;
		expect(at(1)).toBe(true);
		expect(at(2)).toBe(true);
		expect(at(3)).toBe(false);
	});
});

describe('wireGauge', () => {
	it('switches to thicker wire past the 240 m one-way limit', () => {
		expect(wireGauge(240)).toBe('18 AWG');
		expect(wireGauge(241)).toBe('16 AWG');
	});
});

describe('electricalBom', () => {
	const bom = electricalBom(electrical);

	it('lists one timer, named by its size', () => {
		const timers = bom.filter((l) => l.item.includes('timer'));
		expect(timers).toHaveLength(1);
		expect(timers[0].quantity).toBe(1);
		expect(timers[0].item).toContain(String(electrical.controllerStations));
	});

	it('lists one solenoid per station', () => {
		const solenoids = bom.filter((l) => l.item === 'valve solenoid');
		expect(solenoids).toHaveLength(1);
		expect(solenoids[0].quantity).toBe(stations.length);
	});

	it('lists wire by the meter, one line per gauge used', () => {
		const gauges = new Set(electrical.wireRuns.map((r) => r.gauge));
		expect(gauges.size).toBeGreaterThan(0);
		for (const gauge of gauges) {
			const line = bom.find((l) => l.item === `${gauge} wire`)!;
			expect(line, gauge).toBeDefined();
			expect(line.unit).toBe('m');
			const laid = electrical.wireRuns
				.filter((r) => r.gauge === gauge)
				.reduce((sum, r) => sum + r.lengthM, 0);
			expect(line.quantity).toBe(Math.ceil(laid));
			expect(line.quantity).toBeGreaterThan(0);
		}
	});
});
