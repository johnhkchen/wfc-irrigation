/**
 * Supply routed in the open (T-019-01).
 *
 * Topology used to be chosen on the 4-connected grid, which measures a
 * rectilinear yard: a terminal priced its own tooth back to the trunk, every
 * tooth cost what a tooth costs, and the taut pass afterwards could straighten
 * a staircase but never un-choose a tooth. The route is now planned in
 * continuous space over ground that may be dug (freespace.ts, open-tree.ts)
 * and the grid validates what comes back.
 *
 * The control in every comparison here is the SAME router with the open plan
 * turned off (`openRoute: false`) — the same terminals, the same yard, the
 * same greedy-plus-refine tree, chosen on grid distances instead.
 */
import { describe, expect, it } from 'vitest';
import { CRESCENT_MARKS, crescentYard, crescentZones } from './fixtures/crescent-yard';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { TRENCH_CELL_M, trenchGrid } from './manifold';
import { diggableMask } from './keep-out';
import { layoutSprinklerZone } from './heads';
import { routeSupply } from './steiner';
import { buildOpenTree, openTreeLengthM, routeOpen } from './open-tree';
import { networkPolylines } from './taut';
import { classifyTautCorners, turnBetweenDeg } from './bends';
import { freeSpaceFor, meetAnglesDeg } from './freespace';
import { dist } from './geometry';
import { buildPlan } from './plan';
import { materializeLaterals } from './laterals';
import { auditLateral } from './hydraulic-audit';
import { installerScore, validateNetwork } from './wfc';
import type { DripInput } from './wfc';
import type { DripNetwork, Vec2, Yard } from './types';

const SEED = 5;
const VALVE_KPA = 400;

const crescent = crescentYard();
const grid = trenchGrid(crescent, TRENCH_CELL_M);
const passable = diggableMask(grid, crescent);

const cellOf = (p: Vec2): { col: number; row: number } => ({
	col: Math.floor((p[0] - grid.origin[0]) / grid.cellM),
	row: Math.floor((p[1] - grid.origin[1]) / grid.cellM)
});
const centerOf = (c: { col: number; row: number }): Vec2 => [
	grid.origin[0] + (c.col + 0.5) * grid.cellM,
	grid.origin[1] + (c.row + 0.5) * grid.cellM
];
const isPassable = (c: { col: number; row: number }): boolean =>
	c.col >= 0 &&
	c.col < grid.cols &&
	c.row >= 0 &&
	c.row < grid.rows &&
	passable[c.row * grid.cols + c.col] === 1;

/** One supply run's input: fixed terminals on the crescent yard's raster. */
function supplyInput(
	source: { col: number; row: number },
	emitters: { col: number; row: number }[]
): DripInput {
	return {
		zoneId: 'supply-under-test',
		grid,
		passable,
		source,
		emitters: emitters.map((c) => ({ col: c.col, row: c.row })),
		maxBands: 400,
		emitterLph: 0
	};
}

/** What a network really lays, in meters. */
const laidM = (net: DripNetwork): number => net.tautM ?? net.tubingM;

/**
 * Pairs of corners a real pipe cannot sweep, both turning about a right angle,
 * landing less than a meter apart — the staircase signature.
 */
function rightAngleKinkPairs(net: DripNetwork, yard: Yard, withinM = 1): number {
	let pairs = 0;
	for (const line of networkPolylines(net, yard)) {
		const kinds = classifyTautCorners('lateral-19mm', line, net.grid.cellM);
		const hard: number[] = [];
		for (let i = 1; i + 1 < line.length; i++) {
			if (kinds[i] !== 'fitting') continue;
			const turn = turnBetweenDeg(
				[line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]],
				[line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]]
			);
			if (turn >= 80) hard.push(i);
		}
		for (let k = 1; k < hard.length; k++)
			if (dist(line[hard[k - 1]], line[hard[k]]) < withinM) pairs++;
	}
	return pairs;
}

