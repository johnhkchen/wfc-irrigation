import { describe, expect, it } from 'vitest';
import {
	MAINLINE_PIPE_CLASS,
	MANIFOLD_MIN_TAP_M,
	MANIFOLD_NEAR_TAP_M,
	MAX_VALVE_BOXES,
	TRENCH_CELL_M,
	VALVES_PER_BOX,
	buildMainlineInput,
	cellCenter,
	emptyManifold,
	mainlineM,
	planManifold,
	sharedTrenchM,
	trenchGrid,
	trenchPathM,
	valveBoxCount,
	valveBoxOf
} from './manifold';
import { PIPE_CLASSES } from './components';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { lateralStations, materializeLaterals, routeLaterals } from './laterals';
import { auditLateral } from './hydraulic-audit';
import { billOfMaterials, TRENCH_ITEM, stationPipeMeters } from './bom';
import { materialize } from './materialize';
import { diggableMask, isDiggable } from './keep-out';
import { validateNetwork } from './wfc';
import { dist, rectRing } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { Hydrozone, Vec2, Yard } from './types';

/**
 * What the manifold sees at its inlet, kPa. The sample house has no measured
 * supply, so this is the round working figure a 30 psi-plus service leaves
 * after the backflow preventer — enough that a passing station passes on its
 * pipe rather than on a generous tap.
 */
const VALVE_KPA = 300;

const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, sampleYard.supplyLpm, 1);
const manifold = plan.manifold;
/** The boxes `planManifold` itself placed — the ones by the tap. */
const boxes = manifold.boxes.filter((box) => !box.remote);
/** The mainline's trunk: tap out to those boxes, no branches. */
const trunk = manifold.runs.filter((run) => !run.spur);

/** What the mainline carries: one valve opens at a time, so the thirstiest one. */
const MAINLINE_LPH = Math.max(...stations.map((s) => s.flowLpm)) * 60;

describe('valveBoxCount', () => {
	it('opens a second box only once the first is full, and never a third', () => {
		expect(valveBoxCount(0)).toBe(0);
		expect(valveBoxCount(1)).toBe(1);
		expect(valveBoxCount(VALVES_PER_BOX)).toBe(1);
		expect(valveBoxCount(VALVES_PER_BOX + 1)).toBe(2);
		expect(valveBoxCount(VALVES_PER_BOX * 4)).toBe(MAX_VALVE_BOXES);
	});
});

