import { describe, expect, it } from 'vitest';
import {
	CONTROLLER_SIZES,
	electricalBom,
	planElectrical,
	wireGauge,
	MAX_18_AWG_M,
	WIRE_SLACK_M
} from './electrical';
import { buildStations } from './stations';
import { buildPlan } from './plan';
import { trenchPathM, valveBoxOf } from './manifold';
import { dist } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

/** The sample yard's tap: what T-003-01 says this house can safely give. */
const CAPACITY_LPM = 30;

const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);
const manifold = plan.manifold;
const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard, {
	manifold
});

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

	it('puts every valve in the box the manifold dug for it', () => {
		for (const run of electrical.wireRuns) {
			const box = valveBoxOf(manifold, run.stationId)!;
			expect(box, run.stationId).not.toBeNull();
			expect(run.valveAt, run.stationId).toEqual(box.at);
		}
		// A drip valve is in a box beside the tap like any other, NOT out at its
		// network's source cell where it used to be measured from.
		const net = plan.dripNets[0];
		const station = stations.find((s) => s.zoneId === net.zoneId)!;
		const drip = electrical.wireRuns.find((r) => r.stationId === station.id)!;
		const { origin, cellM } = net.grid;
		const sourceAt: [number, number] = [
			origin[0] + (net.source.col + 0.5) * cellM,
			origin[1] + (net.source.row + 0.5) * cellM
		];
		expect(dist(drip.valveAt, sourceAt)).toBeGreaterThan(0);
	});

	it('measures wire along the trench, not across the lawn', () => {
		expect(electrical.wireRuns.length).toBeGreaterThan(0);
		let longerThanTheCrow = 0;
		for (const run of electrical.wireRuns) {
			// THE RULE: the routed mainline path from the tap to this valve's box,
			// plus the slack for the splice. Nothing here is a straight line.
			expect(run.trenchM, run.stationId).toBeCloseTo(trenchPathM(manifold, run.stationId), 9);
			expect(run.lengthM, run.stationId).toBeCloseTo(run.trenchM + WIRE_SLACK_M, 9);

			// A trench is never shorter than the crow flies, and on a real yard it
			// is usually longer — the pipe has to go around things.
			const crow = dist(sampleYard.poc, run.valveAt);
			expect(run.trenchM, run.stationId).toBeGreaterThanOrEqual(crow - 1e-9);
			if (run.trenchM > crow + 1e-9) longerThanTheCrow++;
		}
		expect(longerThanTheCrow).toBeGreaterThan(0);
	});

	it('places the manifold itself when a caller has not got one', () => {
		const onItsOwn = planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard);
		// No caller ever gets crow-flies wire back by forgetting an argument.
		for (const run of onItsOwn.wireRuns) {
			expect(run.lengthM, run.stationId).toBeCloseTo(run.trenchM + WIRE_SLACK_M, 9);
			expect(run.trenchM, run.stationId).toBeGreaterThan(0);
		}
	});

	it('sizes the transformer against how many valves open at once', () => {
		const at = (concurrency: number) =>
			planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard, {
				concurrency,
				manifold
			}).transformerOk;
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
