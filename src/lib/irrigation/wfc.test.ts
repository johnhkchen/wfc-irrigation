import { describe, expect, it } from 'vitest';
import type { GridSpec, Vec2 } from './types';
import { dist, pointInRing, rectRing, ringCentroid } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { elevationAt, makeTerrain } from './terrain';
import {
	CONTOUR_GRADE,
	STEEP_WEIGHT,
	buildDripInput,
	dripTrouble,
	scoreNetwork,
	solveDrip,
	validateNetwork
} from './wfc';
import type { DripInput } from './wfc';
import type { DripNetwork, Hydrozone, Plot, Ring, Yard } from './types';
import { E, N, S, W } from './types';

/** Fully passable grid with sensible defaults; override what a test needs. */
function openInput(cols: number, rows: number, over: Partial<DripInput> = {}): DripInput {
	const grid: GridSpec = { origin: [0, 0], cellM: 0.5, cols, rows };
	return {
		zoneId: 'z-test',
		grid,
		passable: new Uint8Array(cols * rows).fill(1),
		source: { col: 0, row: 0 },
		emitters: [],
		maxBands: cols + rows + 10,
		emitterLph: 4,
		seed: 1,
		...over
	};
}

/** 14x14 with a 4x4 impassable block in the middle and 5 scattered emitters. */
function blockedInput(seed: number): DripInput {
	const input = openInput(14, 14, {
		seed,
		maxBands: 60,
		emitters: [
			{ col: 2, row: 2 },
			{ col: 11, row: 2 },
			{ col: 2, row: 11 },
			{ col: 11, row: 11 },
			{ col: 13, row: 7 }
		]
	});
	for (let r = 5; r < 9; r++) for (let c = 5; c < 9; c++) input.passable[r * 14 + c] = 0;
	return input;
}

const cellCenter = (p: { col: number; row: number }, cellM: number): Vec2 => [
	(p.col + 0.5) * cellM,
	(p.row + 0.5) * cellM
];

describe('solveDrip', () => {
	it('lays a straight run down a 10x1 corridor', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		expect(net!.tubingM).toBeCloseTo(9 * 0.5, 9);
	});

	it('returns null when the corridor exceeds maxBands', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 5 });
		expect(solveDrip(input)).toBeNull();
	});

	it('returns null when an emitter is sealed behind an impassable wall', () => {
		const input = openInput(10, 3, {
			source: { col: 0, row: 1 },
			emitters: [{ col: 9, row: 1 }]
		});
		for (let r = 0; r < 3; r++) input.passable[r * 10 + 5] = 0; // full-height wall
		expect(solveDrip(input)).toBeNull();
	});

	it('routes a valid tree around an obstacle to 5 scattered emitters', () => {
		const input = blockedInput(1);
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		for (const e of input.emitters) {
			const cell = net!.cells.find((c) => c.col === e.col && c.row === e.row);
			expect(cell, `emitter (${e.col},${e.row}) reached`).toBeDefined();
			expect(cell!.emitter).toBe(true);
		}
	});

	it('is deterministic for a given seed, and valid for another', () => {
		const a = solveDrip(blockedInput(7));
		const b = solveDrip(blockedInput(7));
		expect(a).not.toBeNull();
		expect(b).toEqual(a);
		const c = solveDrip(blockedInput(8));
		expect(c).not.toBeNull();
		expect(validateNetwork(c!, blockedInput(8))).toEqual([]);
	});

	it('collects samples and returns the lowest-scoring network', () => {
		const input = openInput(10, 10, {
			seed: 3,
			emitters: [
				{ col: 4, row: 8 },
				{ col: 8, row: 2 }
			]
		});
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		const f = net!.fittings;
		for (const k of [f.elbows, f.tees, f.crosses]) {
			expect(Number.isFinite(k)).toBe(true);
			expect(k).toBeGreaterThanOrEqual(0);
		}
		// The score note exposes best and worst collected sample scores.
		const note = net!.notes.find((s) => s.startsWith('score '));
		expect(note).toBeDefined();
		const m = note!.match(/^score ([\d.]+) \(worst sample ([\d.]+)\)/);
		expect(m).not.toBeNull();
		const best = parseFloat(m![1]);
		const worst = parseFloat(m![2]);
		expect(best).toBeLessThanOrEqual(worst);
		// The returned network is the best sample: its recomputed score matches.
		expect(scoreNetwork(net!)).toBeCloseTo(best, 1);
	});
});