describe('planManifold on the sample yard', () => {
	it('puts every valve in a box on diggable ground near the tap', () => {
		// The boxes THIS module places. A drip zone that teed into the mainline
		// has a box of its own out by its planting (T-022-02, tap-in.ts), and the
		// whole point of it is that it is nowhere near the tap.
		expect(boxes.length).toBe(valveBoxCount(stations.length));
		expect(boxes.length).toBeLessThanOrEqual(MAX_VALVE_BOXES);

		for (const box of boxes) {
			expect(isDiggable(box.at, sampleYard), box.id).toBe(true);
			const away = dist(box.at, sampleYard.poc);
			// Near enough to service from the tap, far enough for the backflow.
			expect(away, box.id).toBeGreaterThanOrEqual(MANIFOLD_MIN_TAP_M - 1e-9);
			expect(away, box.id).toBeLessThanOrEqual(MANIFOLD_NEAR_TAP_M + 1e-9);
			expect(box.stationIds.length, box.id).toBeLessThanOrEqual(VALVES_PER_BOX);
		}
	});

	it('keeps every one of its valves by the tap now the tee-ins stopped paying', () => {
		// Re-pinned this session: drip is LOW-PRESSURE end to end, its supply
		// meters beside the slab stopped being sleeved, and the sample yard's
		// two drip zones both came out cheaper staying at the headworks. So this
		// yard has no box over a tee left to inspect — the yard that does is
		// `farLawnYard` at the foot of this file.
		expect(manifold.boxes.filter((b) => b.remote)).toHaveLength(0);
	});

	it('gives every station exactly one valve, and loses none', () => {
		const placed = manifold.boxes.flatMap((box) => box.stationIds);
		expect([...placed].sort()).toEqual(stations.map((s) => s.id).sort());
		expect(new Set(placed).size).toBe(placed.length);
		for (const station of stations) expect(valveBoxOf(manifold, station.id)).not.toBeNull();
		expect(valveBoxOf(manifold, 'no-such-station')).toBeNull();
	});

	it('routes the mainline through diggable ground, tap first then box to box', () => {
		expect(trunk.length).toBe(boxes.length);
		expect(trunk[0].fromId).toBe('the tap');
		expect(trunk[0].toId).toBe('box-1');
		if (trunk.length > 1) {
			expect(trunk[1].fromId).toBe('box-1');
			expect(trunk[1].toId).toBe('box-2');
		}

		const passable = diggableMask(manifold.grid, sampleYard);
		for (const run of trunk) {
			expect(run.net, `${run.fromId} → ${run.toId}`).not.toBeNull();
			expect(run.lengthM).toBeGreaterThan(0);
			// The solver's own guarantees, re-asked of the yard rather than the mask.
			const from = run.fromId === 'the tap' ? manifold.tapCell : manifold.boxes[0].cell;
			const to = manifold.boxes.find((b) => b.id === run.toId)!.cell;
			const input = buildMainlineInput(manifold.grid, passable, from, to, MAINLINE_LPH, 1);
			expect(validateNetwork(run.net!, input, sampleYard)).toEqual([]);
			for (const cell of run.net!.cells) {
				expect(isDiggable(cellCenter(manifold.grid, cell.col, cell.row), sampleYard)).toBe(true);
			}
		}
	});

	it('carries a spur out to every box over a tee, and marks it as a branch', () => {
		const remote = manifold.boxes.filter((box) => box.remote);
		const spurs = manifold.runs.filter((run) => run.spur);
		expect(spurs.length).toBe(remote.length);
		for (const spur of spurs) {
			expect(remote.map((box) => box.id)).toContain(spur.toId);
			expect(spur.net, spur.toId).not.toBeNull();
			expect(spur.lengthM, spur.toId).toBeGreaterThan(0);
			for (const cell of spur.net!.cells)
				expect(isDiggable(cellCenter(manifold.grid, cell.col, cell.row), sampleYard)).toBe(true);
		}
	});

	it('asks the solver for one must-reach cell and 25 mm pipe', () => {
		const passable = diggableMask(manifold.grid, sampleYard);
		const input = buildMainlineInput(
			manifold.grid,
			passable,
			manifold.tapCell,
			manifold.boxes[0].cell,
			MAINLINE_LPH
		);
		expect(input.emitters).toHaveLength(1);
		expect(input.emitters[0]).toMatchObject(manifold.boxes[0].cell);
		expect(input.maxBands).toBe(PIPE_CLASSES[MAINLINE_PIPE_CLASS].maxRunM / TRENCH_CELL_M);
		expect(PIPE_CLASSES[MAINLINE_PIPE_CLASS].innerDiameterMm).toBe(25.4);
	});

	it('puts the backflow preventer at the tap end of the buried run', () => {
		expect(manifold.backflowAt).toEqual(manifold.tapAt);
		expect(isDiggable(manifold.tapAt, sampleYard)).toBe(true);
	});

	it('gives the same yard the same manifold, seed for seed', () => {
		const again = planManifold(stations, plan.sprinklers, plan.dripNets, sampleYard, { seed: 1 });
		expect(JSON.stringify(again)).toEqual(
			JSON.stringify(
				planManifold(stations, plan.sprinklers, plan.dripNets, sampleYard, { seed: 1 })
			)
		);
	});
});

describe('trenchPathM', () => {
	it('measures the trench, and the trench is never shorter than the crow flies', () => {
		for (const station of stations) {
			const box = valveBoxOf(manifold, station.id)!;
			const along = trenchPathM(manifold, station.id);
			expect(along, station.id).toBeGreaterThan(0);
			expect(along, station.id).toBeGreaterThanOrEqual(dist(manifold.tapAt, box.at) - 1e-9);
		}
	});

	it('charges a second-box valve for both legs and a first-box valve for one', () => {
		if (manifold.boxes.length < 2) return;
		const first = trenchPathM(manifold, manifold.boxes[0].stationIds[0]);
		const second = trenchPathM(manifold, manifold.boxes[1].stationIds[0]);
		expect(first).toBeCloseTo(manifold.runs[0].lengthM, 9);
		expect(second).toBeCloseTo(manifold.runs[0].lengthM + manifold.runs[1].lengthM, 9);
		expect(second).toBeGreaterThan(first);
	});

	it('measures nothing for a station this manifold has never heard of', () => {
		expect(trenchPathM(manifold, 'z-nowhere-s1')).toBe(0);
	});
});

