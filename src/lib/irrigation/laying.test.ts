/**
 * What a meter costs (T-022-01).
 *
 * `installerScore` priced pipe in plain meters: one meter, one unit, wherever
 * it went. Three meters of the same ½″ poly are not the same morning's work —
 * one is a trench, one is a sleeve under the front path, one is dripline
 * unrolled down a bed with mulch raked back over it — and until the score
 * could tell them apart it could not weigh "tube overland" against "manifold
 * in the trench", which is the choice T-022-02 has to make.
 *
 * What is checked here: the four prices and the order they have to be in; the
 * one definition of which ground a run is in (`layingContext`), rule by rule;
 * that a tally PARTITIONS the meters it was given rather than rounding them
 * about; that the score charges the contexts and still prices a yard-less
 * network exactly as it always did; and that the parts list's laying line and
 * its meters-by-class lines are two columns of one number, summed both ways.
 */
import { describe, expect, it } from 'vitest';
import {
	DIG_COST_PER_M,
	LAYING_CELL_M,
	LAYING_COST_PER_M,
	SLEEVE_COST_PER_M,
	SURFACE_COST_PER_M,
	TEE_IN_ASSEMBLY,
	layingContext,
	layingCostM,
	layingMeters,
	layingNote,
	layingTotalM,
	polylineLaying
} from './laying';
import type { LaidRun } from './laying';
import { GRAIN_CELL_M } from './grain';
import { TRENCH_CELL_M } from './manifold';
import { rectRing } from './geometry';
import { E, W } from './types';
import type { DripCell, DripNetwork, GridSpec, Vec2, Yard } from './types';
import { OPEN_TRENCH, installerScore, laidM, networkLaying } from './wfc';
import { tautNetworkM } from './taut';
import { PASS_SETUP_COST } from './passes';
import { LAYING_ITEM, billOfMaterials, layingAccount } from './bom';
import { materialize } from './materialize';
import { MAINLINE_LABEL, mainlineM } from './manifold';
import { buildPlan } from './plan';
import { MIN_JUNCTION_SPACING_M, junctionsOf } from './repair';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

// ---------------------------------------------------------------------------
// The price list
// ---------------------------------------------------------------------------

describe('what a meter costs to lay', () => {
	it('puts the three per-meter prices in the order an installer would', () => {
		expect(SURFACE_COST_PER_M).toBe(0.3);
		expect(DIG_COST_PER_M).toBe(3);
		expect(SLEEVE_COST_PER_M).toBe(6);
		// A sleeve is the dig plus a second trade; on-grade is not a dig at all.
		expect(SLEEVE_COST_PER_M).toBe(2 * DIG_COST_PER_M);
		expect(SURFACE_COST_PER_M).toBeLessThan(1);
		expect(DIG_COST_PER_M).toBeGreaterThan(1);
		expect(LAYING_COST_PER_M).toEqual({
			dig: DIG_COST_PER_M,
			sleeve: SLEEVE_COST_PER_M,
			surface: SURFACE_COST_PER_M
		});
	});

	it('prices a tap-in as a lump worth about eight meters of trench', () => {
		expect(TEE_IN_ASSEMBLY).toBe(25);
		// The whole reason it is worth having: cutting a live main is not
		// something you do for a couple of meters of saved digging.
		expect(TEE_IN_ASSEMBLY / DIG_COST_PER_M).toBeCloseTo(8.33, 2);
		expect(TEE_IN_ASSEMBLY).toBeGreaterThan(4 * DIG_COST_PER_M);
	});

	it('reads the ground on the same raster the trenches and the grain do', () => {
		expect(LAYING_CELL_M).toBe(TRENCH_CELL_M);
		expect(LAYING_CELL_M).toBe(GRAIN_CELL_M);
	});
});

// ---------------------------------------------------------------------------
// The one definition: which ground is this run in?
// ---------------------------------------------------------------------------

/**
 * A ten-meter square with one of everything the rule reads: a bed in the top
 * left, a lawn in the top right, a paved path across the bottom, and a band of
 * plain unplanted dirt between the bed and the lawn.
 */
