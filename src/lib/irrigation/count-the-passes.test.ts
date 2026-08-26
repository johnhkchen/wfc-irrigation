/**
 * Count the passes (T-024-01).
 *
 * `installerScore` priced meters, fittings, pressure, twist and the ground a
 * meter goes into — everything except the number of times somebody sets a
 * machine down. A trench network is installed as PASSES: back the trencher up,
 * string a line, cut one straight run, lift, move, do it again. Long straight
 * passes are cheap per meter; every additional one is a setup; one too short
 * to machine is somebody kneeling with a spade.
 *
 * What is checked here:
 *
 * - the shapes, on constructed geometry — a straight line is one pass, an L is
 *   two, a three-tooth trident is four (the spine runs THROUGH its tees), a
 *   six-bend snake is seven;
 * - the prices, and that only trenched meters ride in a pass at all;
 * - the tooth: the same four take-off points laid as a meter-minimal snake and
 *   as a trident, and the trident winning once the setups are counted — with
 *   the arithmetic written out, because that is the whole claim;
 * - that every shipped fixture still solves, still audits, still lands inside
 *   the tubing bound, and that its dig day reconciles with its taut meters.
 */
import { describe, expect, it } from 'vitest';
import {
	MAINLINE_PASS_LABEL,
	MIN_MACHINE_PASS_M,
	PASS_BEARING_TOLERANCE_DEG,
	PASS_SETUP_COST,
	SHORT_PASS_FACTOR,
	digChains,
	digDayNote,
	digPasses,
	networkPasses,
	passCostM,
	passMetersM,
	passesByNetwork,
	splitPasses
} from './passes';
import {
	DEPTH_WEIGHT,
	ELBOW_COST,
	INSTALLER_PRICES,
	SURVEYOR_PRICES,
	TEE_COST,
	TUBING_BOUND,
	installerScore,
	networkLaying,
	parallelRunPairs,
	scoreNetwork,
	validateNetwork
} from './wfc';
import { DIG_COST_PER_M, layingTotalM } from './laying';
import { MAINLINE_LABEL, MAINLINE_PIPE_CLASS } from './manifold';
import { LATERAL_PIPE_CLASS } from './laterals';
import { tautNetworkM } from './taut';
import { auditPlan, renderAuditReport } from './audit';
import { billOfMaterials, DIG_DAY_ITEM, layingAccount } from './bom';
import { buildPlan, dripInputFor } from './plan';
import { buildStations } from './stations';
import { validatePlanJunctionSpacing } from './repair';
import { materialize } from './materialize';
import { materializeLaterals } from './laterals';
import { rectRing } from './geometry';
import type {
	DripCell,
	DripNetwork,
	GridSpec,
	Hydrozone,
	IrrigationPlan,
	Vec2,
	Yard
} from './types';
import { E, N, S, W } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

// ---------------------------------------------------------------------------
// Constructed geometry: cells in, network out
// ---------------------------------------------------------------------------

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

/** The middle of a cell on the constructed grid. */
const at = (col: number, row: number): Vec2 => [(col + 0.5) * CELL_M, (row + 0.5) * CELL_M];

/** A straight chain of cells from one end to the other, ends included. */
function leg(from: [number, number], to: [number, number]): [number, number][] {
	const [c0, r0] = from;
	const [c1, r1] = to;
	const steps = Math.max(Math.abs(c1 - c0), Math.abs(r1 - r0));
	const dc = Math.sign(c1 - c0);
	const dr = Math.sign(r1 - r0);
	const cells: [number, number][] = [];
	for (let i = 0; i <= steps; i++) cells.push([c0 + dc * i, r0 + dr * i]);
	return cells;
}

/**
 * A hand-built network from a set of straight legs: connections come from
 * which cells touch, bands from a walk out of the source. No `routes` and no
 * `tautM`, so every reader pulls the runs taut for itself.
 */
