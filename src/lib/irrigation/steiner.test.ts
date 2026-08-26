import { describe, expect, it, vi } from 'vitest';
import type { DripNetwork, GridSpec } from './types';
import {
	buildDripInput,
	INSTALLER_SCORE_TERMS,
	installerScore,
	laidM,
	PARALLEL_RUN_PENALTY,
	validateNetwork
} from './wfc';
import type { DripInput } from './wfc';
import { ADJACENT_COST, OPEN_COST, compareRouters, improveSteiner, routeSteiner } from './steiner';
import { buildLateralInput, lateralStations } from './laterals';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { isLayable } from './keep-out';
import type { Vec2 } from './types';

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

describe('routeSteiner', () => {
	it('lays a straight run down a 10x1 corridor', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		const net = routeSteiner(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		expect(net!.tubingM).toBeCloseTo(9 * 0.5, 9);
	});

	it('returns null when the corridor exceeds maxBands', () => {
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 5 });
		expect(routeSteiner(input)).toBeNull();
	});

	it('returns null when an emitter is sealed behind an impassable wall', () => {
		const input = openInput(10, 3, {
			source: { col: 0, row: 1 },
			emitters: [{ col: 9, row: 1 }]
		});
		for (let r = 0; r < 3; r++) input.passable[r * 10 + 5] = 0; // full-height wall
		expect(routeSteiner(input)).toBeNull();
	});

	it('returns null when there is nothing to water', () => {
		expect(routeSteiner(openInput(6, 6))).toBeNull();
	});

	it('returns null when the source sits on ground no trench may open', () => {
		const input = openInput(6, 6, { emitters: [{ col: 5, row: 5 }] });
		input.passable[0] = 0;
		expect(routeSteiner(input)).toBeNull();
	});

	it('routes a valid tree around an obstacle to 5 scattered emitters', () => {
		const input = blockedInput(1);
		const net = routeSteiner(input);
		expect(net).not.toBeNull();
		expect(validateNetwork(net!, input)).toEqual([]);
		for (const e of input.emitters) {
			const cell = net!.cells.find((c) => c.col === e.col && c.row === e.row);
			expect(cell, `emitter (${e.col},${e.row}) reached`).toBeDefined();
			expect(cell!.emitter).toBe(true);
		}
		// Nothing crosses the blocked square.
		for (const c of net!.cells) expect(input.passable[c.row * 14 + c.col]).toBe(1);
	});

	it('bands are tree depth: every cell is its parent hop count from the source', () => {
		const input = blockedInput(1);
		const net = routeSteiner(input)!;
		const byIdx = new Map(net.cells.map((c) => [c.row * 14 + c.col, c]));
		for (const c of net.cells) {
			if (c.col === net.source.col && c.row === net.source.row) {
				expect(c.band).toBe(0);
				continue;
			}
			const neighbors = [
				[0, -1, 1],
				[1, 0, 2],
				[0, 1, 4],
				[-1, 0, 8]
			] as const;
			const parents = neighbors.filter(([dc, dr, bit]) => {
				if (!(c.connections & bit)) return false;
				const nb = byIdx.get((c.row + dr) * 14 + (c.col + dc));
				return nb !== undefined && nb.band === c.band - 1;
			});
			expect(parents, `cell (${c.col},${c.row}) has one parent`).toHaveLength(1);
		}
	});

	it('is deterministic: two invocations are deeply equal, and the seed is ignored', () => {
		const a = routeSteiner(blockedInput(7));
		const b = routeSteiner(blockedInput(7));
		expect(a).not.toBeNull();
		expect(b).toEqual(a);
		// No rng anywhere, so a different seed is the same network.
		expect(routeSteiner(blockedInput(8))).toEqual(a);
	});

	it('gathers parallel runs onto a trunk instead of fanning out', () => {
		// Three emitters down one far column: the greedy router must reuse the
		// run it already laid rather than opening three routes from the source.
		const input = openInput(12, 5, {
			maxBands: 40,
			emitters: [
				{ col: 11, row: 1 },
				{ col: 11, row: 2 },
				{ col: 11, row: 3 }
			]
		});
		const net = routeSteiner(input)!;
		expect(validateNetwork(net, input)).toEqual([]);
		// One trunk out plus the two extra cells down the column: 14 edges, not
		// three separate ~12-cell runs.
		expect(net.tubingM).toBeCloseTo(14 * 0.5, 9);
		expect(ADJACENT_COST).toBeLessThan(OPEN_COST);
	});
});

