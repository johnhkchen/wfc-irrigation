import { describe, expect, it } from 'vitest';
import {
	CONTROL_ZONE_KITS,
	CONTROL_ZONE_STAGE_ORDER,
	DEFAULT_FILTER_MESH,
	DEVICE_CATALOG,
	DEVICE_KINDS,
	FITTING_KINDS,
	FITTING_PORTS,
	PIPE_CLASSES,
	PIPE_CLASS_ORDER,
	POINT_EMITTER_REGULATOR_KPA,
	TAPE_EMITTER_SPACING_M,
	TAPE_REGULATOR_KPA,
	TAPE_SPEC,
	controlZoneKit,
	deviceSpec,
	pipeSpec
} from './components';
import type { DeviceKind, PipeClass } from './components';
import type { Hydrozone, Plot } from './types';
import { rectRing } from './geometry';
import { sampleYard } from './fixtures/sample-yard';
import { layoutSprinklerZone } from './heads';

describe('pipe catalog', () => {
	it('has a spec for every pipe class, with usable numbers', () => {
		expect(PIPE_CLASS_ORDER).toHaveLength(5);
		expect([...PIPE_CLASS_ORDER].sort()).toEqual((Object.keys(PIPE_CLASSES) as PipeClass[]).sort());
		for (const cls of PIPE_CLASS_ORDER) {
			const spec = pipeSpec(cls);
			expect(spec.innerDiameterMm, cls).toBeGreaterThan(0);
			expect(spec.maxFlowLph, cls).toBeGreaterThan(0);
			expect(spec.maxRunM, cls).toBeGreaterThan(0);
			expect(spec.hazenWilliamsC, cls).toBe(140);
		}
	});

	it('keeps the load-bearing caps: 60 m half-inch lateral, 150 m tape', () => {
		expect(pipeSpec('lateral-13mm').maxRunM).toBe(60);
		// The sprinkler lateral: ¾″ poly, Hunter's 13 GPM ≈ 49 Lpm chart cap, 90 m run.
		expect(pipeSpec('lateral-19mm').maxRunM).toBe(90);
		expect(pipeSpec('lateral-19mm').maxFlowLph / 60).toBeCloseTo(49, 0);
		expect(pipeSpec('drip-tape').maxRunM).toBe(150);
	});

	it('gets coarser as the class gets more upstream', () => {
		expect(pipeSpec('mainline').innerDiameterMm).toBeGreaterThan(
			pipeSpec('lateral-13mm').innerDiameterMm
		);
		expect(pipeSpec('lateral-13mm').innerDiameterMm).toBeGreaterThan(
			pipeSpec('feeder-6mm').innerDiameterMm
		);
		expect(pipeSpec('mainline').maxFlowLph).toBeGreaterThan(pipeSpec('lateral-13mm').maxFlowLph);
	});

	it("tape's flow cap is its full run of outlets at 0.3 m spacing", () => {
		const outlets = pipeSpec('drip-tape').maxRunM / TAPE_EMITTER_SPACING_M;
		const perOutlet = deviceSpec('inline-tape').flowLphAtPressure.find(
			(p) => p.kPa === TAPE_REGULATOR_KPA
		);
		expect(perOutlet?.lph).toBe(2.2);
		expect(outlets * (perOutlet?.lph ?? 0)).toBeCloseTo(pipeSpec('drip-tape').maxFlowLph, 6);
	});

	it('rejects an unknown pipe class', () => {
		expect(() => pipeSpec('garden-hose' as PipeClass)).toThrow(/unknown pipe class/);
	});
});

describe('fittings', () => {
	it('has a port count for every fitting kind', () => {
		expect(FITTING_KINDS).toHaveLength(8);
		expect([...FITTING_KINDS].sort()).toEqual(Object.keys(FITTING_PORTS).sort());
		for (const kind of FITTING_KINDS) expect(FITTING_PORTS[kind], kind).toBeGreaterThan(0);
	});

	it('counts ports the way the grid does: elbow 2, tee 3, cross 4, flush end 1', () => {
		expect(FITTING_PORTS.elbow).toBe(2);
		expect(FITTING_PORTS.tee).toBe(3);
		expect(FITTING_PORTS.cross).toBe(4);
		expect(FITTING_PORTS['flush-end']).toBe(1);
	});
});

