import { describe, expect, it } from 'vitest';
import {
	KPA_PER_M_HEAD,
	POINT_EMITTER_MIN_KPA,
	TAPE_MIN_KPA,
	SPRAY_MIN_KPA,
	auditDrip,
	auditLateral,
	auditSprinklers,
	elevationHeadKPa,
	frictionLossKPa
} from './hydraulic-audit';
import type { DripSystem } from './components';
import { PIPE_CLASSES, controlZoneKit } from './components';
import { buildPlan } from './plan';
import { materializeLaterals } from './laterals';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { dist } from './geometry';
import { KIT_NODE_ID, materialize } from './materialize';
import { makeTerrain } from './terrain';
import type { SprinklerLayout, Yard } from './types';
import { rectRing } from './geometry';
import { buildDripInput, solveDrip } from './wfc';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';

// ---------------------------------------------------------------------------
// A straight 3-segment run east from the tap: three 10 m `lateral-13mm` hops,
// one device at the end of each. Devices are 200 Lph apiece, so the rollup in
// hydraulic-flow.ts gives the segments 600 / 400 / 200 Lph.
//
//   kit ──seg-1(600)── dev-1 ──seg-2(400)── dev-2 ──seg-3(200)── dev-3
//   x=0                x=10                x=20                 x=30
//
// THE HAND COMPUTATION (irrigation-numbers.md, Hydraulics)
//
//   lateral-13mm: C = 140, inner diameter 13.6 mm = 0.5354331 in
//   hf(ft/100ft) = 0.2083 x (100/C)^1.852 x Q(gpm)^1.852 / d(in)^4.866
//
//   (100/140)^1.852 = 0.536225      ->  0.2083 x 0.536225      = 0.111696
//   0.5354331^4.866 = 0.0478295     ->  0.111696 / 0.0478295   = 2.335305
//   so hf = 2.335305 x Q(gpm)^1.852
//
//   hf is feet of head per 100 feet of pipe, i.e. a dimensionless slope, so
//   loss(kPa) = (hf / 100) x length(m) x 9.8.
//
//   600 Lph = 10.000000 Lpm = 2.641720 gpm
//     2.641720^1.852 = 6.04329  ->  hf = 14.1129 ft/100ft
//     (14.1129 / 100) x 10 m x 9.8 = 13.8306 kPa
//   400 Lph = 6.666667 Lpm = 1.761147 gpm
//     1.761147^1.852 = 2.85261  ->  hf =  6.66144 ft/100ft
//     ( 6.66144 / 100) x 10 m x 9.8 =  6.5282 kPa
//   200 Lph = 3.333333 Lpm = 0.880574 gpm
//     0.880574^1.852 = 0.790108 ->  hf =  1.84509 ft/100ft
//     ( 1.84509 / 100) x 10 m x 9.8 =  1.8082 kPa
//
//   friction total                  = 13.8306 + 6.5282 + 1.8082 = 22.167 kPa
//   elevation: 1.5 m of RISE        = -1.5 x 9.8                = -14.700 kPa
//   from a 200 kPa tap:  200 - 22.167 - 14.700                  = 163.13 kPa
// ---------------------------------------------------------------------------

const SEG_M = 10;
const STATIC_KPA = 200;
/** Hand-computed end pressure on the rising run, kPa. */
const HAND_END_KPA = 163.13;

/** The run climbs 1.5 m over its 30 m: 0.05 m of rise per metre of +x. */
const RISE_PER_M = 0.05;