// ---------------------------------------------------------------------------
// improveSteiner
// ---------------------------------------------------------------------------

/**
 * `n` terminals across `nx` by `ny` lattice points, `step` cells apart, source
 * on the corner lattice point. Obstacle-free, so the only thing under test is
 * how much tubing the router spends.
 */
function latticeInput(nx: number, ny: number, step: number): DripInput {
	const emitters: { col: number; row: number }[] = [];
	for (let r = 0; r < ny; r++)
		for (let c = 0; c < nx; c++) emitters.push({ col: c * step, row: r * step });
	return openInput((nx - 1) * step + 1, (ny - 1) * step + 1, { emitters, maxBands: 500 });
}

/**
 * Source in the middle of an open square, a terminal in each corner — the
 * arrangement greedy insertion order handles worst. Whichever corner is joined
 * first gets its own L out of the middle, and the three after it pay for that
 * choice.
 */
function crossInput(over: Partial<DripInput> = {}): DripInput {
	return openInput(9, 9, {
		source: { col: 4, row: 4 },
		maxBands: 60,
		emitters: [
			{ col: 0, row: 0 },
			{ col: 8, row: 0 },
			{ col: 0, row: 8 },
			{ col: 8, row: 8 }
		],
		...over
	});
}

/**
 * Two terminals sitting one row either side of the source's row, off to the
 * east. Greedy runs one line out and tees the second off it; two straight runs
 * off the source cost half a meter more tape and no cut at all, so this is the
 * fixture where the refinement pass still has something to buy — and the
 * second straight run hangs two bands deeper, which is what `maxBands` gets to
 * refuse.
 */
function elbowInput(maxBands: number): DripInput {
	return openInput(8, 5, {
		source: { col: 4, row: 1 },
		maxBands,
		emitters: [
			{ col: 6, row: 0 },
			{ col: 6, row: 2 }
		]
	});
}

/** Every fixture in this file that routes at all, for the invariant sweeps. */
function refinableInputs(): { label: string; input: DripInput }[] {
	return [
		{ label: 'blocked', input: blockedInput(1) },
		{ label: 'cross', input: crossInput() },
		{ label: 'lattice 3x3', input: latticeInput(3, 3, 2) },
		{ label: 'lattice 5x2', input: latticeInput(5, 2, 2) },
		{ label: 'lattice 4x4', input: latticeInput(4, 4, 3) },
		{
			label: 'corridor',
			input: openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 })
		},
		{
			label: 'trunk',
			input: openInput(12, 5, {
				maxBands: 40,
				emitters: [
					{ col: 11, row: 1 },
					{ col: 11, row: 2 },
					{ col: 11, row: 3 }
				]
			})
		}
	];
}