describe('device catalog', () => {
	it('has a flow curve for every device kind', () => {
		expect(DEVICE_KINDS).toHaveLength(7);
		expect([...DEVICE_KINDS].sort()).toEqual((Object.keys(DEVICE_CATALOG) as DeviceKind[]).sort());
		for (const kind of DEVICE_KINDS) {
			const spec = deviceSpec(kind);
			expect(spec.flowLphAtPressure.length, kind).toBeGreaterThanOrEqual(2);
			expect(typeof spec.pressureCompensating, kind).toBe('boolean');
			for (const point of spec.flowLphAtPressure) {
				expect(point.kPa, kind).toBeGreaterThan(0);
				expect(point.lph, kind).toBeGreaterThan(0);
			}
		}
	});

	it('lists every curve in ascending pressure order', () => {
		for (const kind of DEVICE_KINDS) {
			const pressures = deviceSpec(kind).flowLphAtPressure.map((p) => p.kPa);
			expect(pressures, kind).toEqual([...pressures].sort((a, b) => a - b));
		}
	});

	it('holds pressure-compensating devices flat across their whole range', () => {
		const pc = DEVICE_KINDS.filter((k) => deviceSpec(k).pressureCompensating);
		expect(pc).toContain('emitter-pc');
		for (const kind of pc) {
			const curve = deviceSpec(kind).flowLphAtPressure;
			for (const point of curve) expect(point.lph, `${kind} @ ${point.kPa} kPa`).toBe(curve[0].lph);
		}
	});

	it('gives the PC emitter its flat 4 Lph over 100-350 kPa', () => {
		const curve = deviceSpec('emitter-pc').flowLphAtPressure;
		expect(curve[0].kPa).toBe(100);
		expect(curve[curve.length - 1].kPa).toBe(350);
		expect(curve.every((p) => p.lph === 4)).toBe(true);
	});

	it('makes every non-compensating device flow strictly more as pressure rises', () => {
		const nonPc = DEVICE_KINDS.filter((k) => !deviceSpec(k).pressureCompensating);
		expect(nonPc).toContain('emitter-basic');
		for (const kind of nonPc) {
			const curve = deviceSpec(kind).flowLphAtPressure;
			for (let i = 1; i < curve.length; i++) {
				expect(curve[i].lph, `${kind} @ ${curve[i].kPa} kPa`).toBeGreaterThan(curve[i - 1].lph);
			}
		}
	});

	it('puts the bubbler at 30 Lph and the tape outlet at 2.2 Lph nominal', () => {
		expect(deviceSpec('bubbler').flowLphAtPressure[0].lph).toBe(30);
		expect(deviceSpec('bubbler').pressureCompensating).toBe(true);
		expect(deviceSpec('inline-tape').flowLphAtPressure.map((p) => p.lph)).toContain(2.2);
	});

	it('keeps the tape curve inside its 4-15 psi working window', () => {
		const curve = deviceSpec('inline-tape').flowLphAtPressure;
		expect(curve[0].kPa).toBeGreaterThanOrEqual(28);
		expect(curve[curve.length - 1].kPa).toBeLessThanOrEqual(103);
	});

	it('rejects an unknown device kind', () => {
		expect(() => deviceSpec('sprinkler' as DeviceKind)).toThrow(/unknown device kind/);
	});
});

describe('control zone kits', () => {
	it('fixes the assembly order backflow -> valve -> filter -> regulator -> header', () => {
		expect(CONTROL_ZONE_STAGE_ORDER).toEqual([
			'backflow',
			'valve',
			'filter',
			'regulator',
			'header'
		]);
		for (const style of ['tape', 'point-emitter'] as const) {
			const stages = controlZoneKit(style).components.map((c) => c.stage);
			expect(stages, style).toEqual([...CONTROL_ZONE_STAGE_ORDER]);
		}
	});

	it('filters at 150 mesh in both kits, upstream of the regulator', () => {
		for (const style of ['tape', 'point-emitter'] as const) {
			const kit = controlZoneKit(style);
			expect(kit.filterMesh, style).toBe(DEFAULT_FILTER_MESH);
			const stages = kit.components.map((c) => c.stage);
			expect(stages.indexOf('filter'), style).toBeLessThan(stages.indexOf('regulator'));
			const filter = kit.components.find((c) => c.stage === 'filter');
			expect(filter).toEqual({ stage: 'filter', mesh: 150 });
		}
	});

	it('regulates tape to 55 kPa and point emitters to 170 kPa', () => {
		expect(controlZoneKit('tape').regulatorKPa).toBe(TAPE_REGULATOR_KPA);
		expect(controlZoneKit('point-emitter').regulatorKPa).toBe(POINT_EMITTER_REGULATOR_KPA);
		expect(controlZoneKit('tape').components).toContainEqual({ stage: 'regulator', kPa: 55 });
		expect(controlZoneKit('point-emitter').components).toContainEqual({
			stage: 'regulator',
			kPa: 170
		});
	});

	it('exposes the same kits by lookup and by record', () => {
		expect(controlZoneKit('tape')).toBe(CONTROL_ZONE_KITS.tape);
		expect(controlZoneKit('point-emitter')).toBe(CONTROL_ZONE_KITS['point-emitter']);
	});
});