function straightRun(): DripSystem {
	const at = (x: number): [number, number] => [x, 0];
	return {
		zoneId: 'z-run',
		kit: controlZoneKit('point-emitter'),
		segments: [
			{ id: 'seg-1', class: 'lateral-13mm', from: at(0), to: at(10), lengthM: SEG_M },
			{ id: 'seg-2', class: 'lateral-13mm', from: at(10), to: at(20), lengthM: SEG_M },
			{ id: 'seg-3', class: 'lateral-13mm', from: at(20), to: at(30), lengthM: SEG_M }
		],
		fittings: [],
		bends: 0,
		devices: [
			{ id: 'dev-1', kind: 'emitter-pc', at: at(10), flowLph: 200 },
			{ id: 'dev-2', kind: 'emitter-pc', at: at(20), flowLph: 200 },
			{ id: 'dev-3', kind: 'emitter-pc', at: at(30), flowLph: 200 }
		],
		edges: [
			{ child: { kind: 'segment', id: 'seg-1' }, parent: { kind: 'kit', id: KIT_NODE_ID } },
			{ child: { kind: 'device', id: 'dev-1' }, parent: { kind: 'segment', id: 'seg-1' } },
			{ child: { kind: 'segment', id: 'seg-2' }, parent: { kind: 'segment', id: 'seg-1' } },
			{ child: { kind: 'device', id: 'dev-2' }, parent: { kind: 'segment', id: 'seg-2' } },
			{ child: { kind: 'segment', id: 'seg-3' }, parent: { kind: 'segment', id: 'seg-2' } },
			{ child: { kind: 'device', id: 'dev-3' }, parent: { kind: 'segment', id: 'seg-3' } }
		],
		notes: []
	};
}

/** A yard wide enough that every run endpoint sits inside the terrain raster. */
function runYard(terrain?: Yard['terrain']): Yard {
	return {
		id: 'y-run',
		name: 'Run yard',
		size: [32, 4],
		plots: [{ id: 'p-bed', name: 'Bed', kind: 'bed', ring: rectRing(0, 0, 32, 4) }],
		poc: [0, 0],
		supplyLpm: 60,
		terrain,
		soil: 'loam'
	};
}

/** Raster covering the whole run with a half-cell skirt, so nothing clamps. */
const runGrid = { origin: [-5, -5] as [number, number], cellM: 1, cols: 40, rows: 10 };
const risingTerrain = makeTerrain(runGrid, ([x]) => RISE_PER_M * x);
const zeroTerrain = makeTerrain(runGrid, () => 0);

describe('frictionLossKPa', () => {
	it('matches the hand-computed Hazen-Williams loss segment by segment', () => {
		expect(frictionLossKPa('lateral-13mm', 600, SEG_M)).toBeCloseTo(13.8306, 2);
		expect(frictionLossKPa('lateral-13mm', 400, SEG_M)).toBeCloseTo(6.5282, 2);
		expect(frictionLossKPa('lateral-13mm', 200, SEG_M)).toBeCloseTo(1.8082, 2);
	});

	it('is zero with no flow and no length, and grows with both', () => {
		expect(frictionLossKPa('lateral-13mm', 0, SEG_M)).toBe(0);
		expect(frictionLossKPa('lateral-13mm', 600, 0)).toBe(0);
		expect(frictionLossKPa('lateral-13mm', 600, 20)).toBeCloseTo(
			2 * frictionLossKPa('lateral-13mm', 600, 10),
			10
		);
	});
});

describe('elevationHeadKPa', () => {
	it('subtracts 9.8 kPa per metre of rise and adds it per metre of fall', () => {
		const yard = runYard(risingTerrain);
		expect(elevationHeadKPa(yard, [0, 0], [10, 0])).toBeCloseTo(-0.5 * KPA_PER_M_HEAD, 3);
		expect(elevationHeadKPa(yard, [10, 0], [0, 0])).toBeCloseTo(0.5 * KPA_PER_M_HEAD, 3);
	});

	it('is exactly zero on a yard with no terrain', () => {
		expect(elevationHeadKPa(runYard(), [0, 0], [30, 0])).toBe(0);
	});
});