describe('validateNetwork', () => {
	it('reports violations for a tampered network', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		// Drop a mid-run cell: pairing, parent, and connectivity all break.
		const tampered = { ...net!, cells: net!.cells.filter((c) => c.col !== 4) };
		expect(validateNetwork(tampered, input).length).toBeGreaterThan(0);
	});
});

/**
 * The sample yard with its fence bed dropped to grade. The bed in the fixture
 * is raised, and a raised bed is laid out in tape rows instead (tape.ts) — the
 * solver only carries supply to its header. Everything below is about the
 * cell-by-cell path, which is what a bed at grade still gets.
 */
const atGradeYard: Yard = {
	...sampleYard,
	plots: sampleYard.plots.map((p) => (p.id === 'fence-bed' ? { ...p, raisedCm: 0 } : p))
};

describe('buildDripInput + solveDrip on the sample yard', () => {
	it('covers a fence bed at grade densely and solves it', { timeout: 30_000 }, () => {
		const zone = sampleZones.find((z) => z.id === 'z-bed')!;
		const input = buildDripInput(zone, atGradeYard);
		expect(input.grid.cellM).toBeCloseTo(0.4, 9); // loam spacing
		expect(input.grid.cols).toBe(75);
		expect(input.grid.rows).toBe(50);

		// Every cell whose center lies inside the bed ring must be an emitter.
		const bed = atGradeYard.plots.find((p) => p.id === 'fence-bed')!;
		const expected = new Set<string>();
		for (let r = 0; r < 50; r++)
			for (let c = 0; c < 75; c++) {
				const p: Vec2 = [(c + 0.5) * 0.4, (r + 0.5) * 0.4];
				if (pointInRing(p, bed.ring)) expected.add(`${c},${r}`);
			}
		expect(new Set(input.emitters.map((e) => `${e.col},${e.row}`))).toEqual(expected);
		expect(input.emitters.length).toBe(135); // the 3x45 strip

		const t0 = performance.now();
		const net = solveDrip(input);
		const elapsed = performance.now() - t0;
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		expect(elapsed).toBeLessThan(10_000); // performance budget
	});

	it('clusters bubblers at the tree wells and solves them', { timeout: 30_000 }, () => {
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const input = buildDripInput(zone, sampleYard);
		const wells = sampleYard.plots.filter((p) => p.kind === 'tree-well');
		expect(wells.length).toBe(4);
		// Bubbler cells are the PASSABLE cells within 0.55 m of each well's
		// centroid. All four wells sit in open ground, so each must get a cluster.
		const { cellM } = input.grid;
		const centroids = wells.map((w) => ringCentroid(w.ring));
		const expectedClusters = wells.map((w, wi) => {
			let count = 0;
			for (let r = 0; r < input.grid.rows; r++)
				for (let c = 0; c < input.grid.cols; c++)
					if (
						input.passable[r * input.grid.cols + c] &&
						dist(cellCenter({ col: c, row: r }, cellM), centroids[wi]) <= 0.55
					)
						count++;
			return { id: w.id, count };
		});
		const populated = expectedClusters.filter((x) => x.count > 0).map((x) => x.id);
		expect(populated).toEqual(['tree-1', 'tree-2', 'tree-3', 'tree-4']);
		for (const { id, count } of expectedClusters) {
			const ctr = centroids[wells.findIndex((w) => w.id === id)];
			const got = input.emitters.filter((e) => dist(cellCenter(e, cellM), ctr) <= 0.55).length;
			expect(got, `cluster size at ${id}`).toBe(count);
		}
		// Every emitter belongs to exactly one well cluster.
		for (const e of input.emitters) {
			const near = centroids.filter((ctr) => dist(cellCenter(e, cellM), ctr) <= 0.55);
			expect(near.length).toBe(1);
		}

		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		// Tubing must at least reach the farthest emitter as the crow flies.
		const src = cellCenter(input.source, input.grid.cellM);
		const lowerBound = Math.max(
			...input.emitters.map((e) => dist(cellCenter(e, input.grid.cellM), src))
		);
		expect(net!.tubingM).toBeGreaterThan(lowerBound);
	});
});

// ---------------------------------------------------------------------------
// Slope: contour preference as weight shaping (T-004-03)
// ---------------------------------------------------------------------------

// Same direction order as the solver: N, E, S, W with y DOWN.
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;

