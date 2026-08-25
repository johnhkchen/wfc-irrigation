/**
 * Shared trenches, checked two ways: the bookkeeping on a raster small enough
 * to count by hand, and the whole sample yard dug twice — once with every run
 * a stranger to the last, once in sequence over ground already open.
 */
import { describe, expect, it } from 'vitest';
import {
	SHARES_NAMED,
	openGround,
	openGroundMask,
	recordTrench,
	trenchLedger,
	trenchSharingNote
} from './trenches';
import {
	BESIDE_TRENCH,
	OPEN_TRENCH,
	SHARED_TRENCH_WEIGHT,
	sharedGroundWeights,
	validateNetwork
} from './wfc';
import { SHARED_COST, OPEN_COST } from './steiner';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { MAINLINE_LABEL, WIRE_LABEL, planManifold, sharedTrenchM, trenchGrid } from './manifold';
import {
	buildLateralInput,
	lateralOrder,
	lateralStations,
	materializeLaterals,
	routeLaterals,
	stationFlowLpm
} from './laterals';
import { auditLateral } from './hydraulic-audit';
import { billOfMaterials, TRENCH_ITEM, trenchAccount } from './bom';
import { E, W } from './types';
import type { DripCell, DripNetwork, GridSpec } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

const SEED = 1;

/** What the manifold sees at its inlet, kPa — the same figure T-009-02 audits on. */
const VALVE_KPA = 300;

// ---------------------------------------------------------------------------
// The bookkeeping, on a raster you can count by hand
// ---------------------------------------------------------------------------

const grid: GridSpec = { origin: [0, 0], cellM: 0.5, cols: 8, rows: 8 };

/** A straight west-to-east run along one row, as a network on `grid`. */
function rowRun(row: number, fromCol: number, toCol: number, id = 'run'): DripNetwork {
	const cells: DripCell[] = [];
	for (let col = fromCol; col <= toCol; col++) {
		cells.push({
			col,
			row,
			band: col - fromCol,
			connections: (col > fromCol ? W : 0) | (col < toCol ? E : 0),
			emitter: col === toCol
		});
	}
	return {
		zoneId: id,
		grid,
		source: { col: fromCol, row },
		cells,
		tubingM: (toCol - fromCol) * grid.cellM,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		emitterLph: 4,
		attempts: 1,
		notes: []
	};
}

describe('the ledger', () => {
	it('counts a meter two runs both follow exactly once, and says who shares it', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(2, 1, 5));
		recordTrench(ground, 'z-b-s1', rowRun(2, 3, 7));

		const ledger = trenchLedger(ground);
		// Six edges in the union (col 1..7), two of them (3-4, 4-5) under both runs.
		expect(ledger.totalM).toBeCloseTo(3, 9);
		expect(ledger.sharedM).toBeCloseTo(1, 9);
		expect(ledger.soleM).toBeCloseTo(2, 9);
		expect(ledger.shares).toEqual([{ owners: ['z-a-s1', 'z-b-s1'], meters: 1 }]);
		expect(trenchSharingNote(ledger)).toContain('1.0 m shared by z-a-s1 and z-b-s1');
	});

	it('says nothing about sharing when nothing is shared', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(1, 0, 3));
		recordTrench(ground, 'z-b-s1', rowRun(5, 0, 3));
		const ledger = trenchLedger(ground);
		expect(ledger.totalM).toBeCloseTo(3, 9);
		expect(ledger.sharedM).toBe(0);
		expect(ledger.shares).toEqual([]);
		expect(trenchSharingNote(ledger)).toBe('');
	});

	it('names one run once however many times it is recorded', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(2, 1, 5));
		recordTrench(ground, 'z-a-s1', rowRun(2, 1, 5));
		const ledger = trenchLedger(ground);
		expect(ledger.sharedM).toBe(0);
		expect([...ground.edges.values()][0]).toEqual(['z-a-s1']);
	});

	it('counts a run laid on another raster as no trench at all', () => {
		const ground = openGround(grid);
		const fine = { ...rowRun(2, 1, 5), grid: { ...grid, cellM: 0.4 } };
		recordTrench(ground, 'the drip line', fine);
		expect(trenchLedger(ground).totalM).toBe(0);
		expect(ground.cells.size).toBe(0);
	});

	it('names at most a handful of stretches and counts the rest', () => {
		const ground = openGround(grid);
		// Five distinct pairs, each sharing a different row.
		for (let row = 0; row < 5; row++) {
			recordTrench(ground, `z-a-s${row}`, rowRun(row, 0, 3));
			recordTrench(ground, `z-b-s${row}`, rowRun(row, 2, 5));
		}
		const ledger = trenchLedger(ground);
		expect(ledger.shares.length).toBe(5);
		const note = trenchSharingNote(ledger);
		expect(note).toContain(`and ${5 - SHARES_NAMED} more shared stretches`);
	});
});