describe('auditDrip on the hand-computed run', () => {
	const system = straightRun();

	it('reaches the hand-computed end pressure within 1 kPa', () => {
		const audit = auditDrip(system, runYard(risingTerrain), STATIC_KPA);
		expect(audit.nodePressures.get('dev-3')!).toBeCloseTo(HAND_END_KPA, 1);
		expect(Math.abs(audit.nodePressures.get('dev-3')! - HAND_END_KPA)).toBeLessThan(1);
	});

	it('prices each segment with the flow the rollup gave it, kit at static', () => {
		const audit = auditDrip(system, runYard(), STATIC_KPA);
		expect(audit.nodePressures.get(KIT_NODE_ID)).toBe(STATIC_KPA);
		// Flat yard: only friction, so the drops are the three hand figures.
		expect(STATIC_KPA - audit.nodePressures.get('seg-1')!).toBeCloseTo(13.8306, 2);
		expect(audit.nodePressures.get('seg-1')! - audit.nodePressures.get('seg-2')!).toBeCloseTo(
			6.5282,
			2
		);
		expect(audit.nodePressures.get('seg-2')! - audit.nodePressures.get('seg-3')!).toBeCloseTo(
			1.8082,
			2
		);
	});

	it('names the far device as the worst path, with the run length to it', () => {
		const audit = auditDrip(system, runYard(risingTerrain), STATIC_KPA);
		expect(audit.worstPath.nodeId).toBe('dev-3');
		expect(audit.worstPath.lengthM).toBeCloseTo(30, 10);
		expect(audit.worstPath.kPa).toBeCloseTo(HAND_END_KPA, 1);
	});

	it('gives identical pressures with no terrain and with an all-zeros terrain', () => {
		const flat = auditDrip(system, runYard(), STATIC_KPA);
		const zeroed = auditDrip(system, runYard(zeroTerrain), STATIC_KPA);
		expect([...zeroed.nodePressures.entries()]).toEqual([...flat.nodePressures.entries()]);
		expect(zeroed.worstPath).toEqual(flat.worstPath);
	});

	it('flags point emitters that fall below 103 kPa, and not the ones above it', () => {
		const comfortable = auditDrip(system, runYard(), STATIC_KPA);
		expect(comfortable.violations.filter((v) => v.kind === 'end-of-run')).toHaveLength(0);

		const starved = auditDrip(system, runYard(risingTerrain), 120);
		const ends = starved.violations.filter((v) => v.kind === 'end-of-run');
		expect(ends.length).toBeGreaterThan(0);
		expect(ends.at(-1)!.nodeId).toBe('dev-3');
		expect(ends.at(-1)!.message).toContain(String(POINT_EMITTER_MIN_KPA));
		expect(starved.nodePressures.get('dev-3')!).toBeLessThan(POINT_EMITTER_MIN_KPA);
	});

	it('flags tape below 28 kPa, quoting the tape floor rather than the emitter one', () => {
		const taped: DripSystem = {
			...system,
			kit: controlZoneKit('tape'),
			devices: system.devices.map((d) => ({ ...d, kind: 'inline-tape' as const }))
		};
		const audit = auditDrip(taped, runYard(risingTerrain), 60);
		const ends = audit.violations.filter((v) => v.kind === 'end-of-run');
		expect(ends.length).toBeGreaterThan(0);
		expect(ends[0].message).toContain(String(TAPE_MIN_KPA));
		expect(ends[0].message).toContain('drip tape');
	});

	it('flags a spread wider than a fifth of the average, and stays quiet inside it', () => {
		// 8 kPa between the first and last device, on a ~189 kPa average: in band.
		const calm = auditDrip(system, runYard(), STATIC_KPA);
		expect(calm.violations.filter((v) => v.kind === 'zone-variation')).toHaveLength(0);

		// The same pipe off a much weaker tap: the same ~8 kPa spread between the
		// three devices, but now on a ~21 kPa average, so it is out of band.
		const rough = auditDrip(system, runYard(), 40);
		const spread = rough.violations.filter((v) => v.kind === 'zone-variation');
		expect(spread).toHaveLength(1);
		expect(spread[0].zoneId).toBe('z-run');
		expect(spread[0].nodeId).toBeUndefined();
		expect(spread[0].message).toContain('z-run');
	});
});