const groundYard: Yard = {
	id: 'y-ground',
	name: 'one of each ground',
	size: [10, 10],
	poc: [0, 0],
	supplyLpm: 20,
	soil: 'loam',
	plots: [
		{ id: 'bed', name: 'the bed', kind: 'bed', ring: rectRing(0, 0, 4, 4) },
		{ id: 'lawn', name: 'the lawn', kind: 'lawn', ring: rectRing(6, 0, 4, 4) },
		{ id: 'path', name: 'the path', kind: 'paving', ring: rectRing(0, 6, 10, 1) }
	]
};

/** A short piece of drip lateral sitting at one point. */
const at = (p: Vec2, cls: LaidRun['class'] = 'lateral-13mm'): LaidRun => ({
	class: cls,
	from: p,
	to: p
});

describe('layingContext', () => {
	it('digs every pressurized meter, whatever ground it is over', () => {
		// Standing in the middle of the bed, which would be on-grade for drip.
		expect(layingContext(at([2, 2], 'mainline'), groundYard)).toBe('dig');
		expect(layingContext(at([2, 2], 'lateral-19mm'), groundYard)).toBe('dig');
		// And the drip lateral standing in the same spot does not.
		expect(layingContext(at([2, 2]), groundYard)).toBe('surface');
	});

	it('lays drip on grade inside a bed and in a tree well', () => {
		expect(layingContext(at([2, 2]), groundYard)).toBe('surface');
		expect(layingContext(at([1, 3.5], 'drip-tape'), groundYard)).toBe('surface');
		const withWell: Yard = {
			...groundYard,
			plots: [
				...groundYard.plots,
				{ id: 'well', name: 'the maple', kind: 'tree-well', ring: rectRing(8, 8, 1.5, 1.5) }
			]
		};
		expect(layingContext(at([8.75, 8.75]), withWell)).toBe('surface');
	});

	it('sleeves what crosses a lawn', () => {
		// Unchanged, and now the only sleeve a low-pressure line can earn: a lawn
		// is mown, aerated and spiked, and a bare line under it is a line
		// somebody eventually puts a fork through.
		expect(layingContext(at([8, 2]), groundYard)).toBe('sleeve');
	});

	it('lays a low-pressure line ON hard standing, and digs the dirt beside it', () => {
		// Re-pinned this session: drip is LOW-PRESSURE end to end, and a
		// low-pressure line crosses unflagged hard standing ON GRADE — pinned at
		// the edges, nothing dug for it (keep-out.ts `isLayable`). So the path is
		// `surface` and not a sleeve, and the sleeve band that used to overhang
		// its edge went with it: a meter of bare dirt beside the path is dug like
		// any other meter of bare dirt, on both sides of the old band.
		expect(layingContext(at([5, 6.5]), groundYard)).toBe('surface');
		expect(layingContext(at([5, 6 - LAYING_CELL_M + 0.05]), groundYard)).toBe('dig');
		expect(layingContext(at([5, 6 - LAYING_CELL_M - 0.05]), groundYard)).toBe('dig');
	});

	it('still digs a pressurized run over that same hard standing', () => {
		// Rule 1 is untouched: the mainline and the 19 mm lateral hold line
		// pressure, live below frost and below a spade, and geometry never gets a
		// say. Only the low-pressure row of the table moved.
		expect(layingContext(at([5, 6.5], 'mainline'), groundYard)).toBe('dig');
		expect(layingContext(at([5, 6.5], 'lateral-19mm'), groundYard)).toBe('dig');
		expect(layingContext(at([8, 2], 'mainline'), groundYard)).toBe('dig');
	});

	it('digs plain unplanted dirt, which is what the score always charged', () => {
		expect(layingContext(at([5, 2]), groundYard)).toBe('dig');
	});

	it('reads a run at its own middle, which is why long runs get cut up', () => {
		// From deep in the bed to deep in the lawn: the midpoint is the bare
		// strip between them, and this answers for the midpoint and nothing else.
		const across: LaidRun = { class: 'lateral-13mm', from: [2, 2], to: [8, 2] };
		expect(layingContext(across, groundYard)).toBe('dig');
	});
});

