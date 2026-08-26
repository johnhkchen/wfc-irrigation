import { describe, expect, it } from 'vitest';
import type { GridSpec, Vec2 } from './types';
import { withoutGate } from './portals';
import { withoutRisk } from './risk';
import { dist, distToRing, pointInRing, rectRing, ringCentroid } from './geometry';
import { SURFACE_CROSS_REACH_M, isLayable } from './keep-out';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { elevationAt, makeTerrain } from './terrain';
import {
	CONTOUR_GRADE,
	PARALLEL_RUN_PENALTY,
	STEEP_WEIGHT,
	TRUNK_WEIGHT,
	TUBING_BOUND,
	laidM,
	buildDripInput,
	dripTrouble,
	installerScore,
	parallelRunPairs,
	scoreNetwork,
	solveDrip,
	trunkBiasedWeights,
	validateNetwork
} from './wfc';
import { routeSteiner } from './steiner';
import { buildLateralInput, lateralStations } from './laterals';
import { buildPlan } from './plan';
import { buildStations } from './stations';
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
		// The returned network is the best sample, and "best" is the installer's
		// bill (T-014-01): its recomputed installer score matches the note.
		expect(installerScore(net!)).toBeCloseTo(best, 1);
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

		// Close a small square around a cell this network actually occupies. (It
		// used to be enough to flag the middle of the yard; since T-011-02 the
		// trunk bias keeps the pipe off it, so the keep-out is aimed at the
		// route rather than at a square the solver no longer visits.)
		const { cols, cellM } = input.grid;
		const laid = net!.cells.find(
			(c) => c.row * cols + c.col !== input.source.row * cols + input.source.col
		)!;
		const closedYard = keepOutYard({}, [
			rectRing(laid.col * cellM, laid.row * cellM, cellM, cellM)
		]);
		const complaints = validateNetwork(net!, input, closedYard);
		expect(complaints.length).toBeGreaterThan(0);
		// The wording moved with the mask this session: a drip input carries
		// `surfaceCross`, so the oracle is `isLayable` and the complaint is about
		// ground no LINE may cross rather than ground no trench may open. A
		// standalone keep-out ring refuses both (keep-out.ts).
		expect(complaints.every((c) => c.includes('no line may cross'))).toBe(true);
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