// ---------------------------------------------------------------------------
// The kidney lawn: a comb of teeth collapses to sweeps
// ---------------------------------------------------------------------------

describe('the kidney lawn, supplied', () => {
	const zone = crescentZones().find((z) => z.id === 'z-kidney-lawn')!;
	const heads = layoutSprinklerZone(zone, crescent).heads;
	const seen = new Set<string>();
	const terminals = heads
		.map((h) => cellOf(h.at))
		.filter((c) => {
			const key = `${c.col},${c.row}`;
			if (seen.has(key) || !isPassable(c)) return false;
			seen.add(key);
			return true;
		});
	const source = cellOf(crescent.poc);
	const shipped = routeSupply(supplyInput(source, terminals), { yard: crescent })!;
	const control = routeSupply(supplyInput(source, terminals), {
		yard: crescent,
		openRoute: false
	})!;

	it('has something to route: every head on the lawn is a terminal', () => {
		expect(terminals.length).toBeGreaterThan(8);
		expect(shipped).not.toBeNull();
		expect(control).not.toBeNull();
	});

	it('lays at most ninety-three hundredths of what the grid-routed control lays', () => {
		// Was nine tenths when junctions settled at the Fermat point on meters
		// alone. Junctions now settle on the installer's bill — meters plus the
		// twist and the setup a broken trunk costs (open-tree.ts junctionCost) —
		// and a straight trunk somebody tees off spends a little of the Fermat
		// saving to be one pull. The open plan still beats the grid comb by a
		// clear margin; it just no longer chases the last centimeter of tubing.
		expect(laidM(control)).toBeGreaterThan(0);
		expect(laidM(shipped)).toBeLessThanOrEqual(laidM(control) * 0.93);
	});

	it('leaves no pair of right-angle fittings inside a meter of each other', () => {
		expect(rightAngleKinkPairs(shipped, crescent)).toBe(0);
	});

	it('is still a tree on the grid, and so is the control', () => {
		expect(validateNetwork(shipped, supplyInput(source, terminals), crescent)).toEqual([]);
		expect(validateNetwork(control, supplyInput(source, terminals), crescent)).toEqual([]);
	});

	it('carries the continuous runs it was planned as', () => {
		expect(shipped.routes?.length ?? 0).toBeGreaterThan(0);
		expect(control.routes).toBeUndefined();
		for (const route of shipped.routes!) {
			expect(route.points.length).toBeGreaterThanOrEqual(2);
			expect(route.points[0]).toEqual(centerOf(route.from));
			expect(route.points[route.points.length - 1]).toEqual(centerOf(route.to));
		}
	});

	it('routes the same run twice, and does not read a seed', () => {
		const again = routeSupply(supplyInput(source, terminals), { yard: crescent })!;
		const reseeded = routeSupply(
			{ ...supplyInput(source, terminals), seed: SEED + 31 },
			{
				yard: crescent
			}
		)!;
		expect(JSON.stringify(again.cells)).toBe(JSON.stringify(shipped.cells));
		expect(JSON.stringify(again.routes)).toBe(JSON.stringify(shipped.routes));
		expect(JSON.stringify(reseeded.routes)).toBe(JSON.stringify(shipped.routes));
	});
});

// ---------------------------------------------------------------------------
// Three terminals on open ground meet at 120 degrees
// ---------------------------------------------------------------------------