describe('improveSteiner', () => {
	it('spends exactly (N-1)*s on a 3x3 lattice, which is all any tree can do', () => {
		// Nine lattice points 1.00 m apart: no two terminals are closer than the
		// spacing, so no tree connects them for less than eight spacings, and the
		// comb spends exactly that. Anything above 8.00 m is slack.
		const input = latticeInput(3, 3, 2);
		const refined = improveSteiner(routeSteiner(input)!, input);
		expect(validateNetwork(refined, input)).toEqual([]);
		expect(refined.tubingM).toBeCloseTo((9 - 1) * 1.0, 9);
	});

	it('spends exactly (N-1)*s on a 5x2 lattice too', () => {
		const input = latticeInput(5, 2, 2);
		const refined = improveSteiner(routeSteiner(input)!, input);
		expect(validateNetwork(refined, input)).toEqual([]);
		expect(refined.tubingM).toBeCloseTo((10 - 1) * 1.0, 9);
	});

	it('lays the cross as a spine and two rails in one pass, with nothing left to buy', () => {
		// Before T-014-02 the turn-blind search spent 14.00 m here — four L's out
		// of the middle, whichever corner was joined first getting the grid to
		// itself — and the refinement pass bought that back down to 12.00 m. The
		// direction-aware search lays the 12.00 m tree itself: one spine across
		// the yard and a rail up each end, no bend anywhere on it. So there is
		// nothing left for the refinement to find, and it hands the tree back.
		const input = crossInput();
		const greedy = routeSteiner(input)!;
		const refined = improveSteiner(greedy, input);
		expect(greedy.tubingM).toBeCloseTo(12, 9);
		expect(greedy.fittings).toEqual({ elbows: 0, tees: 2, crosses: 0 });
		expect(refined).toEqual(greedy);
		expect(validateNetwork(refined, input)).toEqual([]);
	});

	it('says what it bought, and in which insertion order, when it does buy something', () => {
		// The elbow fixture below: greedy tees a branch off a straight run where
		// two straight runs off the source cost the installer less.
		const input = elbowInput(6);
		const greedy = routeSteiner(input)!;
		const refined = improveSteiner(greedy, input);
		expect(refined).not.toEqual(greedy);
		expect(refined.notes.some((n) => n.startsWith('refined: '))).toBe(true);
		expect(refined.notes.some((n) => n.startsWith('installer cost: '))).toBe(true);
		expect(refined.notes.some((n) => n.startsWith('insertion-order duel:'))).toBe(true);
		expect(validateNetwork(refined, input)).toEqual([]);
	});

	it('never lays more pipe than it was handed, and every tree it hands back validates', () => {
		for (const { label, input } of refinableInputs()) {
			const greedy = routeSteiner(input);
			expect(greedy, `${label} routed`).not.toBeNull();
			const refined = improveSteiner(greedy!, input);
			expect(validateNetwork(refined, input), label).toEqual([]);
			expect(refined.tubingM, `${label}: no worse than greedy`).toBeLessThanOrEqual(
				greedy!.tubingM + 1e-9
			);
			for (const c of refined.cells)
				expect(c.band, `${label}: cell (${c.col},${c.row}) band`).toBeLessThanOrEqual(
					input.maxBands
				);
			// Every terminal still reached, and only diggable ground used.
			const byIdx = new Set(refined.cells.map((c) => c.row * input.grid.cols + c.col));
			for (const e of input.emitters)
				expect(byIdx.has(e.row * input.grid.cols + e.col), `${label}: (${e.col},${e.row})`).toBe(
					true
				);
			for (const c of refined.cells)
				expect(input.passable[c.row * input.grid.cols + c.col], label).toBe(1);
		}
	});

	it('bands stay tree depth after a reroute', () => {
		const input = crossInput();
		const refined = improveSteiner(routeSteiner(input)!, input);
		const byIdx = new Map(refined.cells.map((c) => [c.row * 9 + c.col, c]));
		for (const c of refined.cells) {
			if (c.col === refined.source.col && c.row === refined.source.row) {
				expect(c.band).toBe(0);
				continue;
			}
			const parents = (
				[
					[0, -1, 1],
					[1, 0, 2],
					[0, 1, 4],
					[-1, 0, 8]
				] as const
			).filter(([dc, dr, bit]) => {
				if (!(c.connections & bit)) return false;
				const nb = byIdx.get((c.row + dr) * 9 + (c.col + dc));
				return nb !== undefined && nb.band === c.band - 1;
			});
			expect(parents, `cell (${c.col},${c.row}) has one parent`).toHaveLength(1);
		}
	});

	it('is deterministic and idempotent: the second pass is byte-for-byte the first', () => {
		for (const { label, input } of refinableInputs()) {
			const once = improveSteiner(routeSteiner(input)!, input);
			const again = improveSteiner(routeSteiner(input)!, input);
			expect(again, `${label}: same input, same output`).toEqual(once);
			const twice = improveSteiner(once, input);
			expect(JSON.stringify(twice), `${label}: idempotent`).toBe(JSON.stringify(once));
			// The seed is still ignored: there is no rng in either pass.
			const seeded = { ...input, seed: input.seed! + 41 };
			expect(improveSteiner(routeSteiner(seeded)!, seeded), `${label}: seed ignored`).toEqual(once);
		}
	});

	it('rejects a refinement that would outrun the band budget', () => {
		// Two terminals a row either side of the source's own row. Greedy runs
		// one line out and tees the second off it: 2.00 m, one tee, and its
		// deepest cell at band 3. The installer would rather have two straight
		// runs off the source — half a meter more tape, two swept bends and no
		// cut at all, 7.75 against 10.15 — but the second of them hangs at band
		// 5. Give the zone a budget of 4 and the saving is simply not available:
		// the pass hands back the tree it was given, exactly as it does when
		// there is nothing to save at all.
		const tight = elbowInput(4);
		const greedyTight = routeSteiner(tight)!;
		const refinedTight = improveSteiner(greedyTight, tight);
		expect(refinedTight, 'maxBands 4').toEqual(greedyTight);
		expect(Math.max(...greedyTight.cells.map((c) => c.band))).toBe(3);
		expect(validateNetwork(refinedTight, tight)).toEqual([]);

		const roomy = elbowInput(5);
		const greedy = routeSteiner(roomy)!;
		const refined = improveSteiner(greedy, roomy);
		expect(greedy.tubingM).toBeCloseTo(2, 9);
		expect(refined.tubingM).toBeCloseTo(2.5, 9);
		expect(refined.fittings).toEqual({ elbows: 2, tees: 0, crosses: 0 });
		expect(installerScore(refined)).toBeLessThan(installerScore(greedy) - 1e-9);
		expect(Math.max(...refined.cells.map((c) => c.band))).toBe(5);
		expect(validateNetwork(refined, roomy)).toEqual([]);
	});

	it('leaves a tree it cannot improve exactly as it found it', () => {
		// One straight corridor is already the only tree there is.
		const input = openInput(10, 1, { emitters: [{ col: 9, row: 0 }], maxBands: 12 });
		const greedy = routeSteiner(input)!;
		expect(improveSteiner(greedy, input)).toBe(greedy);
	});
});