describe('sharedTrenchM', () => {
	const grid = trenchGrid(sampleYard);

	it('counts a meter two runs both follow exactly once', () => {
		const nets = [...manifold.runs.map((r) => r.net), ...plan.laterals.map((l) => l.net)];
		const shared = sharedTrenchM(grid, nets);
		const summed = nets.reduce((n, net) => n + (net?.tubingM ?? 0), 0);
		expect(shared).toBeGreaterThan(0);
		// Six laterals leaving two boxes overlap heavily, so the ground actually
		// opened is well under the pipe laid in it — but never over.
		expect(shared).toBeLessThan(summed);
		expect(sharedTrenchM(grid, [manifold.runs[0].net])).toBeCloseTo(manifold.runs[0].lengthM, 9);
	});

	it('is exactly the pipe length for a single run, and zero for nothing', () => {
		expect(sharedTrenchM(grid, [])).toBe(0);
		expect(sharedTrenchM(grid, [null, undefined])).toBe(0);
	});

	it('skips a network laid on a different raster rather than guessing', () => {
		// The drip nets have their own grids; dripline in a bed is not trench.
		expect(sharedTrenchM(grid, plan.dripNets)).toBe(0);
	});
});

describe('laterals open at the valve box', () => {
	it('starts each station’s run at its own box, not at the tap', () => {
		const sprinklerStations = lateralStations(stations, plan.sprinklers);
		const routed = routeLaterals(sprinklerStations, sampleYard, { seed: 1, manifold });
		expect(routed.length).toBeGreaterThan(0);
		for (const lateral of routed) {
			const box = valveBoxOf(manifold, lateral.stationId)!;
			expect(lateral.net, lateral.stationId).not.toBeNull();
			expect(lateral.net!.source, lateral.stationId).toEqual(box.cell);
		}
		// Two boxes means the runs do NOT all share one source cell.
		if (manifold.boxes.length > 1) {
			expect(new Set(routed.map((l) => JSON.stringify(l.net!.source))).size).toBeGreaterThan(1);
		}
	});
});

describe('a yard with nothing to dig', () => {
	const paved: Yard = {
		id: 'y-paved',
		name: 'All paving',
		size: [10, 10],
		plots: [{ id: 'slab', name: 'Slab', kind: 'paving', ring: rectRing(0, 0, 10, 10) }],
		poc: [5, 5],
		supplyLpm: 30,
		soil: 'loam'
	};

	it('says so in plain words instead of inventing a manifold', () => {
		const works = planManifold(stations, plan.sprinklers, plan.dripNets, paved);
		expect(works.boxes).toEqual([]);
		expect(works.runs).toEqual([]);
		expect(works.notes.join(' ')).toContain('may be buried');
	});

	it('has no manifold at all when there are no valves yet', () => {
		const works = planManifold([], [], [], sampleYard);
		expect(works.boxes).toEqual([]);
		expect(works.notes.join(' ')).toContain('no valves yet');
	});
});