/** Mean |elevation change| over every pipe segment of a solved network, meters. */
function meanRisePerSegmentM(net: DripNetwork, yard: Yard): number {
	const terrain = yard.terrain!;
	const { cols, cellM, origin } = net.grid;
	const at = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];
	const byIdx = new Map(net.cells.map((c) => [c.row * cols + c.col, c]));
	let sum = 0,
		count = 0;
	for (const cell of net.cells)
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			const nc = cell.col + DC[d],
				nr = cell.row + DR[d];
			const nb = byIdx.get(nr * cols + nc);
			if (!nb) continue;
			if (nr * cols + nc < cell.row * cols + cell.col) continue; // count each edge once
			sum += Math.abs(
				elevationAt(terrain, at(cell.col, cell.row)) - elevationAt(terrain, at(nc, nr))
			);
			count++;
		}
	return sum / count;
}

/** The same input minus the slope weights — the unshaped control solve. */
function withoutSlopeWeights(input: DripInput): DripInput {
	const plain: DripInput = { ...input };
	delete plain.perCellWeight;
	return plain;
}

const bankZone = hillyZones.find((z) => z.id === 'z-bank')!;

describe('slope-aware weight shaping', () => {
	it('leaves the solver untouched when no weights are supplied', { timeout: 60_000 }, () => {
		// The sample yard has no terrain, so buildDripInput supplies no weights.
		// The no-op property that matters: absent weights and all-ones weights
		// must land on the exact same network (same seed) — slope shaping only
		// ever acts through non-unit factors.
		const zone = sampleZones.find((z) => z.id === 'z-bed')!;
		const input = buildDripInput(zone, atGradeYard, { seed: 1 });
		expect(input.perCellWeight).toBeUndefined();
		const net = solveDrip(input)!;
		expect(validateNetwork(net, input)).toEqual([]);

		const ones = buildDripInput(zone, atGradeYard, { seed: 1 });
		ones.perCellWeight = new Float32Array(ones.grid.cols * ones.grid.rows * 4).fill(1);
		const netOnes = solveDrip(ones)!;
		// Identical layout; only the informational notes differ (the all-ones
		// run reports slope shaping as on).
		expect({ ...netOnes, notes: [] }).toEqual({ ...net, notes: [] });
	});

	it('depresses only the directions steeper than the contour threshold', () => {
		const input = buildDripInput(bankZone, hillyYard, { seed: 1 });
		const w = input.perCellWeight!;
		const { cols, rows } = input.grid;
		expect(w.length).toBe(cols * rows * 4);
		expect(CONTOUR_GRADE).toBeCloseTo(0.1405, 4); // tan 8 degrees

		// Contours run east-west on this fixture, so east and west are always
		// across the hill and never depressed.
		for (let i = 0; i < cols * rows; i++) {
			expect(w[i * 4 + 1]).toBe(1); // E
			expect(w[i * 4 + 3]).toBe(1); // W
		}
		// The upper bench (1.5 degrees) is flat enough to leave alone; the bank
		// (about 23 degrees) is not.
		const benchRow = 3; // y ~ 1.4 m, above BANK_TOP_Y
		const bankRow = 17; // y ~ 7.0 m, mid-bank
		expect(w[(benchRow * cols + 2) * 4 + 2]).toBe(1); // S off the bench
		expect(w[(bankRow * cols + 2) * 4 + 2]).toBeCloseTo(STEEP_WEIGHT, 6); // S down the bank
		expect(w[(bankRow * cols + 2) * 4 + 0]).toBeCloseTo(STEEP_WEIGHT, 6); // N up the bank
		// Off-grid neighbors stay neutral.
		expect(w[0 * 4 + 0]).toBe(1);
	});

	it(
		'runs flatter pipe down the bank, on average, than the unshaped solve',
		{ timeout: 60_000 },
		() => {
			let shaped = 0,
				plain = 0;
			for (const seed of [1, 2, 3]) {
				const input = buildDripInput(bankZone, hillyYard, { seed });
				const control = withoutSlopeWeights(input);

				const a = solveDrip(input);
				const b = solveDrip(control);
				expect(a, `seed ${seed} shaped solve`).not.toBeNull();
				expect(b, `seed ${seed} control solve`).not.toBeNull();
				expect(validateNetwork(a!, input), `seed ${seed} shaped`).toEqual([]);
				expect(validateNetwork(b!, control), `seed ${seed} control`).toEqual([]);

				shaped += meanRisePerSegmentM(a!, hillyYard);
				plain += meanRisePerSegmentM(b!, hillyYard);
			}
			expect(shaped / 3).toBeLessThan(plain / 3);
		}
	);
});