// ---------------------------------------------------------------------------
// The sample yard, both routers, side by side.
// ---------------------------------------------------------------------------

const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });
const stations = buildStations(plan.sprinklers, plan.dripNets, sampleYard.supplyLpm);
const sprinklerStations = lateralStations(stations, plan.sprinklers);

/** Every routable network in the sample yard: the drip zones and every sprinkler station. */
function sampleInputs(): { label: string; input: DripInput }[] {
	const out: { label: string; input: DripInput }[] = [];
	for (const zone of sampleZones) {
		if (zone.method !== 'drip') continue;
		out.push({ label: `drip ${zone.id}`, input: buildDripInput(zone, sampleYard, { seed: 7 }) });
	}
	for (const station of sprinklerStations) {
		out.push({
			label: `station ${station.id}`,
			input: buildLateralInput(station, sampleYard, { seed: 7, manifold: plan.manifold })
		});
	}
	return out;
}

describe('compareRouters on the sample yard', () => {
	it(
		'logs the ratio table and holds the greedy tree as the tubing bound',
		{ timeout: 300_000 },
		() => {
			const rows: string[] = [];
			const results: {
				label: string;
				steiner: DripNetwork;
				wfc: DripNetwork;
				ratio: number;
			}[] = [];

			for (const { label, input } of sampleInputs()) {
				const { steiner, wfc, ratio } = compareRouters(input);
				expect(steiner, `${label}: greedy router found a tree`).not.toBeNull();
				expect(wfc, `${label}: WFC found a tree`).not.toBeNull();
				expect(ratio, `${label}: ratio`).not.toBeNull();
				expect(validateNetwork(steiner!, input, sampleYard)).toEqual([]);
				results.push({ label, steiner: steiner!, wfc: wfc!, ratio: ratio! });
				// Both figures, because since T-015-03 they are different questions.
				// `tubingM` is what the grid stepped out; the taut column is what is
				// actually laid, and the taut ratio is the one TUBING_BOUND holds.
				const tautRatio = laidM(steiner!) > 0 ? laidM(wfc!) / laidM(steiner!) : NaN;
				rows.push(
					`${label.padEnd(20)} steiner ${steiner!.tubingM.toFixed(2).padStart(8)} m  ` +
						`wfc ${wfc!.tubingM.toFixed(2).padStart(8)} m  ratio ${ratio!.toFixed(3)}  ` +
						`taut ${laidM(steiner!).toFixed(2).padStart(8)} / ${laidM(wfc!)
							.toFixed(2)
							.padStart(8)} m  ratio ${tautRatio.toFixed(3)}`
				);
			}

			const table = [
				'',
				'tubing, WFC vs the greedy Steiner bound (rectilinear, then as laid taut)',
				...rows,
				''
			].join('\n');
			// Print it for real AND assert it went out: the numbers are the point of
			// this ticket, so a silent run is a failed run.
			const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
				process.stdout.write(args.join(' ') + '\n');
			});
			console.log(table);
			expect(spy).toHaveBeenCalledWith(table);
			spy.mockRestore();

			expect(results.length).toBe(2 + sprinklerStations.length);
			for (const r of results) {
				// The greedy tree optimizes tubing and nothing else, so it is the bound.
				expect(r.steiner.tubingM, `${r.label}: steiner <= wfc tubing`).toBeLessThanOrEqual(
					r.wfc.tubingM + 1e-9
				);
				expect(r.ratio).toBeGreaterThanOrEqual(1 - 1e-9);
			}
		}
	);

	it('reaches every terminal and stays off ground no line may cross', { timeout: 300_000 }, () => {
		for (const { label, input } of sampleInputs()) {
			const net = routeSteiner(input);
			expect(net, `${label} routed`).not.toBeNull();
			const { cols, cellM, origin } = input.grid;
			const byIdx = new Set(net!.cells.map((c) => c.row * cols + c.col));
			for (const e of input.emitters)
				expect(byIdx.has(e.row * cols + e.col), `${label}: emitter (${e.col},${e.row})`).toBe(true);
			for (const c of net!.cells) {
				const p: Vec2 = [origin[0] + (c.col + 0.5) * cellM, origin[1] + (c.row + 0.5) * cellM];
				// Drip went LOW-PRESSURE end to end this session: a drip run may
				// cross unflagged hard standing on grade, so the oracle it answers
				// to is `isLayable` with its own `surfaceCross` in hand. A lateral
				// carries `surfaceCross` false and is still asked `isDiggable`
				// exactly as before (keep-out.ts).
				expect(
					isLayable(p, sampleYard, input.surfaceCross === true),
					`${label}: cell (${c.col},${c.row}) layable`
				).toBe(true);
			}
		}
	});
});