describe('three terminals on open ground', () => {
	/** Nothing in the way anywhere: the one place a Fermat point is unobstructed. */
	const openYard: Yard = {
		id: 'open-triangle',
		name: 'Three terminals and nothing in the way',
		size: [30, 30],
		plots: [],
		poc: [5, 5],
		supplyLpm: 30,
		soil: 'loam'
	};
	const openGrid = trenchGrid(openYard, TRENCH_CELL_M);
	const openPassable = diggableMask(openGrid, openYard);
	const at = (p: Vec2): { col: number; row: number } => ({
		col: Math.floor(p[0] / openGrid.cellM),
		row: Math.floor(p[1] / openGrid.cellM)
	});
	const center = (c: { col: number; row: number }): Vec2 => [
		(c.col + 0.5) * openGrid.cellM,
		(c.row + 0.5) * openGrid.cellM
	];
	const corners: Vec2[] = [
		[5, 5],
		[25, 5],
		[15, 22]
	];
	const input: DripInput = {
		zoneId: 'open-triangle',
		grid: openGrid,
		passable: openPassable,
		source: at(corners[0]),
		emitters: [at(corners[1]), at(corners[2])],
		maxBands: 400,
		emitterLph: 0
	};

	it('meets at one junction, with a trunk carrying straight through it', () => {
		// This used to expect the Fermat meet — three arms at 120 degrees. The
		// Fermat point is still the least TUBING, but a junction where no run
		// carries straight on is three trencher setups and a bend through a
		// fitting, and priced whole (open-tree.ts junctionCost) the honest
		// answer at this scale is a tee: two arms in one straight pull, the
		// third teed off it. The meters given up are bought back in setups —
		// alignment never buys meters, but a work session does.
		const fs = freeSpaceFor(openYard, { cellM: openGrid.cellM });
		const tree = buildOpenTree(
			fs,
			center(at(corners[0])),
			[at(corners[1]), at(corners[2])].map(center)
		)!;
		expect(tree).not.toBeNull();
		const junctions = tree.nodes.filter((n) => !n.terminal);
		expect(junctions.length, 'one junction, not a chain of them').toBe(1);
		const arms = tree.nodes
			.filter((n) => n !== junctions[0])
			.filter((n) => n.terminal)
			.map((n) => n.at);
		expect(arms.length).toBe(3);
		const meets = meetAnglesDeg(junctions[0].at, arms);
		const straightest = Math.max(...meets);
		expect(straightest, 'the trunk carries straight through the tee').toBeGreaterThanOrEqual(175);
	});

	it('lays less than the three arms straight to the source, and validates', () => {
		const net = routeOpen(input, { yard: openYard, maxBands: 400 })!;
		expect(net).not.toBeNull();
		expect(validateNetwork(net, input, openYard)).toEqual([]);
		const star = dist(corners[0], corners[1]) + dist(corners[0], corners[2]);
		expect(laidM(net)).toBeLessThan(star);
	});

	it('is the same tree twice', () => {
		const fs = freeSpaceFor(openYard, { cellM: openGrid.cellM });
		const once = buildOpenTree(
			fs,
			center(at(corners[0])),
			[at(corners[1]), at(corners[2])].map(center)
		)!;
		const twice = buildOpenTree(
			fs,
			center(at(corners[0])),
			[at(corners[1]), at(corners[2])].map(center)
		)!;
		expect(openTreeLengthM(twice)).toBeCloseTo(openTreeLengthM(once), 12);
		expect(JSON.stringify(twice.nodes)).toBe(JSON.stringify(once.nodes));
	});
});

// ---------------------------------------------------------------------------
// The crescent yard: supply follows the walk instead of stepping round it
// ---------------------------------------------------------------------------

