/**
 * One trench, many pipes (T-026-03).
 *
 * The grid router has known where the ground is already open since T-011-03
 * (`DripInput.openGround`, trenches.ts). The planner that chooses the SHAPE —
 * the free-space Steiner tree in open-tree.ts — did not, so a yard's second
 * station and every station after it was choosing between a sweep priced as
 * though it were digging virgin dirt and a grid comb quietly riding trench it
 * did not pay for. The comb kept winning, and a comb is a staircase.
 *
 * Two things change here and both are arithmetic, not taste:
 *
 * - the opened runs reach the free space as CORRIDORS, a node a meter along
 *   each one, priced at `TRENCH_FOLLOW_FACTOR` — the ratio of what a shared
 *   meter costs to what a fresh one does; and
 * - the sharing credit a score may claim is CAPPED at what digging the run's
 *   own meters would come to, so a run can ride trenches to free and never to
 *   profit.
 */
import { describe, expect, it } from 'vitest';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { classifyTautCorners, turnBetweenDeg } from './bends';
import { dist } from './geometry';
import {
	CURVE_NODE_SPACING_M,
	EDGE_FOLLOW_FACTOR,
	TRENCH_CORRIDOR_MIN_M,
	TRENCH_FOLLOW_FACTOR,
	buildFreeSpace,
	freeCost,
	freePath,
	freeSpaceFor
} from './freespace';
import { DIG_COST_PER_M } from './laying';
import { TRENCH_CELL_M, trenchGrid } from './manifold';
import { PASS_SETUP_COST, networkPasses, passMetersM } from './passes';
import { buildPlan } from './plan';
import { networkPolylines } from './taut';
import { openGround, recordTrench } from './trenches';
import { E, N, S, W } from './types';
import type { DripCell, DripNetwork, GridSpec, Hydrozone, Vec2, Yard } from './types';
import { OPEN_TRENCH, SHARED_CREDIT_CAP_PER_DUG_M, installerScore, laidM } from './wfc';

const SEED = 5;

/** Thirty meters square with nothing on it: the one yard with no feature lines. */
const bareYard: Yard = {
	id: 'bare',
	name: 'Nothing in the way',
	size: [30, 30],
	plots: [],
	poc: [1, 1],
	supplyLpm: 30,
	soil: 'loam'
};

// ---------------------------------------------------------------------------
// The factor is arithmetic
// ---------------------------------------------------------------------------

describe('what a meter of somebody else’s trench costs', () => {
	it('is the shared meter over the fresh one, off laying.ts', () => {
		// Fresh: the tubing (one unit, by definition) plus the digging. Shared:
		// the tubing alone — the spade work was somebody else's spend and the
		// ledger counts it once (trenches.ts).
		expect(TRENCH_FOLLOW_FACTOR).toBeCloseTo(1 / (1 + DIG_COST_PER_M), 12);
		expect(TRENCH_FOLLOW_FACTOR).toBeCloseTo(0.25, 12);
	});

	it('is a much stronger pull than a bed edge, and still only a preference', () => {
		// A bed edge is a nicer place to cut a trench; an open trench is not a
		// place you cut one at all.
		expect(TRENCH_FOLLOW_FACTOR).toBeLessThan(EDGE_FOLLOW_FACTOR);
		expect(TRENCH_FOLLOW_FACTOR).toBeGreaterThan(0);
		expect(TRENCH_FOLLOW_FACTOR).toBeLessThan(1);
	});
});

// ---------------------------------------------------------------------------
// The open planner sees the ground that is already open
// ---------------------------------------------------------------------------

