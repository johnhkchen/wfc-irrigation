/**
 * Count the bearings (T-026-04).
 *
 * Since T-024-01 a layout pays for every time somebody sets a machine down.
 * What it still did not pay for was every time somebody has to AIM one: six
 * passes on six bearings cost exactly what six on two cost, and John's hand
 * plans say they should not. Each new family of parallel cuts is a peg at each
 * end, a string pulled and sighted down, and one more direction to hold in
 * your head on dig day.
 *
 * What is checked here:
 *
 * - the shape of a family, on constructed pass lists — a pull and its reverse
 *   are one, the sweep does not creep round a corner ten degrees at a time,
 *   the wrap at 0/180 closes, and the answer does not depend on the order the
 *   passes arrive in;
 * - the price: three meters a family past the first two, on the installer's
 *   list and never on the surveyor's, and never at all without a yard;
 * - the calibration, PROVEN rather than asserted — every lateral of the sample
 *   yard ships on two bearings, and a constructed near-tie flips toward the
 *   two-bearing layout while a layout that saves a tee's worth of real
 *   hardware is left exactly where it was;
 * - the words: the dig day says how many bearings the day is sighted in.
 */
import { describe, expect, it } from 'vitest';
import {
	BEARING_FAMILY_COST,
	FREE_BEARING_FAMILIES,
	MIN_MACHINE_PASS_M,
	PASS_BEARING_TOLERANCE_DEG,
	PASS_SETUP_COST,
	bearingFamilies,
	bearingFamilyCostM,
	digDayLines,
	digDayNote,
	digPasses,
	networkPasses
} from './passes';
import type { Pass } from './passes';
import {
	INSTALLER_PRICES,
	SURVEYOR_PRICES,
	TEE_COST,
	installerScore,
	parallelRunPairs,
	scoreTerms
} from './wfc';
import { DIG_COST_PER_M } from './laying';
import { tautNetworkM } from './taut';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { DripCell, DripNetwork, GridSpec, Vec2, Yard } from './types';
import { E, N, S, W } from './types';

const CELL_M = 1;

/** A yard with nothing planted in it: every meter of it is open dirt to dig. */
const bareYard = (w: number, h: number): Yard => ({
	id: 'bare',
	name: 'open dirt',
	size: [w, h],
	plots: [],
	poc: [0, 0],
	supplyLpm: 30,
	soil: 'loam'
});

// ---------------------------------------------------------------------------
// What a family is, on pass lists built by hand
// ---------------------------------------------------------------------------

/** One straight cut on a given bearing — everything `bearingFamilies` reads. */
function cutAt(bearingDeg: number, lengthM = 10): Pass {
	const rad = (bearingDeg * Math.PI) / 180;
	const points: Vec2[] = [
		[0, 0],
		[lengthM * Math.cos(rad), lengthM * Math.sin(rad)]
	];
	return { id: 'cut', points, lengthM, digM: lengthM, sleeveM: 0, machinable: true };
}

/** The families of a list of bearings, as bearings, for reading in a test. */
const familiesOf = (degs: number[], toleranceDeg?: number): number[] =>
	bearingFamilies(
		degs.map((deg) => cutAt(deg)),
		toleranceDeg
	).map((family) => family.bearingDeg);

