import { describe, expect, it } from 'vitest';
import { buildPlan } from './plan';
import { buildDripInput, validateNetwork } from './wfc';
import { materialize } from './materialize';
import { buildStations } from './stations';
import { TAPE_SPEC } from './components';
import { ringArea } from './geometry';
import { emitterFlowLph } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

describe('buildPlan', () => {
	it('plans the whole sample yard end to end', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });

		// Two sprinkler zones, two drip zones — all produce layouts.
		expect(plan.sprinklers.map((s) => s.zoneId).sort()).toEqual(['z-back', 'z-front']);
		expect(plan.dripNets.map((d) => d.zoneId).sort()).toEqual(['z-bed', 'z-trees']);
		expect(plan.sprinklers.every((s) => s.heads.length > 0)).toBe(true);

		// Drip networks re-validate from first principles against freshly built inputs.
		for (const net of plan.dripNets) {
			const zone = sampleZones.find((z) => z.id === net.zoneId)!;
			const input = buildDripInput(zone, sampleYard, { seed: 7 });
			expect(validateNetwork(net, input)).toEqual([]);
		}

		// The report covers every zone with finite stats.
		expect(plan.report.zones.map((z) => z.zoneId).sort()).toEqual(
			sampleZones.map((z) => z.id).sort()
		);
		for (const zs of plan.report.zones) {
			expect(Number.isFinite(zs.avgMm), `${zs.zoneId} avgMm`).toBe(true);
			expect(zs.litersPerWeek).toBeGreaterThan(0);
			expect(zs.duLq).toBeGreaterThanOrEqual(0);
			expect(zs.duLq).toBeLessThanOrEqual(1.0001);
		}

		// The heatmap has water where the lawns are and NaN on the driveway.
		const g = plan.report.grid;
		const at = (x: number, y: number) =>
			g.mmPerWeek[Math.floor(y / g.cellM) * g.cols + Math.floor(x / g.cellM)];
		expect(at(8, 3)).toBeGreaterThan(0); // mid front lawn
		expect(Number.isNaN(at(24.5, 2))).toBe(true); // driveway
	});
});

/**
 * T-005-03. The fence bed became a raised bed and the app started reporting it
 * as unwatered — 9 L/week, 0.1 Lpm, "1 dripper on the pipe" — because the only
 * emitter the analysis path could see was the one supply cell the solver was
 * asked for. This pins the whole chain: solver -> analysis -> valves -> parts.
 */
describe('the fence bed reaches the water report (T-005-03)', () => {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });
	const zone = sampleZones.find((z) => z.id === 'z-bed')!;
	const bed = sampleYard.plots.find((p) => p.id === 'fence-bed')!;
	const net = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
	const emitters = net.cells.filter((c) => c.emitter);
	const stats = plan.report.zones.find((z) => z.zoneId === 'z-bed')!;

	/** The default regimen the bug was reported against: 45 min, 3 times a week. */
	const hoursPerWeek = (zone.regimen.minutes / 60) * zone.regimen.runsPerWeek;

	it('waters the bed with the whole dripline, not one dripper', () => {
		expect(zone.regimen).toEqual({ minutes: 45, runsPerWeek: 3 });
		expect(hoursPerWeek).toBeCloseTo(2.25, 9);
		expect(emitters.length).toBeGreaterThan(100);
		for (const cell of emitters) expect(emitterFlowLph(net, cell)).toBe(TAPE_SPEC.emitterLph);
	});

	it('adds those emitters up in the zone stats', () => {
		// The bug pinned this at 9 L/week — one 4 Lph emitter's worth.
		expect(stats.litersPerWeek).toBeGreaterThan(500);
		const analytic = emitters.length * TAPE_SPEC.emitterLph * hoursPerWeek;
		expect(stats.litersPerWeek).toBeGreaterThan(analytic * 0.85);
		expect(stats.litersPerWeek).toBeLessThan(analytic * 1.15);
		expect(stats.flowLpm).toBeCloseTo((emitters.length * TAPE_SPEC.emitterLph) / 60, 9);
		// Depth agrees with the volume over the bed's own ground.
		expect(stats.avgMm).toBeGreaterThan(0.5 * (stats.litersPerWeek / ringArea(bed.ring)));
		expect(stats.targetMmPerWeek).toBeCloseTo(15, 9);
	});

	it('paints the bed on the heatmap', () => {
		const g = plan.report.grid;
		const at = (x: number, y: number): number =>
			g.mmPerWeek[Math.floor(y / g.cellM) * g.cols + Math.floor(x / g.cellM)];
		// Down the middle of the bed, north to south — wet all the way.
		for (const y of [3, 7, 11, 15, 18]) expect(at(1.0, y), `bed at y=${y}`).toBeGreaterThan(1);
	});

	it("gives the bed's valves the flow they really carry", () => {
		const stations = buildStations(plan.sprinklers, plan.dripNets, sampleYard.supplyLpm);
		const bedStations = stations.filter((s) => s.zoneId === 'z-bed');
		const carried = bedStations.reduce((sum, s) => sum + s.flowLpm, 0);
		expect(carried).toBeCloseTo(stats.flowLpm, 6);
		expect(carried).toBeGreaterThan(1); // the bug read 0.1 Lpm
	});

	it('buys the bed dripline, at the same flow the report used', () => {
		const system = materialize(net, zone, sampleYard);
		const tape = system.devices.filter((d) => d.kind === 'inline-tape');
		expect(tape).toHaveLength(emitters.length);
		for (const d of tape) expect(d.flowLph).toBe(TAPE_SPEC.emitterLph);
		expect(system.kit.style).toBe('tape');
		const bought = tape.reduce((sum, d) => sum + d.flowLph, 0) / 60;
		expect(bought).toBeCloseTo(stats.flowLpm, 6);
	});
});