describe('tape spec', () => {
	it('pins the tape numbers from irrigation-numbers.md, one by one', () => {
		expect(TAPE_SPEC.emitterSpacingM).toBe(0.3);
		expect(TAPE_SPEC.emitterLph).toBe(2.2);
		expect(TAPE_SPEC.minKPa).toBe(28);
		expect(TAPE_SPEC.nominalKPa).toBe(55);
		expect(TAPE_SPEC.maxKPa).toBe(103);
		expect(TAPE_SPEC.maxRunM).toBe(150);
		expect(TAPE_SPEC.filterMeshMin).toBe(150);
		expect(TAPE_SPEC.filterMeshMax).toBe(200);
	});

	it('is frozen, so nothing can edit the spec out from under a caller', () => {
		expect(Object.isFrozen(TAPE_SPEC)).toBe(true);
	});

	it('keeps its pressure window in order: min < nominal < max', () => {
		expect(TAPE_SPEC.minKPa).toBeLessThan(TAPE_SPEC.nominalKPa);
		expect(TAPE_SPEC.nominalKPa).toBeLessThan(TAPE_SPEC.maxKPa);
		expect(TAPE_SPEC.filterMeshMin).toBeLessThanOrEqual(TAPE_SPEC.filterMeshMax);
	});

	it('is the only copy of the numbers: the pipe class and device agree with it', () => {
		expect(pipeSpec('drip-tape').maxRunM).toBe(TAPE_SPEC.maxRunM);
		expect(TAPE_EMITTER_SPACING_M).toBe(TAPE_SPEC.emitterSpacingM);
		expect(TAPE_REGULATOR_KPA).toBe(TAPE_SPEC.nominalKPa);
		expect(DEFAULT_FILTER_MESH).toBe(TAPE_SPEC.filterMeshMin);

		const curve = deviceSpec('inline-tape').flowLphAtPressure;
		expect(curve.find((p) => p.kPa === TAPE_SPEC.nominalKPa)?.lph).toBe(TAPE_SPEC.emitterLph);
		expect(curve[0].kPa).toBe(TAPE_SPEC.minKPa);
		expect(curve[curve.length - 1].kPa).toBe(TAPE_SPEC.maxKPa);
	});

	it("caps tape flow at a full run of outlets at the spec's spacing", () => {
		const outlets = Math.round(TAPE_SPEC.maxRunM / TAPE_SPEC.emitterSpacingM);
		expect(outlets).toBe(500);
		expect(outlets * TAPE_SPEC.emitterLph).toBeCloseTo(pipeSpec('drip-tape').maxFlowLph, 6);
	});
});

describe('raised beds', () => {
	it('reads the fence bed as a 30 cm raised bed', () => {
		const bed = sampleYard.plots.find((p) => p.id === 'fence-bed');
		expect(bed?.raisedCm).toBe(30);
	});

	it('leaves every other sample plot at grade', () => {
		for (const plot of sampleYard.plots) {
			if (plot.id === 'fence-bed') continue;
			expect(plot.raisedCm, plot.id).toBeUndefined();
		}
	});

	it('takes a plot with no raisedCm at all — it compiles and it waters', () => {
		// Compile-time check: the literal below omits `raisedCm` entirely, and
		// still satisfies `Plot` well enough for an existing consumer.
		const atGrade: Plot = {
			id: 'test-lawn',
			name: 'Test lawn',
			kind: 'lawn',
			ring: rectRing(0, 0, 10, 6)
		};
		expect(atGrade.raisedCm).toBeUndefined();

		const zone: Hydrozone = {
			id: 'z-test',
			name: 'Test',
			method: 'spray',
			plotIds: [atGrade.id],
			regimen: { minutes: 15, runsPerWeek: 3 }
		};
		const layout = layoutSprinklerZone(zone, { ...sampleYard, plots: [atGrade] });
		expect(layout.heads.length).toBeGreaterThan(0);
	});
});