describe('the refined tree on the sample yard', () => {
	it(
		'never costs the installer more than the greedy tree, and notes what it saved',
		{ timeout: 300_000 },
		() => {
			for (const { label, input } of sampleInputs()) {
				const greedy = routeSteiner(input);
				expect(greedy, `${label}: greedy tree`).not.toBeNull();
				const refined = improveSteiner(greedy!, input);
				expect(validateNetwork(refined, input, sampleYard), label).toEqual([]);
				// Since T-014-01 the pass optimizes the installer's bill, not
				// meters: it will spend a little tape to save a junction, so the
				// number that may never go up is the cost, not the tubing.
				const was = installerScore(greedy!, PARALLEL_RUN_PENALTY, input.openGround);
				const now = installerScore(refined, PARALLEL_RUN_PENALTY, input.openGround);
				expect(now, `${label}: refined <= greedy`).toBeLessThanOrEqual(was + 1e-9);
				const note = refined.notes.find((n) => n.startsWith('installer cost: '));
				if (now < was - 1e-9) {
					expect(note, `${label}: says what it saved`).toBe(
						`installer cost: ${was.toFixed(2)} → ${now.toFixed(2)} — ${INSTALLER_SCORE_TERMS}`
					);
				} else {
					expect(refined, `${label}: nothing saved, nothing changed`).toBe(greedy);
					expect(note, `${label}: nothing saved, nothing claimed`).toBeUndefined();
				}
			}
		}
	);

	it('is the baseline compareRouters reports', { timeout: 300_000 }, () => {
		for (const { label, input } of sampleInputs()) {
			const { steiner } = compareRouters(input);
			const refined = improveSteiner(routeSteiner(input)!, input);
			expect(steiner, label).toEqual(refined);
		}
	});
});