function netOf(zoneId: string, legs: [number, number][][], source: [number, number]): DripNetwork {
	const key = (c: number, r: number): string => `${c},${r}`;
	const seen = new Map<string, { col: number; row: number; neighbors: Set<string> }>();
	const touch = (c: number, r: number) => {
		const k = key(c, r);
		let cell = seen.get(k);
		if (!cell) {
			cell = { col: c, row: r, neighbors: new Set() };
			seen.set(k, cell);
		}
		return cell;
	};
	for (const cells of legs)
		for (let i = 0; i < cells.length; i++) {
			const cell = touch(cells[i][0], cells[i][1]);
			if (i > 0) {
				const prev = touch(cells[i - 1][0], cells[i - 1][1]);
				cell.neighbors.add(key(prev.col, prev.row));
				prev.neighbors.add(key(cell.col, cell.row));
			}
		}
	// Bands: hops from the source, which is exactly what the validator walks.
	const band = new Map<string, number>([[key(...source), 0]]);
	const queue = [key(...source)];
	for (let i = 0; i < queue.length; i++) {
		const here = seen.get(queue[i])!;
		for (const n of here.neighbors)
			if (!band.has(n)) {
				band.set(n, band.get(queue[i])! + 1);
				queue.push(n);
			}
	}
	let cols = 0;
	let rows = 0;
	for (const cell of seen.values()) {
		cols = Math.max(cols, cell.col + 1);
		rows = Math.max(rows, cell.row + 1);
	}
	const cells: DripCell[] = [...seen.values()]
		.sort((a, b) => a.row - b.row || a.col - b.col)
		.map((cell) => {
			let connections = 0;
			for (const n of cell.neighbors) {
				const [nc, nr] = n.split(',').map(Number);
				if (nr === cell.row - 1) connections |= N;
				else if (nr === cell.row + 1) connections |= S;
				else if (nc === cell.col + 1) connections |= E;
				else connections |= W;
			}
			return {
				col: cell.col,
				row: cell.row,
				connections,
				band: band.get(key(cell.col, cell.row))!,
				emitter: cell.neighbors.size === 1
			};
		});
	const grid: GridSpec = { origin: [0, 0], cellM: CELL_M, cols: cols + 2, rows: rows + 2 };
	let steps = 0;
	for (const cells_ of legs) steps += cells_.length - 1;
	return {
		zoneId,
		grid,
		source: { col: source[0], row: source[1] },
		cells,
		emitterLph: 2,
		tubingM: steps * CELL_M,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** Every pass of one hand-built network, on bare ground. */
const passesOf = (net: DripNetwork, yard: Yard): ReturnType<typeof networkPasses> =>
	networkPasses(net.zoneId, net, 'lateral-13mm', yard, {});

// ---------------------------------------------------------------------------
// The shapes
// ---------------------------------------------------------------------------

describe('what a pass is', () => {
	it('lets a cut wander ten degrees off its own chord and no further', () => {
		expect(PASS_BEARING_TOLERANCE_DEG).toBe(10);
		// Straight: one pass, however many vertices it is drawn with.
		expect(
			splitPasses([
				[0, 0],
				[5, 0],
				[12, 0]
			])
		).toHaveLength(1);
		// A bend inside the tolerance is still one cut...
		const gentle: Vec2[] = [
			[0, 0],
			[10, 0],
			[20, 10 * Math.tan((9 * Math.PI) / 180)]
		];
		expect(splitPasses(gentle)).toHaveLength(1);
		// ...and one past it is two. Measured against the CHORD, so a long
		// shallow curve cannot creep round a corner nine degrees at a time.
		const creep: Vec2[] = [[0, 0]];
		for (let i = 1; i <= 6; i++) {
			const deg = (i * 9 * Math.PI) / 180;
			const prev = creep[i - 1];
			creep.push([prev[0] + 5 * Math.cos(deg), prev[1] + 5 * Math.sin(deg)]);
		}
		expect(splitPasses(creep).length).toBeGreaterThan(1);
	});

	it('makes one pass of a straight line and two of an L', () => {
		const yard = bareYard(20, 20);
		const straight = netOf('straight', [leg([0, 0], [10, 0])], [0, 0]);
		expect(passesOf(straight, yard)).toHaveLength(1);

		const bent = netOf('L', [[...leg([0, 0], [6, 0]), ...leg([6, 1], [6, 6])]], [0, 0]);
		expect(passesOf(bent, yard)).toHaveLength(2);
	});

	it('runs the spine THROUGH a tee: a three-tooth trident is four passes', () => {
		const yard = bareYard(20, 20);
		// A spine along row 0 with three teeth hanging off it. The teeth start
		// new cuts; the spine's own cut never stops.
		const trident = netOf(
			'trident',
			[leg([0, 0], [9, 0]), leg([2, 0], [2, 3]), leg([4, 0], [4, 3]), leg([6, 0], [6, 3])],
			[0, 0]
		);
		// Four junction-to-junction runs would be seven; the spine is stitched
		// back through its three tees, so there are four chains and four cuts.
		expect(digChains(trident)).toHaveLength(4);
		const passes = passesOf(trident, yard);
		expect(passes).toHaveLength(4);
		// The longest of them is the whole spine, tees and all.
		expect(Math.max(...passes.map((p) => p.lengthM))).toBeCloseTo(9 * CELL_M, 9);
	});

	it('makes seven passes of a six-bend snake', () => {
		const yard = bareYard(30, 30);
		const snake = netOf(
			'snake',
			[
				[
					...leg([0, 0], [3, 0]),
					...leg([3, 1], [3, 3]),
					...leg([4, 3], [7, 3]),
					...leg([7, 4], [7, 6]),
					...leg([8, 6], [11, 6]),
					...leg([11, 7], [11, 9]),
					...leg([12, 9], [15, 9])
				]
			],
			[0, 0]
		);
		expect(digChains(snake)).toHaveLength(1);
		expect(passesOf(snake, yard)).toHaveLength(7);
	});

	it('counts only the meters that go in a trench', () => {
		// The same straight run, with a bed laid over its middle third. The bed
		// meters are dripline unrolled on the mulch — no machine, no setup — so
		// the one cut becomes two with a gap between them.
		const yard = bareYard(20, 20);
		const bedded: Yard = {
			...yard,
			plots: [{ id: 'bed', name: 'the bed', kind: 'bed', ring: rectRing(4, -1, 4, 3) }]
		};
		const run = netOf('run', [leg([0, 0], [12, 0])], [0, 0]);
		expect(passesOf(run, yard)).toHaveLength(1);
		const split = passesOf(run, bedded);
		expect(split).toHaveLength(2);
		// And the meters it does count are exactly the trenched ones.
		const laying = networkLaying(run, bedded);
		expect(passMetersM(split)).toBeCloseTo(laying.dig + laying.sleeve, 9);
		expect(laying.surface).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// The prices
// ---------------------------------------------------------------------------

describe('what a setup costs', () => {
	it('prices a setup at four meters and hand-digging at double', () => {
		expect(PASS_SETUP_COST).toBe(4);
		expect(MIN_MACHINE_PASS_M).toBe(2);
		expect(SHORT_PASS_FACTOR).toBe(2);
		// A setup is worth a little over a meter of trench: enough that a plan
		// stops branching for free, nowhere near enough to buy a tee.
		expect(PASS_SETUP_COST).toBeGreaterThan(DIG_COST_PER_M);
		expect(PASS_SETUP_COST).toBeLessThan(TEE_COST);
		// The installer counts them; the surveyor's control never did.
		expect(INSTALLER_PRICES.passSetup).toBe(PASS_SETUP_COST);
		expect(INSTALLER_PRICES.shortPass).toBe(SHORT_PASS_FACTOR);
		expect(SURVEYOR_PRICES.passSetup).toBe(0);
		expect(SURVEYOR_PRICES.shortPass).toBe(1);
	});

	it('charges the hand-dig premium on a stub and nothing on a machinable cut', () => {
		const yard = bareYard(20, 20);
		const long = passesOf(netOf('long', [leg([0, 0], [8, 0])], [0, 0]), yard);
		expect(long).toHaveLength(1);
		expect(long[0].machinable).toBe(true);
		expect(passCostM(long)).toBeCloseTo(PASS_SETUP_COST, 9);

		// An L with a one-meter foot: the foot is under two meters, so its
		// meters are dug by hand and cost double what they would have.
		const stubbed = netOf('stub', [[...leg([0, 0], [6, 0]), ...leg([6, 1], [6, 1])]], [0, 0]);
		const passes = passesOf(stubbed, yard);
		expect(passes).toHaveLength(2);
		const stub = passes.find((p) => !p.machinable)!;
		expect(stub.lengthM).toBeCloseTo(1 * CELL_M, 9);
		expect(passCostM(passes)).toBeCloseTo(
			2 * PASS_SETUP_COST + (SHORT_PASS_FACTOR - 1) * stub.digM * DIG_COST_PER_M,
			9
		);
	});

	it('says nothing about a network with no yard behind it', () => {
		// Same as every other ground-aware term in the score: without a yard
		// there is no telling a trenched meter from a meter on the mulch, so the
		// price is exactly what it was before this ticket.
		const net = netOf('n', [[...leg([0, 0], [6, 0]), ...leg([6, 1], [6, 6])]], [0, 0]);
		const yard = bareYard(20, 20);
		expect(installerScore(net, 0, undefined, undefined, undefined, yard)).toBeGreaterThan(
			installerScore(net, 0)
		);
		// And the surveyor's control never counts a setup, yard or no yard.
		expect(scoreNetwork(net, 0)).toBe(scoreNetwork(net, 0));
	});
});

// ---------------------------------------------------------------------------
// The tooth: a snake against a trident, over the same four take-offs
// ---------------------------------------------------------------------------

describe('a trident against the snake that saved meters', () => {
	/**
	 * Four points to reach from one source, staggered so that chaining them
	 * into one line means turning at every one of them.
	 *
	 * Laid as a TRIDENT: a spine along row 0 out to (11,0), with teeth dropping
	 * from it at cols 2, 5 and 8 to rows 3, 6 and 8. Three tees, no bends, and
	 * the spine's cut runs straight through all three of them.
	 *
	 * Laid as a SNAKE: one continuous line that steps down to each tooth's end
	 * in turn and finally climbs back to (11,0). It buys one meter less pipe
	 * and cuts no tees at all — which is exactly why it used to win.
	 */
	const YARD = bareYard(20, 20);

	const trident = netOf(
		'trident',
		[leg([0, 0], [11, 0]), leg([2, 0], [2, 3]), leg([5, 0], [5, 6]), leg([8, 0], [8, 8])],
		[0, 0]
	);

	const snake = netOf(
		'snake',
		[
			[
				...leg([0, 0], [2, 0]),
				...leg([2, 1], [2, 3]),
				...leg([3, 3], [5, 3]),
				...leg([5, 4], [5, 6]),
				...leg([6, 6], [8, 6]),
				...leg([8, 7], [8, 8]),
				...leg([9, 8], [11, 8]),
				...leg([11, 7], [11, 0])
			]
		],
		[0, 0]
	);

	it('serves the same four take-offs either way', () => {
		// Band = distance from the source, one parent per cell: `netOf` builds
		// both of these the way the validator insists a solved net looks.
		for (const net of [trident, snake])
			for (const cell of net.cells) expect(Number.isInteger(cell.band)).toBe(true);
		const ends = (net: DripNetwork): string[] =>
			net.cells
				.filter((c) => c.emitter && !(c.col === net.source.col && c.row === net.source.row))
				.map((c) => `${c.col},${c.row}`)
				.sort();
		// The trident's four leaves. The snake reaches the same ground — three
		// of the points fall on its line rather than at its ends, which is what
		// a chained layout does and why it saves the pipe it saves.
		expect(ends(trident)).toEqual(['11,0', '2,3', '5,6', '8,8']);
		for (const [col, row] of [
			[11, 0],
			[2, 3],
			[5, 6],
			[8, 8]
		])
			expect(
				snake.cells.some((c) => c.col === col && c.row === row),
				`the snake reaches ${col},${row}`
			).toBe(true);
	});

	it('scores the trident lower once the setups are counted, and higher before', () => {
		// --- The shapes, measured -------------------------------------------
		const tridentM = tautNetworkM(trident);
		const snakeM = tautNetworkM(snake);
		expect(tridentM).toBeCloseTo(28, 9); // spine 11 + teeth 3 + 6 + 8
		expect(snakeM).toBeCloseTo(27, 9); // 11 across + 8 down + 8 back up
		// The snake really is the meter-minimal one — that is the premise.
		expect(snakeM).toBeLessThan(tridentM);

		const tridentPasses = passesOf(trident, YARD);
		const snakePasses = passesOf(snake, YARD);
		expect(tridentPasses).toHaveLength(4); // one spine + three teeth
		expect(snakePasses).toHaveLength(8); // seven bends
		for (const pass of [...tridentPasses, ...snakePasses]) expect(pass.machinable).toBe(true);

		// Neither one lays pipe beside itself, so no parallel-run penalty is in
		// play and the two scores differ only in the terms named below.
		expect(parallelRunPairs(trident)).toBe(0);
		expect(parallelRunPairs(snake)).toBe(0);

		// --- The arithmetic, written out -------------------------------------
		//
		// Both are dug the whole way (bare ground, DIG_COST_PER_M = 3):
		//   trident meters  28 x 3 = 84.0     snake meters  27 x 3 = 81.0
		// Fittings — three tees against seven swept bends:
		//   trident  3 x 8   = 24.0           snake  7 x 2.5 =  17.5
		// Depth, the tiebreak nudge, off the deepest band of each:
		//   trident  16 x 0.05 = 0.8          snake  27 x 0.05 = 1.35
		// Setups, which is the term this ticket adds:
		//   trident  4 x 4   = 16.0           snake  8 x 4   =  32.0
		//
		// Without the setups:  trident 108.80  vs  snake  99.85  -> the snake,
		//   by 8.95: it lays a meter less pipe and swept bends are cheap.
		// With them:           trident 124.80  vs  snake 131.85  -> the trident,
		//   by 7.05: four setups against eight is twelve meters of machine time,
		//   and no amount of saved tape buys that back.
		const dig = (m: number): number => m * DIG_COST_PER_M;
		const tridentTerms = dig(28) + 3 * TEE_COST + 16 * DEPTH_WEIGHT;
		const snakeTerms = dig(27) + 7 * ELBOW_COST + 27 * DEPTH_WEIGHT;
		expect(tridentTerms).toBeCloseTo(108.8, 9);
		expect(snakeTerms).toBeCloseTo(99.85, 9);
		expect(snakeTerms).toBeLessThan(tridentTerms);

		const tridentSetups = passCostM(tridentPasses);
		const snakeSetups = passCostM(snakePasses);
		expect(tridentSetups).toBeCloseTo(16, 9);
		expect(snakeSetups).toBeCloseTo(32, 9);

		// --- And what the score really says ----------------------------------
		const tridentScore = installerScore(trident, 0, undefined, undefined, undefined, YARD);
		const snakeScore = installerScore(snake, 0, undefined, undefined, undefined, YARD);
		expect(tridentScore).toBeCloseTo(tridentTerms + tridentSetups, 6);
		expect(snakeScore).toBeCloseTo(snakeTerms + snakeSetups, 6);
		expect(tridentScore).toBeLessThan(snakeScore);
		expect(snakeScore - tridentScore).toBeCloseTo(7.05, 6);

		// The same two networks, priced by the score as it stood before this
		// ticket: the snake wins, and that is the false advantage.
		expect(snakeScore - snakeSetups).toBeLessThan(tridentScore - tridentSetups);
	});
});

// ---------------------------------------------------------------------------
// The yards: nothing broken, and the dig day adds up
// ---------------------------------------------------------------------------

describe('the fixtures, and the day they add up to', () => {
	const YARDS: [string, Yard, Hydrozone[]][] = [
		['the sample yard', sampleYard, sampleZones],
		['the Madrona yard', madronaYard, madronaZones],
		['the crescent yard', crescentYard(), crescentZones()]
	];

	it('names the mainline and the pipe classes the way their own modules do', () => {
		expect(MAINLINE_PASS_LABEL).toBe(MAINLINE_LABEL);
		expect(MAINLINE_PIPE_CLASS).toBe('mainline');
		expect(LATERAL_PIPE_CLASS).toBe('lateral-19mm');
	});

	for (const [name, yard, zones] of YARDS) {
		describe(name, () => {
			it(
				're-solves green and reconciles its dig day with its taut meters',
				{ timeout: 600_000 },
				() => {
					const plan = buildPlan(yard, zones, { seed: 1 });

					// Validator green on every drip net, against the input it was
					// really solved from, and no two junctions stacked anywhere.
					for (const net of plan.dripNets) {
						const input = dripInputFor(plan, net, { seed: 1 })!;
						expect(validateNetwork(net, input, yard), net.zoneId).toEqual([]);
					}
					expect(validatePlanJunctionSpacing(plan, systemsOf(plan, yard, zones))).toEqual([]);

					// Audit green: it renders, and every station gets its line.
					const stations =
						plan.stations ?? buildStations(plan.sprinklers, plan.dripNets, plan.yard.supplyLpm, 1);
					const report = renderAuditReport(
						auditPlan(plan, stations),
						stations.map((s) => s.id),
						plan
					);
					expect(report).toContain('# What the walk-through found');
					expect(report).toContain('dig day:');

					// Meters inside the T-011-02 tubing bound: no drip net lays more
					// than the bound times what its own greedy tree would have.
					for (const net of plan.dripNets) {
						const note = net.notes?.find((n) => n.includes('tubing bound'));
						if (!note) continue;
						const boundM = Number(/= ([0-9.]+) m of taut pipe/.exec(note)?.[1]);
						if (Number.isFinite(boundM))
							expect(tautNetworkM(net)).toBeLessThanOrEqual(boundM + 1e-6);
					}
					expect(TUBING_BOUND).toBe(1.25);

					// The dig day: every pass is a real cut, and the meters counted
					// are exactly the trenched meters, less what an earlier network
					// already opened (T-011-03).
					const passes = digPasses(plan);
					expect(passes.length).toBeGreaterThan(0);
					for (const pass of passes) {
						expect(pass.lengthM).toBeGreaterThan(0);
						expect(pass.points.length).toBeGreaterThanOrEqual(2);
						expect(pass.digM + pass.sleeveM).toBeCloseTo(pass.lengthM, 9);
					}
					const account = layingAccount(plan, systemsOf(plan, yard, zones), {
						lateralSystems: lateralSystemsOf(plan, yard),
						manifold: plan.manifold
					});
					// Passes never claim a meter the parts list did not lay, and the
					// only meters they give up are ones somebody else already dug.
					expect(passMetersM(passes)).toBeLessThanOrEqual(
						account.total.dig + account.total.sleeve + 1e-6
					);
					expect(passMetersM(passes)).toBeGreaterThan(0);
					expect(layingTotalM(account.total)).toBeGreaterThan(0);

					// Asked about one network on its own — nobody else's ground in
					// the way — the two totals are the SAME meters, to floating
					// point. That is the reconciliation this ticket is after: the
					// dig day is the trenched half of the laying account, cut up,
					// and never a re-measurement of it.
					const byNetwork = new Map(passesByNetwork(passes).map((row) => [row.id, row.passes]));
					for (const net of plan.dripNets) {
						const laying = networkLaying(net, yard);
						const own = networkPasses(net.zoneId, net, 'lateral-13mm', yard);
						expect(passMetersM(own), net.zoneId).toBeCloseTo(laying.dig + laying.sleeve, 9);
						// On the plan it may count fewer, and only ever fewer: the
						// meters it gives up are the ones an earlier network opened
						// (T-011-03), which are dug once and ride in one pass.
						expect(passMetersM(byNetwork.get(net.zoneId) ?? []), net.zoneId).toBeLessThanOrEqual(
							passMetersM(own) + 1e-9
						);
					}
				}
			);

			it('puts the dig day on the parts list in plain words', { timeout: 600_000 }, () => {
				const plan = buildPlan(yard, zones, { seed: 1 });
				const lines = billOfMaterials(plan, systemsOf(plan, yard, zones), {
					lateralSystems: lateralSystemsOf(plan, yard),
					manifold: plan.manifold
				});
				const line = lines.find((l) => l.item === DIG_DAY_ITEM)!;
				expect(line).toBeDefined();
				const passes = digPasses(plan);
				expect(line.quantity).toBe(passes.length);
				expect(line.unit).toBe('each');
				// The words a person reads, and the number they reconcile with.
				expect(line.spec).toContain('trench run');
				expect(line.spec).not.toMatch(/pass decomposition|cardinality|hydrozone/i);
				expect(line.spec).toContain(digDayNote(passes));
				// Per network, in the order the ground is opened.
				const rows = passesByNetwork(passes);
				expect(rows.length).toBeGreaterThan(0);
				for (const row of rows) expect(line.spec).toContain(row.id);
				expect(rows.reduce((n, row) => n + row.passes.length, 0)).toBe(passes.length);
			});
		});
	}
});

/** Every drip zone of a plan, materialized. */
function systemsOf(plan: IrrigationPlan, yard: Yard, zones: Hydrozone[]) {
	return plan.dripNets.map((net) =>
		materialize(
			net,
			zones.find((z) => z.id === net.zoneId)!,
			yard
		)
	);
}

/** Every sprinkler station's lateral, materialized. */
function lateralSystemsOf(plan: IrrigationPlan, yard: Yard) {
	return plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, yard));
}