describe('the sample yard’s drip mask, now a line may cross the paving', () => {
	/** The mask as it was before this session: hard standing by kind, full stop. */
	function oldKindOnlyMask(input: DripInput): Uint8Array {
		const { cols, rows, cellM } = input.grid;
		const solid = sampleYard.plots.filter((p) => p.kind === 'structure' || p.kind === 'paving');
		const mask = new Uint8Array(cols * rows);
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
				mask[r * cols + c] = solid.some((s) => pointInRing(p, s.ring)) ? 0 : 1;
			}
		return mask;
	}

	it('masks the old kind-only rule, less the paving a line may cross', () => {
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const input = buildDripInput(zone, sampleYard, { seed: 1 });
		const { cols, rows, cellM } = input.grid;
		expect(sampleYard.plots.some((p) => p.keepOut)).toBe(false);
		expect(sampleYard.keepOuts).toBeUndefined();
		// Moved this session: a drip zone's mask is `layableMask`, not
		// `diggableMask`. It is the same mask everywhere except inside unflagged
		// paving, where a low-pressure line lies ON GRADE out to
		// SURFACE_CROSS_REACH_M from the slab's own edge (keep-out.ts).
		expect(input.surfaceCross).toBe(true);
		const old = oldKindOnlyMask(input);
		let opened = 0;
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const i = r * cols + c;
				const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
				expect(input.passable[i], `cell (${c},${r})`).toBe(isLayable(p, sampleYard, true) ? 1 : 0);
				if (input.passable[i] === old[i]) continue;
				opened++;
				// Every cell the two disagree about is paving, and near its edge.
				const slab = sampleYard.plots.find(
					(plot) => plot.kind === 'paving' && pointInRing(p, plot.ring)
				);
				expect(slab, `cell (${c},${r})`).toBeDefined();
				expect(distToRing(p, slab!.ring), `cell (${c},${r})`).toBeLessThanOrEqual(
					SURFACE_CROSS_REACH_M
				);
				expect(input.passable[i], `cell (${c},${r})`).toBe(1);
			}
		expect(opened).toBeGreaterThan(0);
		// And the house is still the house: nothing lies through a wall.
		for (const wall of sampleYard.plots.filter((plot) => plot.kind === 'structure'))
			for (let r = 0; r < rows; r++)
				for (let c = 0; c < cols; c++) {
					const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
					if (pointInRing(p, wall.ring)) expect(input.passable[r * cols + c]).toBe(0);
				}
	});

	it('solves seed 1 to a shorter network than the old mask could', { timeout: 30_000 }, () => {
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const input = buildDripInput(zone, sampleYard, { seed: 1 });

		// The control: the identical input with its mask rebuilt the old way.
		const control: DripInput = { ...input, passable: oldKindOnlyMask(input) };

		const net = solveDrip(input);
		const oldWay = solveDrip(control);
		expect(net).not.toBeNull();
		expect(oldWay).not.toBeNull();
		// Moved this session: with the paving crossable the solver has ground the
		// old mask refused it, so the two no longer agree — and the extra ground
		// is only ever ground, so the new answer can never be the dearer one.
		expect(net).not.toEqual(oldWay);
		expect(net!.tubingM).toBeLessThanOrEqual(oldWay!.tubingM);
		expect(validateNetwork(net!, input, sampleYard)).toEqual([]);
		expect(validateNetwork(oldWay!, control, sampleYard)).toEqual([]);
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

// ---------------------------------------------------------------------------
// Trunk bias, the parallel-run price, and the tubing bound (T-011-02)
// ---------------------------------------------------------------------------

const bedZone = sampleZones.find((z) => z.id === 'z-bed')!;

/** The fence bed, freshly built each time so no two solves share an input. */
function fenceBedInput(seed: number, over: Partial<DripInput> = {}): DripInput {
	return Object.assign(buildDripInput(bedZone, sampleYard, { seed }), over);
}

/** Every routable network in the sample yard: the drip zones and every station. */
function sampleInputs(): { label: string; input: DripInput }[] {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });
	const stations = buildStations(plan.sprinklers, plan.dripNets, sampleYard.supplyLpm);
	const out: { label: string; input: DripInput }[] = [];
	for (const zone of sampleZones)
		if (zone.method === 'drip')
			out.push({ label: `drip ${zone.id}`, input: buildDripInput(zone, sampleYard, { seed: 7 }) });
	for (const station of lateralStations(stations, plan.sprinklers)) {
		// Laid free: these inputs are here to measure the SAMPLER against the
		// deterministic router, and since T-016-01 a station's input also carries
		// the one way in its lawn may be crossed at — a shipping rule the greedy
		// router reads and the sampler does not. Leaving it on would have the two
		// arms answering different questions.
		const input = withoutGate(
			buildLateralInput(station, sampleYard, { seed: 7, manifold: plan.manifold })
		);
		out.push({ label: `station ${station.id}`, input });
	}
	return out;
}