describe('auditDrip on the hilly fixture', () => {
	it('flags the bank zone once it is solved and materialized', () => {
		const zone = hillyZones.find((z) => z.id === 'z-bank')!;
		const net = solveDrip(buildDripInput(zone, hillyYard, { seed: 7 }));
		expect(net).not.toBeNull();

		// The bed is drip tape, so its kit regulates the zone down to 55 kPa —
		// audit it at the pressure it actually runs on.
		const system = materialize(net!, zone, hillyYard);
		const audit = auditDrip(system, hillyYard, system.kit.regulatorKPa);
		expect(audit.violations.length).toBeGreaterThan(0);
		expect(audit.violations.every((v) => v.zoneId === 'z-bank')).toBe(true);
		expect(audit.nodePressures.size).toBeGreaterThan(system.devices.length);
	});

	it('sees the bank as a pressure GAIN downhill — the far device is not the worst', () => {
		const zone = hillyZones.find((z) => z.id === 'z-bank')!;
		const net = solveDrip(buildDripInput(zone, hillyYard, { seed: 7 }));
		const system = materialize(net!, zone, hillyYard);
		const inletKPa = system.kit.regulatorKPa;
		const audit = auditDrip(system, hillyYard, inletKPa);
		const pressures = system.devices.map((d) => audit.nodePressures.get(d.id)!);
		// Water running down a 3.2 m bank picks up head, so somewhere in the zone
		// a device reads ABOVE the pressure the zone was fed at.
		expect(Math.max(...pressures)).toBeGreaterThan(inletKPa);
		expect(audit.worstPath.kPa).toBeLessThan(Math.max(...pressures));
	});
});

describe('auditSprinklers', () => {
	const yard = runYard();
	const layout: SprinklerLayout = {
		zoneId: 'z-lawn',
		modelId: 'spray-fixed',
		heads: [
			{
				id: 'h-near',
				zoneId: 'z-lawn',
				plotId: 'p-bed',
				at: [4, 0],
				modelId: 'spray-fixed',
				radiusM: 3,
				arcStartDeg: 0,
				arcDeg: 360,
				flowLpm: 6
			},
			{
				id: 'h-far',
				zoneId: 'z-lawn',
				plotId: 'p-bed',
				at: [28, 0],
				modelId: 'spray-fixed',
				radiusM: 3,
				arcStartDeg: 0,
				arcDeg: 360,
				flowLpm: 6
			}
		],
		rows: [],
		spacingM: 3,
		notes: []
	};

	it('carries the whole zone past the near head and only its own past the far one', () => {
		const audit = auditSprinklers(layout, yard, STATIC_KPA);
		// Near head: 4 m of mainline carrying both heads (720 Lph).
		expect(STATIC_KPA - audit.nodePressures.get('h-near')!).toBeCloseTo(
			frictionLossKPa('mainline', 720, 4),
			6
		);
		// Far head: 28 m carrying only its own 360 Lph.
		expect(STATIC_KPA - audit.nodePressures.get('h-far')!).toBeCloseTo(
			frictionLossKPa('mainline', 360, 28),
			6
		);
	});

	it('reports the far head as the worst path at its straight-line distance', () => {
		const audit = auditSprinklers(layout, yard, STATIC_KPA);
		expect(audit.worstPath.nodeId).toBe('h-far');
		expect(audit.worstPath.lengthM).toBeCloseTo(28, 10);
	});

	it('applies elevation head and flags a spread past the 20% band', () => {
		const uphill = auditSprinklers(layout, runYard(risingTerrain), 60);
		// The far head is 1.4 m above the tap: 28 m x 0.05 m/m x 9.8 kPa/m.
		const flat = auditSprinklers(layout, yard, 60);
		expect(flat.nodePressures.get('h-far')! - uphill.nodePressures.get('h-far')!).toBeCloseTo(
			28 * RISE_PER_M * KPA_PER_M_HEAD,
			2
		);
		expect(uphill.violations.some((v) => v.kind === 'zone-variation')).toBe(true);
		expect(uphill.violations.every((v) => v.zoneId === 'z-lawn')).toBe(true);
	});

	it('has no end-of-run floor for heads, and copes with an empty layout', () => {
		const audit = auditSprinklers(layout, yard, 40);
		expect(audit.violations.filter((v) => v.kind === 'end-of-run')).toHaveLength(0);

		const empty = auditSprinklers({ ...layout, heads: [] }, yard, STATIC_KPA);
		expect(empty.nodePressures.size).toBe(0);
		expect(empty.violations).toHaveLength(0);
		expect(empty.worstPath).toEqual({ nodeId: '', kPa: STATIC_KPA, lengthM: 0 });
	});
});

