import { describe, expect, it, vi } from 'vitest';
import type { DripNetwork, GridSpec } from './types';
import { buildDripInput, validateNetwork } from './wfc';
import type { DripInput } from './wfc';
import { ADJACENT_COST, OPEN_COST, compareRouters, routeSteiner } from './steiner';
import { buildLateralInput, lateralStations } from './laterals';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { isDiggable } from './keep-out';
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
				rows.push(
					`${label.padEnd(20)} steiner ${steiner!.tubingM.toFixed(2).padStart(8)} m  ` +
						`wfc ${wfc!.tubingM.toFixed(2).padStart(8)} m  ratio ${ratio!.toFixed(3)}`
				);
			}

			const table = ['', 'tubing, WFC vs the greedy Steiner bound', ...rows, ''].join('\n');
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

	it(
		'reaches every terminal and stays off ground that may not be dug',
		{ timeout: 300_000 },
		() => {
			for (const { label, input } of sampleInputs()) {
				const net = routeSteiner(input);
				expect(net, `${label} routed`).not.toBeNull();
				const { cols, cellM, origin } = input.grid;
				const byIdx = new Set(net!.cells.map((c) => c.row * cols + c.col));
				for (const e of input.emitters)
					expect(byIdx.has(e.row * cols + e.col), `${label}: emitter (${e.col},${e.row})`).toBe(
						true
					);
				for (const c of net!.cells) {
					const p: Vec2 = [origin[0] + (c.col + 0.5) * cellM, origin[1] + (c.row + 0.5) * cellM];
					expect(isDiggable(p, sampleYard), `${label}: cell (${c.col},${c.row}) diggable`).toBe(
						true
					);
				}
			}
		}
	);
});