describe('the mask a later solve reads', () => {
	it('is the trench itself, then the ground beside it, then nothing', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(3, 2, 5));
		const mask = openGroundMask(ground, grid);
		const at = (col: number, row: number): number => mask[row * grid.cols + col];

		expect(at(3, 3)).toBe(OPEN_TRENCH); // in the trench
		expect(at(3, 2)).toBe(BESIDE_TRENCH); // one cell north of it
		expect(at(1, 2)).toBe(BESIDE_TRENCH); // diagonally off its west end
		expect(at(3, 1)).toBe(0); // two cells out: fresh ground
		expect(at(0, 7)).toBe(0);
	});

	it('is all zeroes before anything is dug', () => {
		const mask = openGroundMask(openGround(grid), grid);
		expect(mask.every((v) => v === 0)).toBe(true);
	});

	it('finds the same corridor from a finer raster', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(3, 2, 5));
		// A drip zone solves at 0.4 m; the corridor is the same ground even so.
		const fine: GridSpec = { origin: [0, 0], cellM: 0.4, cols: 10, rows: 10 };
		const mask = openGroundMask(ground, fine);
		expect(mask.some((v) => v === OPEN_TRENCH)).toBe(true);
		// Row 3 of the coarse grid spans y 1.5..2.0 m, which is row 4 at 0.4 m.
		expect(mask[4 * fine.cols + 4]).toBe(OPEN_TRENCH);
	});

	it('multiplies the caller’s own shaping rather than replacing it', () => {
		const ground = openGround(grid);
		recordTrench(ground, 'z-a-s1', rowRun(3, 2, 5));
		const mask = openGroundMask(ground, grid);
		// A slope-shaped base: every direction of every cell already depressed.
		const base = new Float32Array(grid.cols * grid.rows * 4).fill(0.4);
		const w = sharedGroundWeights(grid, mask, base);
		const at = (col: number, row: number): number => w[(row * grid.cols + col) * 4];

		expect(at(3, 3)).toBeCloseTo(0.4 * SHARED_TRENCH_WEIGHT, 6); // in the trench
		expect(at(3, 2)).toBeCloseTo(0.4 * SHARED_TRENCH_WEIGHT, 6); // beside it
		expect(at(3, 1)).toBeCloseTo(0.4, 6); // fresh ground, untouched
		// The caller's own array is left alone (Float32 rounds 0.4, so compare loosely).
		expect(base.every((v) => Math.abs(v - 0.4) < 1e-6)).toBe(true);
	});

	it('is a preference the solver pays for, not a rule', () => {
		// The two numbers this ticket turns on, said out loud so a change to
		// either one has to be deliberate.
		expect(SHARED_TRENCH_WEIGHT).toBe(2.5);
		expect(SHARED_COST).toBeLessThan(OPEN_COST);
	});
});

// ---------------------------------------------------------------------------
// The sample yard, dug twice
// ---------------------------------------------------------------------------

/** The yard routed in sequence over shared ground — what `buildPlan` ships. */
const shared = buildPlan(sampleYard, sampleZones, { seed: SEED });
const stations = buildStations(
	shared.sprinklers,
	shared.dripNets,
	effectiveSupplyLpm(sampleYard),
	SEED
);
const sprinklerStations = lateralStations(stations, shared.sprinklers);

/**
 * The control: the same yard, the same seed, the same valves in the same
 * boxes — every run routed as a stranger by the banded-WFC solver, which is
 * what this planner did before T-011-03.
 *
 * `router: 'wfc'` is not decoration. Since T-013-02 a supply run is laid by
 * the deterministic router, so a control left on the default would be the new
 * planner minus its sharing, not the old planner. The pre-T-011-03 yard is the
 * sampler's yard, and that is what the reduction below is measured against.
 */
const controlManifold = planManifold(stations, shared.sprinklers, shared.dripNets, sampleYard, {
	seed: SEED,
	router: 'wfc'
});
const controlLaterals = routeLaterals(sprinklerStations, sampleYard, {
	seed: SEED,
	manifold: controlManifold,
	router: 'wfc'
});

const trenchM = (g: GridSpec, nets: readonly (DripNetwork | null)[]): number =>
	sharedTrenchM(g, nets);

const controlNets = [
	...controlManifold.runs.map((run) => run.net),
	...controlLaterals.map((lateral) => lateral.net)
];
const sharedNets = [
	...shared.manifold.runs.map((run) => run.net),
	...shared.laterals.map((lateral) => lateral.net)
];

