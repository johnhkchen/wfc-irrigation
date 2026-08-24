import { describe, expect, it } from 'vitest';
import type { SupplyMeasurement, Yard } from './types';
import { METER_SAFE_FLOW_LPM, deriveCapacity, effectiveSupplyLpm } from './supply';
import { sampleYard } from './fixtures/sample-yard';

const measure = (over: Partial<SupplyMeasurement> = {}): SupplyMeasurement => ({
	staticKPa: 483,
	meterSizeMm: 15,
	serviceLine: { diameterMm: 25.4, material: 'poly', lengthM: 30 },
	...over
});

describe('deriveCapacity', () => {
	it("matches Hunter's worked example: 5/8″ meter, 1″ poly service, 70 psi static", () => {
		// irrigation-numbers.md §Water supply: "5/8″ meter + 1″ service + 70 psi
		// static → 13 GPM at 50 psi working" — 49.2 Lpm at 345 kPa.
		const cap = deriveCapacity(measure());
		expect(cap.maxFlowLpm).toBeGreaterThanOrEqual(44.3);
		expect(cap.maxFlowLpm).toBeLessThanOrEqual(54.1);
		expect(cap.workingKPa).toBeGreaterThanOrEqual(310.5);
		expect(cap.workingKPa).toBeLessThanOrEqual(379.5);
	});

	it('lets the meter bind when the service line is generous', () => {
		// 32 mm poly passes ~72 Lpm at 1.5 m/s, so 75% of the 15 mm meter's
		// 75 Lpm is what runs out first.
		const cap = deriveCapacity(
			measure({ serviceLine: { diameterMm: 32, material: 'poly', lengthM: 30 } })
		);
		expect(cap.maxFlowLpm).toBeCloseTo(56.25, 1);
		expect(cap.maxFlowLpm).toBeCloseTo(METER_SAFE_FLOW_LPM[15] * 0.75, 6);
		expect(cap.notes[0]).toContain('meter is the bottleneck');
	});

	it('lets the service line bind when the meter is generous', () => {
		// The 25 mm meter alone would allow 127.5 Lpm; 20 mm of pipe at
		// 1.5 m/s allows 28.3.
		const cap = deriveCapacity(
			measure({
				meterSizeMm: 25,
				serviceLine: { diameterMm: 20, material: 'poly', lengthM: 30 }
			})
		);
		expect(METER_SAFE_FLOW_LPM[25] * 0.75).toBeCloseTo(127.5, 6);
		expect(cap.maxFlowLpm).toBeCloseTo(28.3, 1);
		expect(cap.notes[0]).toContain('service line is the bottleneck');
	});

	it('takes the 10% meter reserve and the 10% cushion even with no pipe to lose', () => {
		const cap = deriveCapacity(
			measure({ serviceLine: { diameterMm: 25.4, material: 'poly', lengthM: 0 } })
		);
		expect(cap.workingKPa).toBeCloseTo(0.8 * 483, 6);
	});

	it('names the meter reserve and the cushion in plain voice', () => {
		const notes = deriveCapacity(measure()).notes.join(' ');
		expect(notes).toContain('meter itself eats');
		expect(notes).toContain('design cushion');
	});

	it('loses more pressure down thinner pipe and longer runs', () => {
		const short = deriveCapacity(
			measure({ serviceLine: { diameterMm: 25.4, material: 'poly', lengthM: 10 } })
		);
		const long = deriveCapacity(
			measure({ serviceLine: { diameterMm: 25.4, material: 'poly', lengthM: 60 } })
		);
		expect(long.workingKPa).toBeLessThan(short.workingKPa);
		// Same bore, same flow: smoother PVC (C=150) keeps more pressure than poly.
		const pvc = deriveCapacity(
			measure({ serviceLine: { diameterMm: 25.4, material: 'pvc', lengthM: 30 } })
		);
		const poly = deriveCapacity(measure());
		expect(pvc.workingKPa).toBeGreaterThan(poly.workingKPa);
		expect(pvc.maxFlowLpm).toBeCloseTo(poly.maxFlowLpm, 6);
	});

	it('is deterministic — same measurement, same numbers', () => {
		const a = deriveCapacity(measure());
		const b = deriveCapacity(measure());
		expect(a).toEqual(b);
	});
});

describe('effectiveSupplyLpm', () => {
	it('falls back to the hand-entered supplyLpm when nothing was measured', () => {
		expect(sampleYard.supply).toBeUndefined();
		expect(effectiveSupplyLpm(sampleYard)).toBe(sampleYard.supplyLpm);
	});

	it('uses the derived capacity when a measurement is present', () => {
		const supply = measure();
		const yard: Yard = { ...sampleYard, supply };
		expect(effectiveSupplyLpm(yard)).toBe(deriveCapacity(supply).maxFlowLpm);
		expect(effectiveSupplyLpm(yard)).not.toBe(yard.supplyLpm);
	});
});