describe('emptyManifold', () => {
	it('answers every question with "no boxes yet"', () => {
		const none = emptyManifold(sampleYard);
		expect(none.boxes).toEqual([]);
		expect(mainlineM(none)).toBe(0);
		expect(trenchPathM(none, 'z-front-s1')).toBe(0);
		expect(valveBoxOf(none, 'z-front-s1')).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// The whole supply story, end to end on the sample yard (T-009-02 AC).
// ---------------------------------------------------------------------------

describe('the sample yard, tap to head', () => {
	const lateralSystems = plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, sampleYard));

	it('audits every station, and anything it flags is named', { timeout: 60_000 }, () => {
		expect(lateralSystems.length).toBeGreaterThan(0);
		for (const system of lateralSystems) {
			const audit = auditLateral(system, sampleYard, VALVE_KPA);
			expect(audit.worstPath.nodeId, system.zoneId).not.toBe('');
			expect(audit.worstPath.lengthM, system.zoneId).toBeGreaterThan(0);
			// Either the run passes, or every complaint says which station it is
			// about, which part, and what a person should do about it.
			for (const violation of audit.violations) {
				expect(violation.zoneId).toBe(system.zoneId);
				expect(violation.nodeId, violation.message).toBeTruthy();
				expect(violation.message.length).toBeGreaterThan(20);
			}
		}
	});

	it('bills pipe within 10% of the pipe the solver actually laid', { timeout: 60_000 }, () => {
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const bom = billOfMaterials(plan, systems, { lateralSystems, manifold });

		// The list counts meters off the materialized segments; the solver counts
		// them off the cells it laid. Two different paths to the same number.
		const rows = stationPipeMeters({ lateralSystems, manifold });
		const billedLateralM = rows.reduce((sum, row) => sum + row.lateralM, 0);
		const laidLateralM = plan.laterals.reduce((n, l) => n + (l.net?.tubingM ?? 0), 0);
		expect(laidLateralM).toBeGreaterThan(0);
		expect(Math.abs(billedLateralM - laidLateralM)).toBeLessThanOrEqual(0.1 * laidLateralM);

		const laidMainlineM = manifold.runs.reduce((n, run) => n + (run.net?.tubingM ?? 0), 0);
		expect(Math.abs(mainlineM(manifold) - laidMainlineM)).toBeLessThanOrEqual(0.1 * laidMainlineM);

		// And the lines themselves buy those meters with the standard allowance.
		const lateral = bom.find((l) => l.item === 'lateral-19mm')!;
		expect(lateral.unit).toBe('m');
		expect(lateral.quantity).toBeGreaterThanOrEqual(billedLateralM);
		expect(lateral.spec).toContain(rows[0].stationId);
		const main = bom.find((l) => l.item === 'mainline')!;
		expect(main.quantity).toBeGreaterThanOrEqual(mainlineM(manifold));
	});

	it('quotes the trench once, and says pipe and wire share it', { timeout: 60_000 }, () => {
		const bom = billOfMaterials(plan, [], { lateralSystems, manifold });
		const trench = bom.find((l) => l.item === TRENCH_ITEM)!;
		expect(trench.category).toBe('pipe');
		expect(trench.unit).toBe('m');
		expect(trench.spec).toContain('pipe and wire share the trench');

		const nets = [...manifold.runs.map((r) => r.net), ...plan.laterals.map((l) => l.net)];
		const summed = nets.reduce((n, net) => n + (net?.tubingM ?? 0), 0);
		expect(trench.quantity).toBe(Math.ceil(sharedTrenchM(manifold.grid, nets)));
		// Shared, so less ground is opened than there is pipe to put in it.
		expect(trench.quantity).toBeLessThan(summed);
	});
});

/**
 * The yard where a box over a tee still pays: forty meters of lawn, the tap at
 * one end and three tree wells at the other, a shed in the middle for the main
 * to go round, and no paving anywhere to cross on grade. The same constructed
 * fixture tap-in.test.ts uses, kept here so this module's own naming contract
 * has a box to check.
 */
const farLawnYard: Yard = {
	id: 'far-lawn',
	name: 'Far lawn',
	size: [40, 14],
	plots: [
		{ id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(0, 0, 40, 14) },
		{ id: 'shed', name: 'Shed', kind: 'structure', ring: rectRing(12, 0, 10, 8) },
		{ id: 'near-bed', name: 'Near bed', kind: 'bed', ring: rectRing(3, 1, 4, 4) },
		{ id: 'far-w1', name: 'Far well 1', kind: 'tree-well', ring: rectRing(30, 1, 1.6, 1.6) },
		{ id: 'far-w2', name: 'Far well 2', kind: 'tree-well', ring: rectRing(33, 1, 1.6, 1.6) },
		{ id: 'far-w3', name: 'Far well 3', kind: 'tree-well', ring: rectRing(36, 1, 1.6, 1.6) }
	],
	poc: [1, 7],
	supplyLpm: 30,
	soil: 'loam'
};
const farLawnZones: Hydrozone[] = [
	{
		id: 'z-near',
		name: 'Near bed',
		method: 'drip',
		plotIds: ['near-bed'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	},
	{
		id: 'z-far',
		name: 'Far trees',
		method: 'drip',
		plotIds: ['far-w1', 'far-w2', 'far-w3'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	}
];

describe('a box over a tee, on the yard that still buys one', () => {
	const farPlan = buildPlan(farLawnYard, farLawnZones, { seed: 1 });
	const homeBoxes = farPlan.manifold.boxes.filter((box) => !box.remote);

	it('gives it its own name, and remembers where it came from', () => {
		const remote = farPlan.manifold.boxes.filter((b) => b.remote);
		expect(remote.length).toBeGreaterThan(0);
		for (const box of remote) {
			expect(box.id, box.id).toMatch(/^box-r\d+$/);
			expect(isDiggable(box.at, farLawnYard), box.id).toBe(true);
			// It knows what the water travels to reach it and which box by the tap
			// its solenoid left, because both are decisions a reader may re-ask.
			expect(box.tapInAtM, box.id).toBeGreaterThan(0);
			expect(
				homeBoxes.map((b) => b.id),
				box.id
			).toContain(box.homeBoxId);
		}
	});
});
