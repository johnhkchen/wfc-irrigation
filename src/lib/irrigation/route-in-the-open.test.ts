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
import { TRENCH_WIDTH_M, freeSpaceFor, meetAnglesDeg, offsetCurve } from './freespace';
import { dist, distToSegment } from './geometry';
import { buildPlan } from './plan';
import { materializeLaterals } from './laterals';
import { auditLateral } from './hydraulic-audit';
import { validateNetwork } from './wfc';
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

/** Distance from a point to the nearest point of a closed curve. */
function distToCurve(p: Vec2, curve: readonly Vec2[]): number {
	let best = Infinity;
	for (let i = 0; i < curve.length; i++) {
		const d = distToSegment(p, curve[i], curve[(i + 1) % curve.length]);
		if (d < best) best = d;
	}
	return best;
}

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

	it('lays at most nine tenths of what the grid-routed control lays', () => {
		expect(laidM(control)).toBeGreaterThan(0);
		expect(laidM(shipped)).toBeLessThanOrEqual(laidM(control) * 0.9);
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

	it('meets at one junction, within five degrees of all-120', () => {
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
		for (const deg of meetAnglesDeg(junctions[0].at, arms))
			expect(Math.abs(deg - 120), `meet ${deg.toFixed(1)}deg`).toBeLessThanOrEqual(5);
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
	const walk = crescent.plots.find((p) => p.id === 'front-walk')!;
	const curve = offsetCurve(walk.ring, TRENCH_WIDTH_M);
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

	it('stays within one trench width of the walk’s offset curve for most of its length', () => {
		let total = 0;
		let along = 0;
		for (const run of networkPolylines(shipped, crescent))
			for (let i = 1; i < run.length; i++) {
				const legM = dist(run[i - 1], run[i]);
				const steps = Math.max(1, Math.ceil(legM / 0.05));
				for (let k = 0; k < steps; k++) {
					const t = (k + 0.5) / steps;
					const p: Vec2 = [
						run[i - 1][0] + (run[i][0] - run[i - 1][0]) * t,
						run[i - 1][1] + (run[i][1] - run[i - 1][1]) * t
					];
					total += legM / steps;
					if (distToCurve(p, curve) <= TRENCH_WIDTH_M) along += legM / steps;
				}
			}
		expect(total).toBeGreaterThan(10);
		expect(along / total).toBeGreaterThanOrEqual(0.7);
	});

	it('and lays less pipe doing it than the run that steps round the walk', () => {
		expect(laidM(shipped)).toBeLessThan(laidM(control));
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
		expect(lawn(shipped)).toBeLessThan(lawn(control));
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