// ---------------------------------------------------------------------------
// A tally partitions the meters it was given
// ---------------------------------------------------------------------------

describe('layingMeters', () => {
	it('splits one run across the grounds it really crosses', () => {
		const across = { class: 'lateral-13mm' as const, from: [2, 2] as Vec2, to: [8, 2] as Vec2 };
		const meters = layingMeters([across], groundYard);
		// Bed to x = 4, bare dirt to x = 6, lawn beyond: two meters of each.
		expect(meters.surface).toBeCloseTo(2, 9);
		expect(meters.dig).toBeCloseTo(2, 9);
		expect(meters.sleeve).toBeCloseTo(2, 9);
		expect(layingTotalM(meters)).toBeCloseTo(6, 9);
		expect(layingCostM(meters)).toBeCloseTo(
			2 * SURFACE_COST_PER_M + 2 * DIG_COST_PER_M + 2 * SLEEVE_COST_PER_M,
			9
		);
	});

	it('partitions whatever it is handed, to the meter', () => {
		const runs = [
			{ class: 'lateral-13mm' as const, from: [0.2, 0.2] as Vec2, to: [9.4, 7.3] as Vec2 },
			{ class: 'feeder-6mm' as const, from: [3, 1] as Vec2, to: [3, 3.4] as Vec2 },
			{ class: 'mainline' as const, from: [0, 9] as Vec2, to: [7, 9] as Vec2 }
		];
		const laid = runs.reduce(
			(sum, r) => sum + Math.hypot(r.to[0] - r.from[0], r.to[1] - r.from[1]),
			0
		);
		expect(layingTotalM(layingMeters(runs, groundYard))).toBeCloseTo(laid, 9);
	});

	it('reads a polyline the same way it reads the segments of one', () => {
		const line: Vec2[] = [
			[2, 2],
			[8, 2],
			[8, 8]
		];
		const asRuns = layingMeters(
			[
				{ class: 'lateral-13mm', from: line[0], to: line[1] },
				{ class: 'lateral-13mm', from: line[1], to: line[2] }
			],
			groundYard
		);
		expect(polylineLaying(line, 'lateral-13mm', groundYard)).toEqual(asRuns);
	});

	it('says what it found in words a person quoting the job would use', () => {
		const across = { class: 'lateral-13mm' as const, from: [2, 2] as Vec2, to: [8, 2] as Vec2 };
		expect(layingNote(layingMeters([across], groundYard))).toBe(
			'dig 2.0 m, sleeve 2.0 m, lay 2.0 m on grade'
		);
		expect(layingNote({ dig: 0, sleeve: 0, surface: 0 })).toBe('nothing to lay');
	});
});

// ---------------------------------------------------------------------------
// The score charges the contexts
// ---------------------------------------------------------------------------

/**
 * A straight eight-cell run along the top of the yard, laid on a 0.5 m grid so
 * its cell centers sit at y = 0.25 and x = 0.25 … 3.75 — inside the bed of
 * `groundYard`, and inside the lawn of the yard below it. Its taut polyline is
 * one 3.5 m line, which is what the score prices.
 */