describe('elevation-band note', () => {
	it('tells the bank zone to split its bottom third off', { timeout: 30_000 }, () => {
		const input = buildDripInput(bankZone, hillyYard, { seed: 1 });
		const net = solveDrip(input)!;
		expect(validateNetwork(net, input)).toEqual([]);
		const note = net.notes.find((n) => n.includes('bottom third'));
		expect(note).toBeDefined();
		expect(note).toMatch(/3\.2 m top to bottom/);
	});

	it(
		'says nothing about splitting when the same zone sits on flat ground',
		{ timeout: 30_000 },
		() => {
			const flat: Yard = {
				...hillyYard,
				terrain: makeTerrain(hillyYard.terrain!.grid, () => 2)
			};
			const input = buildDripInput(bankZone, flat, { seed: 1 });
			expect(input.perCellWeight!.every((f) => f === 1)).toBe(true); // nothing is steep
			const net = solveDrip(input)!;
			expect(validateNetwork(net, input)).toEqual([]);
			expect(net.notes.some((n) => n.includes('bottom third'))).toBe(false);
		}
	);
});

// ---------------------------------------------------------------------------
// Keep-out ground (T-010-01)
// ---------------------------------------------------------------------------

/** A 6 x 6 m yard: open ground, a tap in the corner, one plot to play with. */
function keepOutYard(over: Partial<Plot>, keepOuts?: Ring[]): Yard {
	const yard: Yard = {
		id: 'keep-out-yard',
		name: 'Keep-out yard',
		size: [6, 6],
		plots: [
			{ id: 'bed', name: 'Bed', kind: 'bed', ring: rectRing(4.4, 4.4, 1.2, 1.2) },
			{ id: 'middle', name: 'Middle', kind: 'lawn', ring: rectRing(2, 2, 2, 2), ...over }
		],
		poc: [0.2, 0.2],
		supplyLpm: 30,
		soil: 'loam'
	};
	if (keepOuts) yard.keepOuts = keepOuts;
	return yard;
}

const keepOutZone: Hydrozone = {
	id: 'z-keep-out',
	name: 'Bed',
	method: 'drip',
	plotIds: ['bed'],
	regimen: { minutes: 30, runsPerWeek: 3 }
};

/** The cell indices a mask forbids. */
const blockedCells = (input: DripInput): number[] =>
	[...input.passable].flatMap((v, i) => (v ? [] : [i]));

describe('buildDripInput on keep-out ground', () => {
	it('leaves a plain lawn open and closes the same lawn once it is flagged', () => {
		const open = buildDripInput(keepOutZone, keepOutYard({}), { seed: 1 });
		expect(blockedCells(open)).toEqual([]);

		const flagged = buildDripInput(keepOutZone, keepOutYard({ keepOut: true }), { seed: 1 });
		const { cols, cellM } = flagged.grid;
		const blocked = blockedCells(flagged);
		expect(blocked.length).toBeGreaterThan(0);
		// Exactly the cells whose centers sit in the 2x2 m square at (2,2).
		for (const i of blocked) {
			const [x, y] = [((i % cols) + 0.5) * cellM, (((i / cols) | 0) + 0.5) * cellM];
			expect(x).toBeGreaterThan(2);
			expect(x).toBeLessThan(4);
			expect(y).toBeGreaterThan(2);
			expect(y).toBeLessThan(4);
		}
	});

	it('closes a standalone keep-out that belongs to no plot', () => {
		const yard = keepOutYard({}, [rectRing(2, 2, 2, 2)]);
		const withArea = buildDripInput(keepOutZone, yard, { seed: 1 });
		// A bare ring blocks exactly what the same ring as a flagged plot did.
		const asPlot = buildDripInput(keepOutZone, keepOutYard({ keepOut: true }), { seed: 1 });
		expect(blockedCells(withArea)).toEqual(blockedCells(asPlot));
	});

	it('routes the pipe around flagged ground instead of through it', () => {
		const yard = keepOutYard({ keepOut: true });
		const input = buildDripInput(keepOutZone, yard, { seed: 1 });
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input, yard)).toEqual([]);
		// Nothing landed inside the square, and the bed behind it was still reached.
		const forbidden = new Set(blockedCells(input));
		const { cols } = input.grid;
		for (const cell of net!.cells) expect(forbidden.has(cell.row * cols + cell.col)).toBe(false);
		expect(net!.cells.some((c) => c.emitter)).toBe(true);
	});
});