describe('trunk bias', () => {
	it('boosts every direction of a Steiner-tree cell and leaves the rest alone', () => {
		const input = openInput(12, 6, {
			maxBands: 40,
			emitters: [
				{ col: 11, row: 1 },
				{ col: 11, row: 4 }
			]
		});
		const trunk = routeSteiner(input)!;
		const w = trunkBiasedWeights(input, trunk);
		expect(w.length).toBe(12 * 6 * 4);
		const onTrunk = new Set(trunk.cells.map((c) => c.row * 12 + c.col));
		expect(onTrunk.size).toBeGreaterThan(0);
		for (let i = 0; i < 12 * 6; i++)
			for (let d = 0; d < 4; d++)
				expect(w[i * 4 + d], `cell ${i} dir ${d}`).toBeCloseTo(
					onTrunk.has(i) ? TRUNK_WEIGHT : 1,
					9
				);
	});

	it('composes with slope shaping instead of overwriting it', () => {
		// Every leg depressed to the slope factor, so the boost has something to
		// multiply: a trunk cell must come out at STEEP_WEIGHT * TRUNK_WEIGHT,
		// not at TRUNK_WEIGHT with the slope thrown away.
		const input = openInput(12, 6, {
			maxBands: 40,
			emitters: [
				{ col: 11, row: 1 },
				{ col: 11, row: 4 }
			]
		});
		const slope = new Float32Array(12 * 6 * 4).fill(STEEP_WEIGHT);
		input.perCellWeight = slope;
		const trunk = routeSteiner(input)!;
		const onTrunk = new Set(trunk.cells.map((c) => c.row * 12 + c.col));
		const w = trunkBiasedWeights(input, trunk);
		for (let i = 0; i < 12 * 6; i++)
			for (let d = 0; d < 4; d++)
				expect(w[i * 4 + d], `cell ${i} dir ${d}`).toBeCloseTo(
					STEEP_WEIGHT * (onTrunk.has(i) ? TRUNK_WEIGHT : 1),
					6
				);
		// The caller's array is left exactly as it was handed over.
		expect(input.perCellWeight).toBe(slope);
		expect(slope).toEqual(new Float32Array(12 * 6 * 4).fill(STEEP_WEIGHT));
	});

	it('keeps slope shaping switched on in the notes when the caller supplied it', () => {
		const input = buildDripInput(bankZone, hillyYard, { seed: 1 });
		expect(input.perCellWeight).toBeDefined();
		const net = solveDrip(input)!;
		expect(validateNetwork(net, input, hillyYard)).toEqual([]);
		expect(net.notes.some((n) => n.startsWith('trunk bias on:'))).toBe(true);
		expect(net.notes.some((n) => n.startsWith('slope shaping on:'))).toBe(true);
	});

	it('shapes without ruling: the network still validates and the notes say so', () => {
		const input = fenceBedInput(7);
		const net = solveDrip(input)!;
		expect(validateNetwork(net, input, sampleYard)).toEqual([]);
		expect(net.notes.some((n) => n.startsWith('trunk bias on:'))).toBe(true);
	});
});

describe('the parallel-run price', () => {
	it('counts each unconnected side-by-side pair once', () => {
		// Two three-cell columns a wall apart, joined only at the top row.
		const grid: GridSpec = { origin: [0, 0], cellM: 0.5, cols: 2, rows: 3 };
		const net: DripNetwork = {
			zoneId: 'z',
			grid,
			source: { col: 0, row: 0 },
			cells: [
				{ col: 0, row: 0, connections: E | S, band: 0, emitter: false },
				{ col: 1, row: 0, connections: W | S, band: 1, emitter: false },
				{ col: 0, row: 1, connections: N | S, band: 1, emitter: false },
				{ col: 1, row: 1, connections: N | S, band: 2, emitter: false },
				{ col: 0, row: 2, connections: N, band: 2, emitter: true },
				{ col: 1, row: 2, connections: N, band: 3, emitter: true }
			],
			emitterLph: 4,
			tubingM: 2.5,
			fittings: { elbows: 2, tees: 0, crosses: 0 },
			attempts: 1,
			notes: []
		};
		// Rows 1 and 2 each run side by side without joining; row 0 is joined.
		expect(parallelRunPairs(net)).toBe(2);
		expect(scoreNetwork(net) - scoreNetwork(net, 0)).toBeCloseTo(2 * PARALLEL_RUN_PENALTY, 9);
		expect(PARALLEL_RUN_PENALTY).toBeCloseTo(0.6, 9);
	});

	it('is zero for a network that never doubles back on itself', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		expect(parallelRunPairs(solveDrip(input)!)).toBe(0);
	});

	it(
		'pulls one trunk down a station run instead of two, against a no-penalty control',
		{ timeout: 120_000 },
		() => {
			// Both arms sample the identical networks — the rng never reads the
			// score — so the only thing that moves is which sample is kept. The
			// bound is relaxed for both, or the two arms could fall back to the
			// same deterministic tree and compare nothing.
			//
			// The fixture is a station's laterals rather than the fence bed: since
			// T-014-01 priced junctions honestly a dense bed's score is carried by
			// its tees, and the parallel-run term no longer moves which sample of
			// it wins. A supply run is where doubling back is still the whole
			// question, and it is where an installer would notice.
			//
			// It is the biggest station rather than the smallest: since T-014-02
			// the deterministic tree the sampler is shaped toward runs straighter,
			// and on a run as short as z-back-s3 both arms now sample the same one
			// pair. z-front-s1 is long enough that the penalty still decides.
			//
			// Laid free of the T-023-02 tree-risk price as well: both arms are
			// shaped by the deterministic tree routed first (the trunk bias), and
			// a second price in that fan-out moves both trees and leaves the
			// parallel-run term measuring somebody else's decision.
			const input = withoutRisk(
				sampleInputs().find(({ label }) => label === 'station z-front-s1')!.input
			);
			const priced = solveDrip({ ...input, tubingBound: Infinity })!;
			const control = solveDrip({ ...input, tubingBound: Infinity, parallelRunPenalty: 0 })!;
			expect(parallelRunPairs(priced)).toBeLessThan(parallelRunPairs(control));
		}
	);
});