describe('an opened run reaches the free space as a corridor', () => {
	const from: Vec2 = [5, 5];
	const to: Vec2 = [25, 5];
	const laid: Vec2[] = [from, to];
	const blind = buildFreeSpace(bareYard, { cellM: TRENCH_CELL_M });
	const seeing = buildFreeSpace(bareYard, { cellM: TRENCH_CELL_M, trenchLines: [laid] });

	it('prices the run along it near a quarter of open ground', () => {
		// Twenty meters of open dirt against twenty meters of standing trench.
		// Not exactly a quarter: the two loose ends are spliced onto the graph
		// at plain meters, which is what every other corridor in here does too.
		expect(freeCost(blind, from, to)).toBeCloseTo(dist(from, to), 6);
		expect(freeCost(seeing, from, to)).toBeLessThan(
			dist(from, to) * TRENCH_FOLLOW_FACTOR + CURVE_NODE_SPACING_M
		);
	});

	it('does not make the pipe one centimeter shorter for it', () => {
		// The discount is what the router is QUOTED. What gets laid is meters.
		const path = freePath(seeing, from, to)!;
		expect(path).not.toBeNull();
		expect(path.lengthM).toBeCloseTo(dist(from, to), 6);
	});

	it('pulls a run that starts off the trench onto it', () => {
		// Two meters north of the trench at one end, two meters north at the
		// other: dropping in and running the trench beats the straight pull.
		const a: Vec2 = [6, 3];
		const b: Vec2 = [24, 3];
		expect(freeCost(seeing, a, b)).toBeLessThan(freeCost(blind, a, b));
	});

	it('leaves a stub too short to machine out of it', () => {
		// A run's polylines are cut junction to junction, so a lateral leaves a
		// trunk and a stub per head. A meter-and-a-half stub is not a corridor:
		// diverting to pick it up buys two bends for ground the trencher never
		// lowered the machine into.
		const stub: Vec2[] = [
			[10, 20],
			[10, 20 + TRENCH_CORRIDOR_MIN_M / 2]
		];
		const withStub = buildFreeSpace(bareYard, { cellM: TRENCH_CELL_M, trenchLines: [stub] });
		expect(freeCost(withStub, stub[0], stub[1])).toBeCloseTo(freeCost(blind, stub[0], stub[1]), 6);
	});

	it('is the same graph whether it is cut whole or added to a cut one', () => {
		// `freeSpaceFor` keeps the base space and adds the corridors to a copy,
		// because a yard's trenches grow by a run every station and its corners
		// do not. The two paths have to agree node for node and edge for edge.
		const added = freeSpaceFor(bareYard, { cellM: TRENCH_CELL_M, trenchLines: [laid] });
		expect(added.nodes).toEqual(seeing.nodes);
		expect([...added.curveOf]).toEqual([...seeing.curveOf]);
		expect([...added.stepOf]).toEqual([...seeing.stepOf]);
		expect(added.curveFactor).toEqual(seeing.curveFactor);
		expect(added.adj.map((row) => row.length)).toEqual(seeing.adj.map((row) => row.length));
		expect(freeCost(added, from, to)).toBeCloseTo(freeCost(seeing, from, to), 9);
	});

	it('is off by default, so a space cut without one is the space that shipped', () => {
		expect(blind.trenchLines).toEqual([]);
		expect(blind.curveFactor.every((f) => f === EDGE_FOLLOW_FACTOR)).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// …from the same record the solver's mask comes from
// ---------------------------------------------------------------------------

/** A straight `cells`-long run east along row 0 of `grid`, with its polyline. */
function straightRun(grid: GridSpec, cells: number): DripNetwork {
	const at = (col: number): Vec2 => [
		grid.origin[0] + (col + 0.5) * grid.cellM,
		grid.origin[1] + 0.5 * grid.cellM
	];
	const list: DripCell[] = [];
	for (let c = 0; c < cells; c++)
		list.push({
			col: c,
			row: 0,
			connections: (c > 0 ? W : 0) | (c < cells - 1 ? E : 0),
			band: c,
			emitter: c === cells - 1
		});
	return {
		zoneId: 'a-run',
		grid,
		source: { col: 0, row: 0 },
		cells: list,
		emitterLph: 0,
		tubingM: (cells - 1) * grid.cellM,
		tautM: (cells - 1) * grid.cellM,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: [],
		routes: [
			{ from: { col: 0, row: 0 }, to: { col: cells - 1, row: 0 }, points: [at(0), at(cells - 1)] }
		]
	};
}

describe('the record of opened ground keeps the lines as they were laid', () => {
	const grid = trenchGrid(bareYard, TRENCH_CELL_M);

	it('starts with nothing dug', () => {
		expect(openGround(grid).lines).toEqual([]);
	});

	it('keeps one polyline per run of every network it records', () => {
		const ground = openGround(grid);
		const net = straightRun(grid, 9);
		recordTrench(ground, 'the mainline', net);
		expect(ground.lines).toEqual(networkPolylines(net));
		expect(ground.lines[0].length).toBeGreaterThanOrEqual(2);
	});

	it('takes nothing from a network laid on another raster', () => {
		// Dripline unrolled on a bed is not trench, and trenches.ts turns it
		// away at exactly the gate that keeps its meters out of the ledger.
		const ground = openGround(grid);
		const finer: GridSpec = { ...grid, cellM: grid.cellM / 2 };
		recordTrench(ground, 'a drip line', straightRun(finer, 9));
		expect(ground.lines).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// Ride a trench to free, never to profit
// ---------------------------------------------------------------------------

/**
 * A run planned in the open and validated on the grid: its cells step a
 * staircase from corner to corner and its polyline is the diagonal they hug.
 *
 * That gap is where the profit was. The credit is counted per CELL — a cell of
 * open trench is a cell of the raster — and the pipe it comes off is counted
 * along the polyline, so a run sharing a corridor at 45 degrees claimed about
 * √2 meters of credit for every meter of pipe it laid.
 */
function diagonalRun(grid: GridSpec, steps: number): DripNetwork {
	// The 4-connected chain that hugs the diagonal: down a cell, across a cell,
	// down a cell — exactly what `emitOpenTree` traces a swept leg back onto.
	const path: Array<{ col: number; row: number }> = [{ col: 0, row: 0 }];
	for (let i = 0; i < steps; i++) {
		path.push({ col: i, row: i + 1 });
		if (i + 1 < steps) path.push({ col: i + 1, row: i + 1 });
	}
	const indexOf = new Map(path.map((c, i) => [`${c.col},${c.row}`, i]));
	const cells: DripCell[] = path.map((c, i) => {
		let connections = 0;
		for (const [dc, dr, bit] of [
			[0, -1, N],
			[1, 0, E],
			[0, 1, S],
			[-1, 0, W]
		] as const) {
			const j = indexOf.get(`${c.col + dc},${c.row + dr}`);
			if (j !== undefined && Math.abs(j - i) === 1) connections |= bit;
		}
		return { ...c, connections, band: i, emitter: i === path.length - 1 };
	});
	const at = (c: { col: number; row: number }): Vec2 => [
		grid.origin[0] + (c.col + 0.5) * grid.cellM,
		grid.origin[1] + (c.row + 0.5) * grid.cellM
	];
	const line: Vec2[] = [at(path[0]), at(path[path.length - 1])];
	return {
		zoneId: 'the-diagonal',
		grid,
		source: { col: 0, row: 0 },
		cells,
		emitterLph: 0,
		tubingM: (cells.length - 1) * grid.cellM,
		tautM: dist(line[0], line[1]),
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: [],
		routes: [{ from: path[0], to: path[path.length - 1], points: line }]
	};
}

describe('the sharing credit is capped', () => {
	const grid = trenchGrid(bareYard, TRENCH_CELL_M);
	const net = diagonalRun(grid, 12);
	const open = new Uint8Array(grid.cols * grid.rows).fill(OPEN_TRENCH);
	const fresh = installerScore(net, undefined, undefined, undefined, undefined, bareYard);
	const shared = installerScore(net, undefined, open, undefined, undefined, bareYard);

	it('caps at the digging, and only the digging', () => {
		expect(SHARED_CREDIT_CAP_PER_DUG_M).toBe(DIG_COST_PER_M);
	});

	it('would have paid this run to exist, and does not', () => {
		// What the per-cell credit comes to against what digging the pipe comes
		// to: the first is the larger, which is the profit this cap takes away.
		const perCell = net.cells.length * grid.cellM * DIG_COST_PER_M;
		const digging = laidM(net) * DIG_COST_PER_M;
		expect(perCell).toBeGreaterThan(digging);
		// What sharing takes off this bill: the digging, capped — plus the one
		// trencher setup, because a run laid end to end in standing trench is
		// not a run anybody brings the machine out for either (wfc.ts
		// `machinePrice`). Not a meter more than those two.
		expect(fresh - shared).toBeCloseTo(digging + PASS_SETUP_COST, 9);
	});

	it('rides to free and stops there', () => {
		// Every meter of it in ground somebody else opened: the pipe comes off
		// the bill down to the last meter and no further.
		expect(shared).toBeGreaterThanOrEqual(0);
		expect(shared).toBeLessThan(fresh);
	});
});

// ---------------------------------------------------------------------------
// The teeth: the yards, station by station
// ---------------------------------------------------------------------------

/**
 * Pairs of corners a real pipe cannot sweep, both turning about a right angle,
 * landing less than a meter apart — the staircase signature. The same helper
 * route-in-the-open.test.ts measures a run by, asked per station.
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

const YARDS: Array<readonly [string, Yard, Hydrozone[]]> = [
	['the sample yard', sampleYard, [...sampleZones]],
	['the crescent yard', crescentYard(), crescentZones()]
];

describe('every lateral the yards ship', () => {
	for (const [name, yard, zones] of YARDS) {
		const plan = buildPlan(yard, zones, { seed: SEED });
		const laterals = plan.laterals.filter((lateral) => lateral.net);

		it(`${name} has laterals to look at, all of them laid`, () => {
			expect(laterals.length).toBeGreaterThanOrEqual(2);
			expect(laterals.length).toBe(plan.laterals.length);
		});

		it(`${name} leaves no pair of right-angle fittings inside a meter, station by station`, () => {
			for (const lateral of laterals)
				expect(rightAngleKinkPairs(lateral.net!, yard), lateral.stationId).toBe(0);
		});

		it(`${name} plans the same yard twice, seed for seed`, () => {
			const again = buildPlan(yard, zones, { seed: SEED });
			for (const [i, lateral] of plan.laterals.entries()) {
				expect(JSON.stringify(again.laterals[i].net?.cells)).toBe(
					JSON.stringify(lateral.net?.cells)
				);
				expect(JSON.stringify(again.laterals[i].net?.routes)).toBe(
					JSON.stringify(lateral.net?.routes)
				);
			}
		});
	}

	it('ships continuous runs where a shape-carrying router will take the ground', () => {
		// NOT yet "every lateral", which is what T-026-03 asks for, and the
		// count is pinned as a floor rather than an equality so the number can
		// only go up. On these two yards six of the eight stations are laid by
		// the GRID router because no shape-carrying candidate exists for them:
		// `routeOpen` comes back null (a leg the raster cannot carry, or a
		// relaxed head the laid pipe never reaches — open-tree.ts, and neither
		// failure has anything to do with trench sharing) and both constructed
		// shapes decline the ground as well ("this ground does not take one").
		// The runs they ship are still kink-free, which is the tooth above.
		//
		// Re-pointed this session (T-026-04): the floor comes down from two to
		// one. z-back-s3's open plan laid 24.06 m against the grid comb's 28.00 m
		// and cut them on FIVE bearings against the comb's two — a 2.81
		// m-equivalent lead before the new term and 6.19 behind it after, which
		// is the near-tie the bearing charge exists to break (passes.ts
		// `BEARING_FAMILY_COST`). Still a floor and not an equality, and still
		// the direction this is meant to go — but the shape-carrying router now
		// has to lay its meters on few enough bearings to keep them.
		let carried = 0;
		for (const [, yard, zones] of YARDS)
			for (const lateral of buildPlan(yard, zones, { seed: SEED }).laterals)
				if ((lateral.net?.routes?.length ?? 0) > 0) carried++;
		expect(carried).toBeGreaterThanOrEqual(1);
	});
});

// ---------------------------------------------------------------------------
// Trunk consolidation, observed rather than decreed
// ---------------------------------------------------------------------------

describe('the sample yard’s laterals dig less trench than they did', () => {
	it('comes in under what T-026-02 left them at', () => {
		// The trench runs of each lateral, added up (passes.ts `networkPasses`,
		// each station asked about its own ground). Measured 315.498 m here,
		// against 319.436 m on the T-026-02 state — the laterals lay 3.9 m less
		// trench between them. A bound, not a pin: less is the direction this
		// is meant to go.
		//
		// Re-pointed this session (T-026-04): back to 319.436 m, which is where
		// T-026-02 left it. The 3.9 m came from one valve — z-back-s3 — whose
		// open plan bought them by cutting that lawn on five bearings instead of
		// two, and a bearing is now a re-sight somebody pays for (passes.ts
		// `BEARING_FAMILY_COST`). Priced whole, four meters of pipe is the
		// cheaper half of that trade and three string lines is the dearer one, so
		// the comb ships and its meters come back. The bound is still a bound and
		// still points the same way; what moved is what a meter is being weighed
		// against.
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		let metersM = 0;
		for (const lateral of plan.laterals) {
			if (!lateral.net) continue;
			metersM += passMetersM(
				networkPasses(lateral.stationId, lateral.net, 'lateral-19mm', sampleYard)
			);
		}
		expect(metersM).toBeGreaterThan(0);
		expect(metersM).toBeLessThanOrEqual(319.5);
	});
});