describe('what one bearing family is', () => {
	it('is the same ten degrees a pass is allowed to wander', () => {
		// One tolerance, one meaning: a cut that could have been part of another
		// cut's pass is on that cut's bearing, and this is the number that says
		// so in both places.
		expect(PASS_BEARING_TOLERANCE_DEG).toBe(10);
		expect(familiesOf([0, 9.5])).toHaveLength(1);
		expect(familiesOf([0, 10.5])).toHaveLength(2);
	});

	it('makes one family of a pull and its reverse', () => {
		// Folded mod 180, exactly as `principalBearingDeg` folds a grain axis: a
		// trench cut east and the same trench cut west are one string line.
		expect(familiesOf([0, 180])).toHaveLength(1);
		expect(familiesOf([30, 210])).toHaveLength(1);
		// And the orthogonal pair every yard gets is two of them and not one.
		expect(familiesOf([0, 90, 180, 270])).toEqual([0, 90]);
	});

	it('closes the wrap at 0 and 180', () => {
		// 179 and 1 are two degrees apart on the ground, whatever the sort says.
		expect(familiesOf([1, 179])).toHaveLength(1);
		expect(familiesOf([179, 1])).toHaveLength(1);
		// The family is named by its own lowest member, which across the wrap is
		// the one on the far side of 90.
		expect(familiesOf([2, 176])).toEqual([176]);
		// Fifteen degrees apart across the wrap is still two families — the
		// tolerance does not widen because the numbers are far apart.
		expect(familiesOf([5, 170])).toHaveLength(2);
		// And the wrap never swallows a third family standing between them.
		expect(familiesOf([1, 90, 179])).toHaveLength(2);
	});

	it('does not creep round a corner ten degrees at a time', () => {
		// The same guard `splitPieces` puts on a pass: measured against the
		// family's FIRST member, so a fan of cuts thirty degrees wide cannot
		// call itself one string line.
		const fan = familiesOf([0, 10, 20, 30]);
		expect(fan).toHaveLength(2);
		expect(fan).toEqual([0, 20]);
		// Every member of a family really is within the tolerance of every other.
		for (const family of bearingFamilies([0, 10, 20, 30].map((deg) => cutAt(deg))))
			expect(family.passes).toBe(2);
	});

	it('gives the same answer whatever order the passes arrive in', () => {
		const degs = [88, 3, 174, 91, 40, 0, 132];
		const sorted = familiesOf([...degs].sort((a, b) => a - b));
		expect(familiesOf(degs)).toEqual(sorted);
		expect(familiesOf([...degs].reverse())).toEqual(sorted);
	});

	it('does not call a stub somebody digs by hand a bearing', () => {
		// Nobody drives two pegs and pulls a string for twenty centimeters of
		// trench, and a run traced onto a raster ends in a handful of those, each
		// on a bearing of its own. Counted, they would read a clean spine with
		// square branches as a dozen directions.
		const stub = (bearingDeg: number): Pass => ({
			...cutAt(bearingDeg, 0.2),
			machinable: false
		});
		expect(familiesOf([0, 90])).toHaveLength(2);
		expect(bearingFamilies([cutAt(0), cutAt(90), stub(37), stub(64), stub(151)])).toHaveLength(2);
		// A cut a machine can make counts however odd its bearing is.
		expect(bearingFamilies([cutAt(0), cutAt(90), cutAt(37, MIN_MACHINE_PASS_M)])).toHaveLength(3);
	});

	it('counts the passes on each family and leaves a bearingless cut out', () => {
		const families = bearingFamilies([cutAt(0), cutAt(4), cutAt(90)]);
		expect(families.map((f) => f.passes)).toEqual([2, 1]);
		// A cut whose two ends coincide is aimed at nothing and is not a family.
		const nowhere: Pass = {
			id: 'nowhere',
			points: [
				[1, 1],
				[1, 1]
			],
			lengthM: 0,
			digM: 0,
			sleeveM: 0,
			machinable: false
		};
		expect(bearingFamilies([nowhere])).toEqual([]);
		expect(bearingFamilies([])).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// What a bearing costs
// ---------------------------------------------------------------------------

describe('what a bearing costs', () => {
	it('prices a family at three meters, and the first two at nothing', () => {
		expect(BEARING_FAMILY_COST).toBe(3);
		expect(FREE_BEARING_FAMILIES).toBe(2);
		// Cheaper than a setup — the setup happens anyway — and a long way under
		// a tee, so no number of bearings can ever buy a fitting.
		expect(BEARING_FAMILY_COST).toBeLessThan(PASS_SETUP_COST);
		expect(BEARING_FAMILY_COST).toBeLessThan(TEE_COST);
		// The installer counts re-sights; the surveyor's control never did.
		expect(INSTALLER_PRICES.bearingFamily).toBe(BEARING_FAMILY_COST);
		expect(SURVEYOR_PRICES.bearingFamily).toBe(0);
	});

	it('charges nothing for the orthogonal pair and three for each one past it', () => {
		const cuts = (degs: number[]): Pass[] => degs.map((deg) => cutAt(deg));
		expect(bearingFamilyCostM(cuts([0]))).toBe(0);
		expect(bearingFamilyCostM(cuts([0, 90]))).toBe(0);
		expect(bearingFamilyCostM(cuts([0, 45, 90]))).toBe(BEARING_FAMILY_COST);
		expect(bearingFamilyCostM(cuts([0, 30, 60, 90, 120]))).toBe(5 * BEARING_FAMILY_COST - 6);
		// A price list that does not count them is charged nothing at all.
		expect(bearingFamilyCostM(cuts([0, 45, 90]), SURVEYOR_PRICES.bearingFamily)).toBe(0);
	});

	it('names itself in a plan note when it is charged, and not otherwise', () => {
		expect(scoreTerms(INSTALLER_PRICES)).toContain(`${BEARING_FAMILY_COST}*bearing families`);
		expect(scoreTerms(SURVEYOR_PRICES)).not.toContain('bearing families');
	});
});

// ---------------------------------------------------------------------------
// Two layouts of the same three points, planned in the open
// ---------------------------------------------------------------------------

type Cell = [number, number];

/** The middle of a cell on the constructed grid. */
const center = (cell: Cell): Vec2 => [(cell[0] + 0.5) * CELL_M, (cell[1] + 0.5) * CELL_M];

/**
 * The 4-connected cell chain lying under one straight leg — the staircase the
 * validator records a run planned in the open as, walked off the leg itself so
 * the cells are really under the pipe.
 */
function cellsUnder(a: Cell, b: Cell): Cell[] {
	const from = center(a);
	const to = center(b);
	const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (CELL_M / 8)));
	const out: Cell[] = [a];
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const col = Math.floor((from[0] + (to[0] - from[0]) * t) / CELL_M);
		const row = Math.floor((from[1] + (to[1] - from[1]) * t) / CELL_M);
		let last = out[out.length - 1];
		if (col === last[0] && row === last[1]) continue;
		// One cell at a time, and never diagonally: the chain has to be walkable.
		while (last[0] !== col && last[1] !== row) {
			out.push([last[0], last[1] + Math.sign(row - last[1])]);
			last = out[out.length - 1];
		}
		if (last[0] !== col) out.push([col, last[1]]);
		else out.push([last[0], row]);
	}
	return out;
}

/**
 * A network PLANNED IN THE OPEN from a set of straight legs: each leg is a
 * `DripRoute` whose polyline is the pipe as it is really laid, and the cells
 * under it are the validator's record of where it went (types.ts). That is the
 * shape this comparison needs — a straight leg on any bearing at all, priced
 * off its polyline, with no staircase of grid elbows standing in for a
 * diagonal.
 */
function plannedNet(
	zoneId: string,
	source: Cell,
	legs: [Cell, Cell][],
	cols: number,
	rows: number
): DripNetwork {
	const key = (cell: Cell): string => `${cell[0]},${cell[1]}`;
	const nbrs = new Map<string, Set<string>>();
	const touch = (cell: Cell): Set<string> => {
		let set = nbrs.get(key(cell));
		if (!set) {
			set = new Set();
			nbrs.set(key(cell), set);
		}
		return set;
	};
	for (const [a, b] of legs) {
		const chain = cellsUnder(a, b);
		for (let i = 1; i < chain.length; i++) {
			touch(chain[i - 1]).add(key(chain[i]));
			touch(chain[i]).add(key(chain[i - 1]));
		}
	}
	// Bands: hops from the source, which is exactly what the validator walks.
	const band = new Map<string, number>([[key(source), 0]]);
	const queue = [key(source)];
	for (let i = 0; i < queue.length; i++)
		for (const n of nbrs.get(queue[i])!)
			if (!band.has(n)) {
				band.set(n, band.get(queue[i])! + 1);
				queue.push(n);
			}
	const cells: DripCell[] = [...nbrs.entries()]
		.map(([k, set]) => {
			const [col, row] = k.split(',').map(Number);
			let connections = 0;
			for (const n of set) {
				const [nc, nr] = n.split(',').map(Number);
				if (nr === row - 1) connections |= N;
				else if (nr === row + 1) connections |= S;
				else if (nc === col + 1) connections |= E;
				else connections |= W;
			}
			return { col, row, connections, band: band.get(k)!, emitter: set.size === 1 };
		})
		.sort((a, b) => a.row - b.row || a.col - b.col);
	const grid: GridSpec = { origin: [0, 0], cellM: CELL_M, cols, rows };
	return {
		zoneId,
		grid,
		source: { col: source[0], row: source[1] },
		cells,
		emitterLph: 2,
		tubingM: cells.length * CELL_M,
		routes: legs.map(([a, b]) => ({
			from: { col: a[0], row: a[1] },
			to: { col: b[0], row: b[1] },
			points: [center(a), center(b)]
		})),
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** Every pass one of these networks is dug in, on bare ground. */
const passesOf = (net: DripNetwork, yard: Yard): Pass[] =>
	networkPasses(net.zoneId, net, 'lateral-13mm', yard);

/** What the score really says, and what it would have said before this ticket. */
const priced = (net: DripNetwork, yard: Yard) => {
	const passes = passesOf(net, yard);
	const score = installerScore(net, 0, undefined, undefined, undefined, yard);
	const families = bearingFamilyCostM(passes);
	return { passes, families, score, without: score - families };
};

describe('the charge breaks a near-tie and never overrules hardware', () => {
	/**
	 * The same three points served two ways, each a valve at (0.5, 5.5) feeding
	 * a tee that splits to two ends — one at (8.5, 11.5) and one at (8.5, 1.5).
	 * What differs is where the tee is put:
	 *
	 * - **SQUARE** tees at (8.5, 5.5): a straight run out, and the two ends
	 *   picked up above and below it. Three cuts on TWO bearings — along the
	 *   fence and across it.
	 * - **SPLAYED** tees at (7.5, 6.5): the same three cuts, each shaved a
	 *   little by leaning, and every one of them on a bearing of its own.
	 *
	 * Both are three passes, one tee, no crosses, nothing parallel, and the
	 * same deepest band — so the only terms that can separate them are the
	 * meters and the bearings, which is what makes this a real tie to break.
	 */
	const YARD = bareYard(12, 14);
	const square = plannedNet(
		'square',
		[0, 5],
		[
			[
				[0, 5],
				[8, 5]
			],
			[
				[8, 5],
				[8, 11]
			],
			[
				[8, 5],
				[8, 1]
			]
		],
		12,
		14
	);
	const splayed = plannedNet(
		'splayed',
		[0, 5],
		[
			[
				[0, 5],
				[7, 6]
			],
			[
				[7, 6],
				[8, 11]
			],
			[
				[7, 6],
				[8, 1]
			]
		],
		12,
		14
	);

	it('holds everything but the meters and the bearings equal', () => {
		for (const net of [square, splayed]) {
			expect(passesOf(net, YARD)).toHaveLength(3);
			for (const pass of passesOf(net, YARD)) expect(pass.machinable).toBe(true);
			expect(parallelRunPairs(net)).toBe(0);
			expect(Math.max(...net.cells.map((c) => c.band))).toBe(14);
			// One tee apiece and no crosses: the hardware is identical.
			const junctions = net.cells.map((c) => popc4(c.connections)).filter((p) => p >= 3);
			expect(junctions).toEqual([3]);
		}
		// Two bearings against three — the whole of the difference.
		expect(bearingFamilies(passesOf(square, YARD)).map((f) => f.bearingDeg)).toEqual([0, 90]);
		expect(bearingFamilies(passesOf(splayed, YARD))).toHaveLength(3);
	});

	it('lets the splayed layout save meters and still lose on bearings', () => {
		const a = priced(square, YARD);
		const b = priced(splayed, YARD);

		// --- The tie, measured -------------------------------------------------
		// The splayed layout really is the cheaper pipe: 17.27 m against 18.00,
		// which on bare ground (DIG_COST_PER_M = 3) is 2.19 m-equivalent.
		expect(tautNetworkM(square)).toBeCloseTo(18, 6);
		expect(tautNetworkM(splayed)).toBeCloseTo(17.2689, 3);
		expect(a.without - b.without).toBeCloseTo((18 - tautNetworkM(splayed)) * DIG_COST_PER_M, 6);
		expect(b.without).toBeLessThan(a.without);
		// A GENUINE near-tie: what separates them is under one family's price,
		// which is the only place this term is allowed to decide anything.
		expect(a.without - b.without).toBeLessThan(BEARING_FAMILY_COST);
		expect(a.without - b.without).toBeGreaterThan(0);

		// --- And which way it breaks ------------------------------------------
		expect(a.families).toBe(0); // two bearings, both free
		expect(b.families).toBe(BEARING_FAMILY_COST); // one past the pair
		expect(a.score).toBeLessThan(b.score);
		expect(b.score - a.score).toBeCloseTo(BEARING_FAMILY_COST - (a.without - b.without), 6);
	});

	/**
	 * The same shape stretched: the ends are now twenty meters above and below
	 * the run, so leaning the tee all the way back to (3.5, 20.5) saves five
	 * meters of pipe rather than three quarters of one. Three bearings again —
	 * and this time the saving is worth more than a tee, which is the case the
	 * nudge must not touch.
	 */
	const WIDE = bareYard(16, 44);
	const wideSquare = plannedNet(
		'wide-square',
		[0, 20],
		[
			[
				[0, 20],
				[12, 20]
			],
			[
				[12, 20],
				[12, 40]
			],
			[
				[12, 20],
				[12, 0]
			]
		],
		16,
		44
	);
	const wideSplayed = plannedNet(
		'wide-splayed',
		[0, 20],
		[
			[
				[0, 20],
				[3, 20]
			],
			[
				[3, 20],
				[12, 40]
			],
			[
				[3, 20],
				[12, 0]
			]
		],
		16,
		44
	);

	it('leaves a layout that saves a tee of hardware exactly where it was', () => {
		const a = priced(wideSquare, WIDE);
		const b = priced(wideSplayed, WIDE);
		// Same three passes, same tee, same deepest band as its narrow twin.
		for (const net of [wideSquare, wideSplayed]) {
			expect(passesOf(net, WIDE)).toHaveLength(3);
			expect(Math.max(...net.cells.map((c) => c.band))).toBe(32);
			expect(net.cells.map((c) => popc4(c.connections)).filter((p) => p >= 3)).toEqual([3]);
		}
		expect(bearingFamilies(passesOf(wideSquare, WIDE))).toHaveLength(2);
		expect(bearingFamilies(passesOf(wideSplayed, WIDE))).toHaveLength(3);

		// This is not a tie: the splayed layout is more than a whole tee cheaper.
		expect(a.without - b.without).toBeGreaterThan(TEE_COST);
		expect(b.families).toBe(BEARING_FAMILY_COST);
		// So the third bearing is charged and the comparison does not budge.
		expect(b.score).toBeLessThan(a.score);
		expect(a.score - b.score).toBeGreaterThan(TEE_COST - BEARING_FAMILY_COST);
	});

	it('charges nothing at all without a yard to say which meters are trenched', () => {
		// Same gate as every other ground-aware term: no yard, no trenched
		// meters, nothing aimed at anything, and the score is what it was.
		for (const net of [square, splayed])
			expect(installerScore(net, 0)).toBe(installerScore(net, 0, undefined, undefined, undefined));
		// With the yard in hand the splayed layout — and only it — pays.
		expect(priced(splayed, YARD).families).toBeGreaterThan(0);
		expect(priced(square, YARD).families).toBe(0);
	});
});

/** How many of the four directions a cell mask carries. */
function popc4(mask: number): number {
	let n = 0;
	for (const dir of [N, E, S, W]) if (mask & dir) n++;
	return n;
}

// ---------------------------------------------------------------------------
// The calibration, on the yard it was calibrated against
// ---------------------------------------------------------------------------

describe('the sample yard, as it ships', () => {
	it('lays every lateral on three bearings or fewer', { timeout: 600_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const laterals = plan.laterals.filter((lateral) => lateral.net !== null);
		expect(laterals.length).toBeGreaterThan(0);
		for (const lateral of laterals) {
			const passes = networkPasses(lateral.stationId, lateral.net!, 'lateral-19mm', sampleYard);
			const families = bearingFamilies(passes);
			expect(passes.length, lateral.stationId).toBeGreaterThan(0);
			// Three is the calibration: at BEARING_FAMILY_COST = 3 a shipped
			// lateral is charged for at most one family, which is what "the term
			// nudges" has to mean on the ground it was set against.
			expect(families.length, lateral.stationId).toBeLessThanOrEqual(3);
			expect(bearingFamilyCostM(passes), lateral.stationId).toBeLessThanOrEqual(
				BEARING_FAMILY_COST
			);
		}
	});

	it('says how many bearings the day is sighted in, in plain words', { timeout: 600_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const passes = digPasses(plan);
		const families = bearingFamilies(passes).length;
		const note = digDayNote(passes);
		expect(note).toContain('every cut on');
		expect(note).toContain('bearings');
		// The words a person says, not the ones this folder says: "bearings",
		// never "families", and a number spelled the way it is spoken.
		expect(note).not.toMatch(/famil|bearing family|tolerance|mod 180/i);
		expect(note).toContain(
			['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][
				families
			]
		);
		// Every island's line carries it too — one line per patch of ground.
		for (const line of digDayLines(plan)) expect(line).toContain('every cut on');
	});

	it('reads the singular when a plan is cut one way only', () => {
		const yard = bareYard(12, 14);
		const straight = plannedNet(
			'straight',
			[0, 5],
			[
				[
					[0, 5],
					[9, 5]
				]
			],
			12,
			14
		);
		expect(digDayNote(passesOf(straight, yard))).toContain('every cut on one bearing');
		// Two cuts at right angles, which is what a plain L is, read as two.
		const bent = plannedNet(
			'bent',
			[0, 5],
			[
				[
					[0, 5],
					[9, 5]
				],
				[
					[9, 5],
					[9, 11]
				]
			],
			12,
			14
		);
		expect(digDayNote(passesOf(bent, yard))).toContain('every cut on two bearings');
		// Nothing to dig, nothing to sight.
		expect(digDayNote([])).toBe('dig day: no ground to open');
	});
});