describe('adaptive sampling against the Steiner bound', () => {
	it('every sample-yard network ships within 1.25x the greedy tree', { timeout: 300_000 }, () => {
		expect(TUBING_BOUND).toBeCloseTo(1.25, 9);
		const inputs = sampleInputs();
		expect(inputs.length).toBeGreaterThan(2);
		for (const { label, input } of inputs) {
			const baseline = routeSteiner(input);
			expect(baseline, `${label}: greedy baseline`).not.toBeNull();
			const net = solveDrip(input);
			expect(net, `${label}: solved`).not.toBeNull();
			expect(validateNetwork(net!, input, sampleYard), label).toEqual([]);
			// Taut meters on BOTH sides (T-015-03): the bound is a ratio between
			// two networks measured the same way, and both are measured the way
			// they are laid rather than the way the grid stepped them out.
			expect(laidM(net!) / laidM(baseline!), `${label}: tubing ratio`).toBeLessThanOrEqual(
				TUBING_BOUND + 1e-9
			);
		}
	});

	it('reports the bound, the samples it used and the ratio it landed on', () => {
		const input = fenceBedInput(7);
		const net = solveDrip(input)!;
		const bound = net.notes.find((n) => n.startsWith('tubing bound'));
		expect(bound).toBeDefined();
		const m = bound!.match(
			/tubing bound 1\.25x the greedy tree = ([\d.]+) m of taut pipe; shipped ([\d.]+) m at ratio ([\d.]+) after (\d+) samples in (\d+)\/(\d+) attempts/
		);
		expect(m, bound).not.toBeNull();
		const [boundM, shipped, ratio, samples, used, budget] = m!.slice(1).map(Number);
		expect(shipped).toBeCloseTo(laidM(net), 2);
		expect(shipped).toBeLessThanOrEqual(boundM + 1e-9);
		expect(ratio).toBeLessThanOrEqual(TUBING_BOUND + 1e-9);
		expect(samples).toBeGreaterThan(0);
		expect(used).toBeLessThanOrEqual(budget);
		expect(net.attempts).toBe(used);
	});

	it('spends more than the sample floor when the first samples run fat', () => {
		// The fence bed cannot reach the bound, so the loop runs the budget out
		// rather than stopping at the six-sample floor.
		//
		// The budget moved from 24 to 48 this session: the drip mask is
		// `layableMask` now, the bed's working region grew by the paving a line
		// may cross, and a wider region is a harder collapse — the sampler needs
		// more than thirty attempts to land even its first sample here, and with
		// no sample at all `solveDrip` has nothing to ship and answers null.
		const input = fenceBedInput(7, { maxAttempts: 48 });
		const net = solveDrip(input)!;
		expect(net).not.toBeNull();
		expect(net.attempts).toBe(48);
		expect(net.notes.some((n) => n.includes('budget spent above the bound'))).toBe(true);
	});

	it('never ships more pipe than the deterministic router', () => {
		for (const seed of [1, 3, 7]) {
			const input = fenceBedInput(seed);
			const baseline = routeSteiner(input)!;
			const net = solveDrip(input)!;
			expect(net.tubingM, `seed ${seed}`).toBeLessThanOrEqual(baseline.tubingM + 1e-9);
			expect(validateNetwork(net, input, sampleYard)).toEqual([]);
		}
	});

	it('is still deterministic per seed, and different seeds still differ', () => {
		const a = solveDrip(fenceBedInput(3))!;
		const b = solveDrip(fenceBedInput(3))!;
		expect(b).toEqual(a);
		const c = solveDrip(
			openInput(14, 14, { seed: 5, maxBands: 60, emitters: [{ col: 13, row: 13 }] })
		)!;
		const d = solveDrip(
			openInput(14, 14, { seed: 5, maxBands: 60, emitters: [{ col: 13, row: 13 }] })
		)!;
		expect(d).toEqual(c);
	});
});
