/**
 * The last eighteen inches (T-023-01).
 *
 * A sprinkler head is never plumbed rigidly onto its lateral. Between the tee
 * on the pipe and the riser under the head goes a short length of flexible
 * swing pipe, and every installation guide says the same thing about how much:
 * twelve to eighteen inches of it, on every head. `SWING_PIPE_MAX_M` is the top
 * of that band, and this file is what it buys.
 *
 * What it buys is a straight trunk. A head no longer fixes a point the pipe has
 * to bend to — it fixes a DISK the pipe has to pass through — so a row of heads
 * a hand's width either side of a line is a row of disks with one straight pull
 * running through all of them. The control in every comparison here is the same
 * router with `swing: false`, which is the run that bent to touch each head in
 * turn.
 *
 * And what it must not buy: no swing longer than the assembly really is, no
 * head left unplumbed, no pressure conjured or lost, and nothing at all on the
 * drip side, where a dripper genuinely does sit on the line.
 */
import { describe, expect, it } from 'vitest';
import {
	SWING_ASSEMBLY,
	SWING_PIPE_MAX_M,
	type DripSystem,
	type SwingConnection
} from './components';
import { swingPath } from './drip-path';
import { rectRing } from './geometry';
import { excessTurnDeg, yardGrainField } from './grain';
import { auditLateral } from './hydraulic-audit';
import {
	LATERAL_PIPE_CLASS,
	lateralStations,
	materializeLaterals,
	routeLaterals,
	buildLateralInput
} from './laterals';
import type { LateralNetwork, LateralOptions, LateralStation } from './laterals';
import { billOfMaterials } from './bom';
import { buildPlan, dripInputFor } from './plan';
import { networkPolylines } from './taut';
import { validateNetwork } from './wfc';
import type { DripNetwork, Hydrozone, SprinklerHead, Vec2, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

const SEED = 7;

/** Pressure at a valve for the audit walk, kPa — the sprinkler side's own number. */
const VALVE_KPA = 300;

/** How far a polyline turns in all, degrees — every vertex of it added up. */
function turnDeg(lines: readonly Vec2[][]): number {
	let total = 0;
	for (const line of lines) {
		for (let i = 1; i + 1 < line.length; i++) {
			const ax = line[i][0] - line[i - 1][0];
			const ay = line[i][1] - line[i - 1][1];
			const bx = line[i + 1][0] - line[i][0];
			const by = line[i + 1][1] - line[i][1];
			const la = Math.hypot(ax, ay);
			const lb = Math.hypot(bx, by);
			if (la < 1e-9 || lb < 1e-9) continue;
			const cos = Math.min(1, Math.max(-1, (ax * bx + ay * by) / (la * lb)));
			total += (Math.acos(cos) * 180) / Math.PI;
		}
	}
	return total;
}

/** How many corners a run really turns through — a turn worth naming is over a degree. */
function turns(lines: readonly Vec2[][]): number {
	let n = 0;
	for (const line of lines)
		for (let i = 1; i + 1 < line.length; i++)
			if (turnDeg([[line[i - 1], line[i], line[i + 1]]]) > 1) n++;
	return n;
}

// ---------------------------------------------------------------------------
// The constructed row: six heads, alternating a hand's width either side
// ---------------------------------------------------------------------------

/** The row yard: one long strip of lawn with the valve standing on the line. */
const ROW_LINE_Y = 4.25;

function rowYard(): Yard {
	return {
		id: 'row',
		name: 'Row',
		size: [12, 8],
		plots: [{ id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(0.5, 0.5, 11, 7) }],
		poc: [0.75, ROW_LINE_Y],
		supplyLpm: 40,
		soil: 'loam'
	};
}

/** Six heads, ±0.3 m about the line — inside the swing, and nowhere near on it. */
function rowStation(): LateralStation {
	const heads: SprinklerHead[] = [1, 2, 3, 4, 5, 6].map((k) => ({
		id: `h${k}`,
		zoneId: 'z-lawn',
		plotId: 'lawn',
		modelId: 'spray-15',
		at: [1.5 + k * 1.4, ROW_LINE_Y + (k % 2 ? 0.3 : -0.3)] as Vec2,
		radiusM: 4.6,
		arcStartDeg: 0,
		arcDeg: 360,
		flowLpm: 6
	}));
	return { id: 'z-lawn-s1', zoneId: 'z-lawn', heads, rows: [] };
}

describe('a row of heads that will not sit still', () => {
	const yard = rowYard();
	const station = rowStation();
	const laid = (opts: LateralOptions): LateralNetwork => routeLaterals([station], yard, opts)[0];

	it('reaches eighteen inches, and says where the number comes from', () => {
		expect(SWING_PIPE_MAX_M).toBe(0.45);
		// Eighteen inches, rounded to the centimeter a metric parts list is in.
		expect(Math.round(SWING_PIPE_MAX_M / 0.0254)).toBe(18);
		expect(SWING_ASSEMBLY.maxLengthM).toBe(SWING_PIPE_MAX_M);
	});

	it('holds the trunk dead straight past all six, on six swing joints', () => {
		const lateral = laid({});
		expect(lateral.net).not.toBeNull();
		const lines = networkPolylines(lateral.net!, yard);
		expect(turns(lines), 'corners in the run').toBe(0);
		expect(turnDeg(lines)).toBeLessThan(1);
		expect(lateral.swings).toHaveLength(6);
		for (const swing of lateral.swings)
			expect(swing.lengthM, swing.headId).toBeLessThanOrEqual(SWING_PIPE_MAX_M + 1e-9);
	});

	it('and the same row, plumbed to each head in turn, zigzags', () => {
		// The control is the run as it was laid before T-023-01, and nothing
		// else: the trident (T-024-02) is off in it, because a spine with
		// straight branches lays this row flat whether or not its heads have
		// swing pipe — leaving it on would have this measure the second change
		// rather than the one it is about.
		const control = laid({ swing: false, trident: false });
		expect(control.net).not.toBeNull();
		const lines = networkPolylines(control.net!, yard);
		// Re-pinned from 4 this session. The control is planned in the open like
		// everything else, and the open plan's junctions now settle on the
		// installer's bill — twist and trench setups on top of meters
		// (open-tree.ts `junctionCost`) — so even the run that visits each head
		// in turn comes back with two corners instead of a full zigzag. It is
		// still bendier than the swung run, which holds dead straight at zero,
		// and that is the whole comparison.
		expect(turns(lines), 'corners in the control run').toBeGreaterThanOrEqual(2);
		expect(turns(networkPolylines(laid({}).net!, yard))).toBe(0);
		// It is not only bendier, it is longer: the zigzag is bought pipe.
		expect(control.net!.tautM ?? control.net!.tubingM).toBeGreaterThan(
			laid({}).net!.tautM ?? laid({}).net!.tubingM
		);
	});

	it('is the same run twice, swings and all', () => {
		const once = laid({});
		const twice = laid({});
		expect(twice.net!.cells).toEqual(once.net!.cells);
		expect(twice.net!.routes).toEqual(once.net!.routes);
		expect(twice.swings).toEqual(once.swings);
	});

	it('validates as a tree that reaches every head', () => {
		const lateral = laid({});
		const input = buildLateralInput(station, yard, {});
		expect(validateNetwork(lateral.net!, input, yard)).toEqual([]);
	});

	it('refuses a run whose head stands further off than a swing joint reaches', () => {
		// The same network, told it has to serve a head a meter away from any of
		// its pipe. Nothing about the tree changed; what changed is the claim.
		const lateral = laid({});
		const input = buildLateralInput(station, yard, {});
		const far: Vec2 = [input.emitters[0].at![0], input.emitters[0].at![1] + 1.2];
		const lying = {
			...input,
			emitters: input.emitters.map((e, i) => (i === 0 ? { ...e, at: far } : e))
		};
		const complaints = validateNetwork(lateral.net!, lying, yard);
		expect(complaints.join(' ')).toContain('flexible pipe that is meant to reach it');
	});
});

// ---------------------------------------------------------------------------
// The drawing
// ---------------------------------------------------------------------------

describe('how a swing is drawn', () => {
	it('is one bowed curve from the pipe to the head, not another straight run', () => {
		const d = swingPath([1, 1], [1.4, 1]);
		expect(d.startsWith('M 1 1')).toBe(true);
		expect(d.endsWith('1.4 1')).toBe(true);
		expect(d).toContain('Q');
		// The control point is off the chord, which is what makes it read as flex.
		const control = d.split('Q')[1].trim().split(' ').slice(0, 2).map(Number);
		expect(Math.abs(control[1] - 1)).toBeGreaterThan(0.1);
	});
});

// ---------------------------------------------------------------------------
// Every yard we keep
// ---------------------------------------------------------------------------

const YARDS: Array<[string, Yard, Hydrozone[]]> = [
	['the sample yard', sampleYard, [...sampleZones]],
	['the hilly yard', hillyYard, [...hillyZones]],
	['the Madrona yard', madronaYard, [...madronaZones]],
	['the crescent yard', crescentYard(), crescentZones()]
];

describe.each(YARDS)('%s', (_name, yard, zones) => {
	const plan = buildPlan(yard, zones, { seed: SEED });
	const routed = plan.laterals.filter((l) => l.net !== null);
	const systems: DripSystem[] = routed.map((l) => materializeLaterals(l, yard));

	it('gives every head on a routed valve one swing joint and no more', () => {
		const heads = routed.reduce((n, l) => n + l.heads.length, 0);
		expect(heads).toBeGreaterThan(0);
		const swings = systems.reduce((n, s) => n + (s.swings?.length ?? 0), 0);
		expect(swings).toBe(heads);
		// One per head, and one for each head — no head served twice.
		const ids = systems.flatMap((s) => (s.swings ?? []).map((w) => w.headId));
		expect(new Set(ids).size).toBe(heads);
	});

	it('never asks a swing joint to reach further than one reaches', () => {
		for (const system of systems) {
			for (const swing of system.swings ?? [])
				expect(swing.lengthM, `${system.zoneId} ${swing.headId}`).toBeLessThanOrEqual(
					SWING_PIPE_MAX_M + 1e-9
				);
			// And the audit family says so in words, not only in arithmetic.
			expect(
				auditLateral(system, yard, VALVE_KPA).violations.filter((v) => v.kind === 'swing-reach'),
				system.zoneId
			).toEqual([]);
		}
	});

	it('buys one swing joint kit per head on the parts list', () => {
		const drip = plan.dripNets.length > 0 ? [] : [];
		const bom = billOfMaterials(plan, drip, {
			lateralSystems: systems,
			manifold: plan.manifold
		});
		const line = bom.find((l) => l.item === SWING_ASSEMBLY.item);
		const heads = routed.reduce((n, l) => n + l.heads.length, 0);
		expect(line, 'a swing joint line').toBeDefined();
		expect(line!.category).toBe('device');
		expect(line!.unit).toBe('each');
		expect(line!.quantity).toBe(heads);
		// It is a kit, not pipe: nothing about it reaches the meters-by-class
		// lines, and the lateral is bought in exactly one class.
		const pipeItems = bom.filter((l) => l.category === 'pipe').map((l) => l.item);
		expect(pipeItems).not.toContain(SWING_ASSEMBLY.item);
	});

	it('moves no hydraulic number: the swing is inside the head’s own allowance', () => {
		expect(SWING_ASSEMBLY.lossKPa).toBe(0);
		for (const system of systems) {
			const withSwings = auditLateral(system, yard, VALVE_KPA);
			const without = auditLateral({ ...system, swings: [] }, yard, VALVE_KPA);
			expect(withSwings.worstPath, system.zoneId).toEqual(without.worstPath);
			expect([...withSwings.nodePressures], system.zoneId).toEqual([...without.nodePressures]);
			// Nothing a swing touches is a segment, so no meter of it is bought
			// by the meter or opened by the trencher.
			const swingM = (system.swings ?? []).reduce((m, w) => m + w.lengthM, 0);
			expect(swingM).toBeGreaterThan(0);
			const lateralM = system.segments
				.filter((s) => s.class === LATERAL_PIPE_CLASS)
				.reduce((m, s) => m + s.lengthM, 0);
			expect(lateralM).toBeGreaterThan(0);
		}
	});

	it('leaves the drip side alone: a dripper sits on the line', () => {
		for (const net of plan.dripNets) {
			const input = dripInputFor(plan, net, { seed: SEED });
			if (!input) continue;
			for (const e of input.emitters) {
				expect(e.reachM, `${net.zoneId} (${e.col},${e.row})`).toBeUndefined();
				expect(e.at, `${net.zoneId} (${e.col},${e.row})`).toBeUndefined();
			}
		}
	});
});

// ---------------------------------------------------------------------------
// The kidney lawn: a real curve, and what the relaxation takes out of it
// ---------------------------------------------------------------------------

describe('the crescent yard’s kidney lawn', () => {
	/** Every kidney-lawn station's run, laid with the relaxation on or off. */
	function lawnRuns(swing: boolean): { nets: DripNetwork[]; yard: Yard } {
		const yard = crescentYard();
		const zones = crescentZones();
		const plan = buildPlan(yard, zones, { seed: SEED });
		const stations = lateralStations(plan.stations ?? [], plan.sprinklers).filter((s) =>
			s.id.startsWith('z-kidney-lawn')
		);
		expect(stations.length).toBeGreaterThan(0);
		const nets = routeLaterals(stations, yard, {
			seed: SEED,
			manifold: plan.manifold,
			zones,
			swing
		})
			.map((l) => l.net)
			.filter((n): n is DripNetwork => n !== null);
		return { nets, yard };
	}

	it('turns strictly less than the same run plumbed to every head', () => {
		const shipped = lawnRuns(true);
		const control = lawnRuns(false);
		expect(shipped.nets.length).toBe(control.nets.length);
		const grain = yardGrainField(shipped.yard);
		// Measured the way T-021-02 measures turning on curved ground: every
		// degree a run turns, LESS the degrees the ground turned under it. A
		// lateral following the curve of a kidney lawn owes nothing for the
		// curve — the curve was the lawn's idea. What it owes is the wander.
		const total = (r: { nets: DripNetwork[]; yard: Yard }): number =>
			r.nets.reduce(
				(deg, net) =>
					deg +
					networkPolylines(net, r.yard).reduce((d, line) => d + excessTurnDeg(grain, line), 0),
				0
			);
		expect(total(control)).toBeGreaterThan(0);
		expect(total(shipped)).toBeLessThan(total(control));
	});
});