describe('validateNetwork against the ground itself', () => {
	it('rejects a network laid where the yard says not to dig', () => {
		// Solve on open ground, then ask whether it is legal on a yard whose
		// middle is off limits. The input mask is unchanged — only the yard is —
		// so this is the check re-derived from first principles, not the mask.
		const openYard = keepOutYard({});
		const input = buildDripInput(keepOutZone, openYard, { seed: 1 });
		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input, openYard)).toEqual([]);

		const closedYard = keepOutYard({ keepOut: true });
		const complaints = validateNetwork(net!, input, closedYard);
		expect(complaints.length).toBeGreaterThan(0);
		expect(complaints.every((c) => c.includes('may not be dug'))).toBe(true);
	});

	it('rejects a cell tampered onto ground the mask already forbade', () => {
		const yard = keepOutYard({ keepOut: true });
		const input = buildDripInput(keepOutZone, yard, { seed: 1 });
		const net = solveDrip(input)!;
		expect(validateNetwork(net, input, yard)).toEqual([]);

		const { cols } = input.grid;
		const forbidden = blockedCells(input)[0];
		const tampered: DripNetwork = {
			...net,
			cells: [
				...net.cells,
				{
					col: forbidden % cols,
					row: (forbidden / cols) | 0,
					connections: N,
					band: 1,
					emitter: false
				}
			]
		};
		const complaints = validateNetwork(tampered, input, yard);
		expect(complaints.some((c) => c.includes('impassable'))).toBe(true);
	});

	it('says nothing new when no yard is handed to it', () => {
		const openYard = keepOutYard({});
		const input = buildDripInput(keepOutZone, openYard, { seed: 1 });
		const net = solveDrip(input)!;
		// The same network that the closed yard rejects passes without one.
		expect(validateNetwork(net, input)).toEqual([]);
	});
});

describe('the sample yard is untouched by the keep-out model', () => {
	it('masks exactly what the old kind-only rule masked', () => {
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const input = buildDripInput(zone, sampleYard, { seed: 1 });
		const { cols, rows, cellM } = input.grid;
		const solid = sampleYard.plots.filter((p) => p.kind === 'structure' || p.kind === 'paving');
		expect(sampleYard.plots.some((p) => p.keepOut)).toBe(false);
		expect(sampleYard.keepOuts).toBeUndefined();
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
				const old = solid.some((s) => pointInRing(p, s.ring)) ? 0 : 1;
				expect(input.passable[r * cols + c], `cell (${c},${r})`).toBe(old);
			}
	});

	it('solves seed 1 to the same network as the old mask did', { timeout: 30_000 }, () => {
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const input = buildDripInput(zone, sampleYard, { seed: 1 });

		// The control: the identical input with its mask rebuilt the old way.
		const control: DripInput = { ...input, passable: new Uint8Array(input.passable) };
		const { cols, rows, cellM } = control.grid;
		const solid = sampleYard.plots.filter((p) => p.kind === 'structure' || p.kind === 'paving');
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
				control.passable[r * cols + c] = solid.some((s) => pointInRing(p, s.ring)) ? 0 : 1;
			}

		const net = solveDrip(input);
		expect(net).not.toBeNull();
		expect(net).toEqual(solveDrip(control));
		expect(validateNetwork(net!, input, sampleYard)).toEqual([]);
	});
});

describe('dripTrouble', () => {
	it('stays quiet about a zone that solves', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		expect(solveDrip(input)).not.toBeNull();
		expect(dripTrouble(input)).toBeNull();
	});

	it('says when nothing in the zone asked for water', () => {
		expect(dripTrouble(openInput(6, 6))).toEqual({ kind: 'nothing-to-water' });
	});

	it('says when the ground at the tap may not be opened', () => {
		const input = openInput(6, 6, { emitters: [{ col: 5, row: 5 }] });
		input.passable[0] = 0;
		expect(solveDrip(input)).toBeNull();
		expect(dripTrouble(input)).toEqual({ kind: 'source-blocked' });
	});

	it('says when a wall of never-dig ground cuts the emitters off', () => {
		const input = openInput(6, 6, { emitters: [{ col: 5, row: 5 }] });
		for (let r = 0; r < 6; r++) input.passable[r * 6 + 3] = 0;
		expect(solveDrip(input)).toBeNull();
		expect(dripTrouble(input)).toEqual({ kind: 'unreachable' });
	});

	it('says when the emitter itself sits on ground no pipe may cross', () => {
		const input = openInput(6, 6, { emitters: [{ col: 5, row: 5 }] });
		input.passable[5 * 6 + 5] = 0;
		expect(dripTrouble(input)).toEqual({ kind: 'unreachable' });
	});

	it('measures the run when the far end is past what one drip line holds', () => {
		const input = openInput(20, 1, { emitters: [{ col: 19, row: 0 }], maxBands: 8 });
		expect(solveDrip(input)).toBeNull();
		// 19 cells of half a meter out, against a budget of 8 cells.
		expect(dripTrouble(input)).toEqual({ kind: 'too-far', farthestM: 9.5, budgetM: 4 });
	});
});