const RUN_CELLS = 8;
const runGrid: GridSpec = { origin: [0, 0], cellM: 0.5, cols: RUN_CELLS, rows: 1 };
const straightRun = (): DripNetwork => {
	const cells: DripCell[] = [];
	for (let c = 0; c < RUN_CELLS; c++) {
		const connections = (c > 0 ? W : 0) | (c < RUN_CELLS - 1 ? E : 0);
		cells.push({ col: c, row: 0, connections, band: c, emitter: c === RUN_CELLS - 1 });
	}
	return {
		zoneId: 'z',
		grid: runGrid,
		source: { col: 0, row: 0 },
		cells,
		emitterLph: 4,
		tubingM: (RUN_CELLS - 1) * 0.5,
		tautM: (RUN_CELLS - 1) * 0.5,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
};

/** The same square yard with the run's ground turned into a lawn instead. */
const lawnYard: Yard = {
	...groundYard,
	plots: [{ id: 'lawn', name: 'the lawn', kind: 'lawn', ring: rectRing(0, 0, 4, 4) }]
};

/** …and with nothing on it at all: plain dirt, the ordinary trench. */
const bareYard: Yard = { ...groundYard, plots: [] };

describe('installerScore with the ground in hand', () => {
	const net = straightRun();
	const RUN_M = (RUN_CELLS - 1) * 0.5;

	it('prices a network with no yard behind it exactly as it always did', () => {
		// Every meter a plain meter is what this score charged before T-022-01,
		// and a caller with no ground to read still gets that number.
		expect(installerScore(net, undefined, undefined, undefined, undefined, undefined)).toBe(
			installerScore(net)
		);
		expect(laidM(net)).toBeCloseTo(RUN_M, 9);
	});

	it('charges the bed meters on grade and the lawn meters as a sleeve', () => {
		const plain = installerScore(net);
		const inBed = installerScore(net, undefined, undefined, undefined, undefined, groundYard);
		const inLawn = installerScore(net, undefined, undefined, undefined, undefined, lawnYard);
		const onDirt = installerScore(net, undefined, undefined, undefined, undefined, bareYard);
		// Since T-024-01 a score that knows the ground also counts the SETUPS
		// (passes.ts): this run is one straight machinable cut wherever it is
		// trenched, so lawn and open dirt each carry one `PASS_SETUP_COST` and
		// the bed — dripline unrolled on the mulch, no machine — carries none.
		expect(inBed).toBeCloseTo(plain - RUN_M + RUN_M * SURFACE_COST_PER_M, 9);
		expect(inLawn).toBeCloseTo(plain - RUN_M + RUN_M * SLEEVE_COST_PER_M + PASS_SETUP_COST, 9);
		expect(onDirt).toBeCloseTo(plain - RUN_M + RUN_M * DIG_COST_PER_M + PASS_SETUP_COST, 9);
		// Which is the ordering the whole ticket is about: the same pipe is
		// cheapest unrolled in a bed and dearest sleeved under turf.
		expect(inBed).toBeLessThan(onDirt);
		expect(onDirt).toBeLessThan(inLawn);
	});

	it('charges a meter somebody else already dug once, not twice', () => {
		const open = new Uint8Array(RUN_CELLS).fill(OPEN_TRENCH);
		const fresh = installerScore(net, undefined, undefined, undefined, undefined, bareYard);
		const shared = installerScore(net, undefined, open, undefined, undefined, bareYard);
		// The credit is the shared cells at what this run would have paid for
		// them — so a shared meter is free and never worth more than it cost.
		// Capped (T-026-03) at what digging this run's OWN meters comes to: the
		// cells are one more than the meters between them, and without the cap
		// that extra cell is credit for pipe nobody laid. The trencher setup
		// goes with it — ground standing open is nobody's pass (wfc.ts
		// `machinePrice`) — and those two together are the whole of the saving.
		expect(fresh - shared).toBeCloseTo(RUN_M * DIG_COST_PER_M + PASS_SETUP_COST, 9);
		expect(RUN_CELLS * runGrid.cellM * DIG_COST_PER_M).toBeGreaterThan(RUN_M * DIG_COST_PER_M);
	});

	it('rides a trench to free and never past it', () => {
		// The whole run in ground somebody else opened. Its pipe comes off the
		// bill down to the last meter and no further, and so does the setup:
		// what is left is the fittings and the depth, which sharing a trench
		// never paid for. Never below zero — a network cannot be paid to exist.
		const open = new Uint8Array(RUN_CELLS).fill(OPEN_TRENCH);
		const fresh = installerScore(net, undefined, undefined, undefined, undefined, bareYard);
		const shared = installerScore(net, undefined, open, undefined, undefined, bareYard);
		expect(shared).toBeGreaterThanOrEqual(0);
		expect(shared).toBeCloseTo(fresh - RUN_M * DIG_COST_PER_M - PASS_SETUP_COST, 9);
		expect(shared).toBeLessThan(RUN_M);
	});

	it('credits a surface run nothing: nobody dug for dripline on mulch', () => {
		// The same run unrolled in a bed. Sharing a trench saves the digging,
		// and a line laid on grade never had any to save — so the ground being
		// open under it is worth exactly nothing to it.
		const open = new Uint8Array(RUN_CELLS).fill(OPEN_TRENCH);
		const fresh = installerScore(net, undefined, undefined, undefined, undefined, groundYard);
		const shared = installerScore(net, undefined, open, undefined, undefined, groundYard);
		expect(fresh - shared).toBeCloseTo(0, 9);
	});

	it('totals a network’s laying at exactly the meters it lays', () => {
		expect(layingTotalM(networkLaying(net, groundYard))).toBeCloseTo(laidM(net), 9);
		expect(layingTotalM(networkLaying(net, groundYard))).toBeCloseTo(tautNetworkM(net), 9);
	});
});

// ---------------------------------------------------------------------------
// The parts list: two columns of one number
// ---------------------------------------------------------------------------

describe('the parts list speaks installer', () => {
	it('lays exactly the meters it buys, summed both ways', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const supply = { manifold: plan.manifold };
		const account = layingAccount(plan, systems, supply);

		// Way one: off the materialized parts and the mainline — the same
		// meters the pipe lines of the list are quoted from.
		const partsM =
			systems.reduce((sum, s) => sum + s.segments.reduce((n, seg) => n + seg.lengthM, 0), 0) +
			mainlineM(plan.manifold);
		expect(layingTotalM(account.total)).toBeCloseTo(partsM, 6);

		// Way two: off the taut polylines the networks are really laid as, less
		// the junction nudge (T-023-02, repair.ts). Materialization slides a
		// junction the raster left stacked on its neighbour a few centimeters
		// further along its pipe so both can be dug out and repaired, and the
		// pipe feeding a fitting that moved is not the length the raster
		// measured. The nudge is bounded by the spacing itself — one per
		// junction, never more than MIN_JUNCTION_SPACING_M of pipe apiece — so
		// the two columns still say the same thing to within what was moved.
		const tautM = plan.dripNets.reduce((sum, net) => sum + tautNetworkM(net), 0);
		const nudgeM = MIN_JUNCTION_SPACING_M * systems.reduce((n, s) => n + junctionsOf(s).length, 0);
		const dripBilledM = account.byNetwork
			.filter((row) => plan.dripNets.some((net) => net.zoneId === row.id))
			.reduce((sum, row) => sum + layingTotalM(row.meters), 0);
		expect(Math.abs(dripBilledM - tautM)).toBeLessThanOrEqual(nudgeM);

		// And the line on the list says the same thing in words.
		const bom = billOfMaterials(plan, systems, supply);
		const line = bom.find((l) => l.item === LAYING_ITEM)!;
		expect(line.category).toBe('pipe');
		expect(line.unit).toBe('m');
		expect(line.quantity).toBe(Math.ceil(layingTotalM(account.total)));
		expect(line.spec).toContain(layingNote(account.total));
		for (const row of account.byNetwork) expect(line.spec).toContain(row.id);
	});

	it('digs every meter of the pressurized half by definition', () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const account = layingAccount(plan, systems, { manifold: plan.manifold });
		const main = account.byNetwork.find((row) => row.id === MAINLINE_LABEL)!;
		expect(main.meters.sleeve).toBe(0);
		expect(main.meters.surface).toBe(0);
		expect(main.meters.dig).toBeCloseTo(mainlineM(plan.manifold), 9);
	});

	it('has nothing to say about a plan with no pipe on it', () => {
		const bare = { ...sampleYard, plots: [] };
		const plan = { ...buildPlan(sampleYard, sampleZones, { seed: 1 }), yard: bare };
		const account = layingAccount(plan, [], {});
		expect(layingTotalM(account.total)).toBe(0);
		expect(account.byNetwork).toEqual([]);
	});
});