// ---------------------------------------------------------------------------
// Routed sprinkler laterals (T-009-02): the pipe as laid, not a straight line.
// ---------------------------------------------------------------------------

describe('auditLateral', () => {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
	const systems = plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, sampleYard));

	it('walks the routed pipe from the valve out to the farthest head', () => {
		expect(systems.length).toBeGreaterThan(0);
		for (const system of systems) {
			const audit = auditLateral(system, sampleYard, 300);
			// The valve is the kit node, and pressure starts there.
			expect(audit.nodePressures.get(KIT_NODE_ID)).toBe(300);
			// The worst head is a real head, at the end of real routed pipe — and
			// that length is the trench, so it beats the straight line to it.
			const worst = system.devices.find((d) => d.id === audit.worstPath.nodeId)!;
			expect(worst.kind).toBe('sprinkler-head');
			expect(audit.worstPath.lengthM).toBeGreaterThan(dist(system.segments[0].from, worst.at));
			for (const device of system.devices) {
				expect(audit.nodePressures.get(device.id)!).toBeLessThanOrEqual(300);
			}
		}
	});

	it('is comfortable off a healthy tap and starves off a weak one', () => {
		const system = systems[0];
		expect(auditLateral(system, sampleYard, 400).violations).toEqual([]);

		const starved = auditLateral(system, sampleYard, SPRAY_MIN_KPA);
		const ends = starved.violations.filter((v) => v.kind === 'end-of-run');
		expect(ends).toHaveLength(1);
		expect(ends[0].nodeId).toBe(starved.worstPath.nodeId);
		expect(ends[0].message).toContain(String(SPRAY_MIN_KPA));
		expect(starved.worstPath.kPa).toBeLessThan(SPRAY_MIN_KPA);
	});

	it('flags a run asked to carry more than its pipe class is rated for', () => {
		// One 19 mm lateral, one head, and a head drawing well past the class cap.
		const cap = PIPE_CLASSES['lateral-19mm'].maxFlowLph;
		const over: DripSystem = {
			zoneId: 'z-greedy-s1',
			kit: controlZoneKit('point-emitter'),
			segments: [{ id: 'seg-1', class: 'lateral-19mm', from: [0, 0], to: [5, 0], lengthM: 5 }],
			fittings: [],
			bends: 0,
			devices: [{ id: 'dev-1', kind: 'sprinkler-head', at: [5, 0], flowLph: cap * 2 }],
			edges: [
				{ child: { kind: 'segment', id: 'seg-1' }, parent: { kind: 'kit', id: KIT_NODE_ID } },
				{ child: { kind: 'device', id: 'dev-1' }, parent: { kind: 'segment', id: 'seg-1' } }
			],
			notes: []
		};
		const audit = auditLateral(over, runYard(), 400);
		const caps = audit.violations.filter((v) => v.kind === 'flow-cap');
		expect(caps).toHaveLength(1);
		expect(caps[0].nodeId).toBe('seg-1');
		expect(caps[0].zoneId).toBe('z-greedy-s1');
		expect(caps[0].message).toContain('lateral-19mm');
	});

	it('picks up the lay of the land the same way the drip audit does', () => {
		const system = systems[0];
		const flat = auditLateral(system, sampleYard, 300);
		const uphill = auditLateral(system, { ...sampleYard, terrain: risingTerrain }, 300);
		expect(uphill.worstPath.kPa).not.toBeCloseTo(flat.worstPath.kPa, 3);
	});

	it('copes with a system that has no heads on it at all', () => {
		const bare: DripSystem = {
			zoneId: 'z-empty-s1',
			kit: controlZoneKit('point-emitter'),
			segments: [],
			fittings: [],
			bends: 0,
			devices: [],
			edges: [],
			notes: []
		};
		const audit = auditLateral(bare, runYard(), 300);
		expect(audit.violations).toEqual([]);
		expect(audit.worstPath).toEqual({ nodeId: '', kPa: 300, lengthM: 0 });
	});
});