describe('supply beside the crescent yard’s walk', () => {
	const line = CRESCENT_MARKS.walkCenterline;
	/** Just clear of the walk on its west side, at the top and at the verge end. */
	const off = 0.6;
	const from = cellOf([line[2][0] - off, line[2][1]]);
	const to = cellOf([line[line.length - 1][0] - off, line[line.length - 1][1]]);
	const shipped = routeSupply(supplyInput(from, [to]), { yard: crescent })!;
	const control = routeSupply(supplyInput(from, [to]), {
		yard: crescent,
		openRoute: false
	})!;

	it('routes both ways, and both are trees on the grid', () => {
		expect(shipped).not.toBeNull();
		expect(control).not.toBeNull();
		expect(validateNetwork(shipped, supplyInput(from, [to]), crescent)).toEqual([]);
		expect(validateNetwork(control, supplyInput(from, [to]), crescent)).toEqual([]);
	});

	it('costs the installer no more than the run that hugs the walk', () => {
		// Rewritten this session, and the claim it makes is the one that
		// survived. This test used to hold that the shipped run stayed inside a
		// trench width of the walk's offset curve for 70% of its length — a
		// statement about where the pipe LOOKS like it should be. Under honest
		// pricing that is not the bargain: with the junction settle billing
		// twist and pass setups (open-tree.ts `junctionCost`) and the duel judged
		// by `installerScore` (steiner.ts), a straighter pull off the curve beat
		// the one that follows it round. What matters is what it costs to put in
		// and whether anybody has to fight it into the trench, so that is what
		// this holds now: no dearer than the curve-hugging control, and not one
		// kink pair in it.
		const priced = (net: DripNetwork): number =>
			installerScore(net, undefined, undefined, undefined, undefined, crescent);
		expect(priced(control)).toBeGreaterThan(0);
		expect(priced(shipped)).toBeLessThanOrEqual(priced(control));
	});

	it('and lays it without one staircase kink in it', () => {
		expect(rightAngleKinkPairs(shipped, crescent)).toBe(0);
	});
});

// ---------------------------------------------------------------------------
// Nothing downstream broke
// ---------------------------------------------------------------------------

describe('the yards still plan', () => {
	it('the crescent yard’s laterals still pass the hydraulic audit', () => {
		const plan = buildPlan(crescent, crescentZones(), { seed: SEED });
		const systems = plan.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, crescent));
		expect(systems.length).toBeGreaterThan(0);
		for (const system of systems)
			expect(auditLateral(system, crescent, VALVE_KPA).violations).toEqual([]);
	});

	it('the crescent yard’s kidney lawn is supplied for less than the grid control', () => {
		const shipped = buildPlan(crescent, crescentZones(), { seed: SEED });
		const control = buildPlan(crescent, crescentZones(), { seed: SEED, openRoute: false });
		const lawn = (plan: typeof shipped): number =>
			plan.laterals
				.filter((l) => l.stationId.startsWith('z-kidney-lawn') && l.net)
				.reduce((m, l) => m + laidM(l.net!), 0);
		expect(lawn(control)).toBeGreaterThan(0);
		// No longer STRICTLY less: the installer-priced junction settle
		// (open-tree.ts junctionCost) will spend the whole Fermat saving on a
		// straight trunk where the twist and the setup are worth it, and on this
		// lawn the two bills land even. What must never happen is the open plan
		// laying MORE than the comb it replaced.
		expect(lawn(shipped)).toBeLessThanOrEqual(lawn(control));
	});

	it('leaves the fence bed’s header-and-strips exactly where it was', () => {
		// A bed's emitter field is the solver's own question and never a supply
		// run, so nothing here plans it in the open: straight strips off one
		// header were already the answer.
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const bed = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
		expect(bed.routes, 'never planned in the open').toBeUndefined();
		expect(bed.notes.find((n) => n.startsWith('router: '))).toContain('header-and-strips');
		const control = buildPlan(sampleYard, [...sampleZones], { seed: SEED, openRoute: false });
		const was = control.dripNets.find((n) => n.zoneId === 'z-bed')!;
		// The FIELD, and not the tail that feeds it. Turning the open plan off
		// turns the trident off with it (T-024-02, steiner.ts) — both are planned
		// in the same continuous space — so the yard's laterals move in the
		// control, the trench ledger under the bed moves with them, and the two
		// or three cells of inlet that drop into it move too. The strips
		// themselves are the solver's own answer and are untouched by any of it.
		const field = (net: typeof bed): string =>
			JSON.stringify(net.cells.filter((cell) => cell.emitter));
		expect(field(bed)).toBe(field(was));
	});
});