describe('the sample yard, dug in sequence', () => {
	it('opens at least 15% less ground than the same yard routed as strangers', () => {
		const before = trenchM(controlManifold.grid, controlNets);
		const after = trenchM(shared.manifold.grid, sharedNets);
		expect(before).toBeGreaterThan(0);
		expect(after).toBeLessThanOrEqual(0.85 * before);
	});

	it('still lays a valid network for every valve', () => {
		expect(shared.laterals.length).toBe(sprinklerStations.length);
		for (const lateral of shared.laterals) {
			const station = sprinklerStations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, sampleYard, {
				seed: SEED,
				manifold: shared.manifold
			});
			expect(lateral.net, lateral.stationId).not.toBeNull();
			expect(validateNetwork(lateral.net!, input, sampleYard), lateral.stationId).toEqual([]);
		}
		for (const run of shared.manifold.runs) {
			if (!run.net) continue;
			expect(run.net.cells.length, `${run.fromId} -> ${run.toId}`).toBeGreaterThan(0);
		}
	});

	it('audits every station, and anything it flags is named', { timeout: 60_000 }, () => {
		const systems = shared.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, sampleYard));
		expect(systems.length).toBeGreaterThan(0);
		for (const system of systems) {
			const audit = auditLateral(system, sampleYard, VALVE_KPA);
			expect(audit.worstPath.nodeId, system.zoneId).not.toBe('');
			expect(audit.worstPath.lengthM, system.zoneId).toBeGreaterThan(0);
			for (const violation of audit.violations) {
				expect(violation.zoneId).toBe(system.zoneId);
				expect(violation.nodeId, violation.message).toBeTruthy();
				expect(violation.message.length).toBeGreaterThan(20);
			}
		}
	});

	it('digs thirstiest valve first, and lists the runs in the caller’s order', () => {
		const order = lateralOrder(sprinklerStations).map((s) => s.id);
		const flows = lateralOrder(sprinklerStations).map(stationFlowLpm);
		for (let i = 1; i < flows.length; i++) expect(flows[i]).toBeLessThanOrEqual(flows[i - 1]);
		expect(new Set(order)).toEqual(new Set(sprinklerStations.map((s) => s.id)));
		expect(shared.laterals.map((l) => l.stationId)).toEqual(sprinklerStations.map((s) => s.id));
	});

	it('says in the run’s own notes that it was offered open ground', () => {
		const notes = shared.laterals.flatMap((lateral) => lateral.net?.notes ?? []);
		expect(notes.some((note) => note.includes('trench sharing on'))).toBe(true);
	});
});

describe('the parts list', () => {
	const bom = billOfMaterials(shared, [], {
		lateralSystems: shared.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, sampleYard)),
		manifold: shared.manifold
	});
	const trench = bom.find((line) => line.item === TRENCH_ITEM)!;

	it('quotes the ground once and names who is sharing it', () => {
		const ledger = trenchAccount(shared, shared.manifold);
		expect(trench.quantity).toBe(Math.ceil(ledger.totalM));
		expect(trench.spec).toContain('pipe and wire share the trench');
		expect(ledger.sharedM).toBeGreaterThan(0);
		expect(trench.spec).toContain('shared by');
	});

	it('puts the wire in the mainline’s trench rather than a trench of its own', () => {
		const ledger = trenchAccount(shared, shared.manifold);
		const wire = ledger.shares.find((share) => share.owners.includes(WIRE_LABEL))!;
		expect(wire).toBeDefined();
		expect(wire.owners).toContain(MAINLINE_LABEL);
		// The wire adds no meters: drop it and the total is the same.
		const ground = openGround(shared.manifold.grid);
		for (const run of shared.manifold.runs) recordTrench(ground, MAINLINE_LABEL, run.net);
		for (const lateral of shared.laterals) recordTrench(ground, lateral.stationId, lateral.net);
		expect(trenchLedger(ground).totalM).toBeCloseTo(ledger.totalM, 9);
	});

	it('is less ground than the same list would have quoted before sharing', () => {
		expect(trench.quantity).toBeLessThan(Math.ceil(trenchM(controlManifold.grid, controlNets)));
	});
});

describe('the trench raster', () => {
	it('is the one the laterals and the mainline are both laid on', () => {
		const g = trenchGrid(sampleYard);
		expect(shared.manifold.grid).toEqual(g);
		for (const lateral of shared.laterals) expect(lateral.net?.grid).toEqual(g);
	});
});

describe('sharing is optional', () => {
	it('routes a yard with no open ground exactly as it always did', () => {
		expect(controlLaterals.every((lateral) => lateral.net !== null)).toBe(true);
		for (const lateral of controlLaterals) {
			const notes = lateral.net?.notes ?? [];
			expect(notes.some((note) => note.includes('trench sharing on'))).toBe(false);
		}
	});
});
