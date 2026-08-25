import { describe, expect, it } from 'vitest';
import { SWEEP_RADIUS_M, dripDrawing } from './drip-path';
import { buildDripInput, solveDrip } from './wfc';
import { materialize } from './materialize';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { DripCell, DripNetwork } from './types';
import { E, N, S, W } from './types';

/** The grid every hand-built fixture here is laid on. */
const CELL_M = 0.4;

/**
 * A network from a list of `[col, row, connections]` cells. Bands are counted
 * out from the first cell, which is the source — the same tree shape the
 * solver guarantees, small enough to reason about.
 */
function net(cells: Array<[number, number, number]>): DripNetwork {
	const bits = [N, E, S, W];
	const dc = [0, 1, 0, -1];
	const dr = [-1, 0, 1, 0];
	const list: DripCell[] = cells.map(([col, row, connections]) => ({
		col,
		row,
		connections,
		band: -1,
		emitter: false
	}));
	const at = new Map(list.map((c) => [`${c.col},${c.row}`, c]));

	list[0].band = 0;
	for (let frontier = [list[0]]; frontier.length > 0;) {
		const next: DripCell[] = [];
		for (const cell of frontier)
			for (let d = 0; d < 4; d++) {
				if (!(cell.connections & bits[d])) continue;
				const n = at.get(`${cell.col + dc[d]},${cell.row + dr[d]}`);
				if (n && n.band < 0) {
					n.band = cell.band + 1;
					next.push(n);
				}
			}
		frontier = next;
	}

	return {
		zoneId: 'z-draw',
		grid: { origin: [0, 0], cellM: CELL_M, cols: 12, rows: 12 },
		source: { col: list[0].col, row: list[0].row },
		cells: list,
		emitterLph: 4,
		tubingM: list.length * CELL_M,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** Count how many quadratic sweeps a path carries. */
const sweeps = (d: string): number => (d.match(/Q/g) ?? []).length;

describe('dripDrawing', () => {
	it('draws a straight run as one path with no sweeps', () => {
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, E | W],
				[2, 0, W]
			])
		);

		expect(drawing.runs).toHaveLength(1);
		expect(sweeps(drawing.runs[0].d)).toBe(0);
		expect(drawing.fittings).toEqual([]);
		expect(drawing.runs[0].points).toHaveLength(3);
	});

	it('runs source-end first, so the path follows the tree', () => {
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, E | W],
				[2, 0, W]
			])
		);

		expect(drawing.runs[0].points[0]).toEqual([0.2, 0.2]);
		expect(drawing.runs[0].d.startsWith('M 0.2 0.2')).toBe(true);
	});

	it('sweeps an isolated turn and buys nothing for it', () => {
		// East two cells, then south — one corner, nothing beside it.
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, E | W],
				[2, 0, S | W],
				[2, 1, N | S],
				[2, 2, N]
			])
		);

		expect(drawing.runs).toHaveLength(1);
		expect(sweeps(drawing.runs[0].d)).toBe(1);
		expect(drawing.fittings).toEqual([]);
	});

	it('draws a staircase as the diagonal it always was', () => {
		// Two turn cells back to back are not two corners the tubing has to
		// make — they are the grid's way of writing a diagonal. Since T-015-03
		// the run is pulled taut inside its own cells first, so the picture is
		// one straight leg with nothing to buy and nothing to round.
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, S | W],
				[1, 1, N | E],
				[2, 1, W]
			])
		);

		expect(sweeps(drawing.runs.map((r) => r.d).join(' '))).toBe(0);
		expect(drawing.fittings).toEqual([]);
		expect(drawing.runs).toHaveLength(1);
		expect(drawing.runs[0].points).toHaveLength(4); // still covers four cells
		expect(drawing.runs[0].taut).toHaveLength(2);
		expect(drawing.runs[0].taut[0]).toEqual([0.2, 0.2]);
		expect(drawing.runs[0].taut[1][0]).toBeCloseTo(1.0, 9);
		expect(drawing.runs[0].taut[1][1]).toBeCloseTo(0.6, 9);
	});

	it('never rounds a turn the source cell sits on — that is the kit', () => {
		const drawing = dripDrawing(
			net([
				[0, 0, E | S],
				[1, 0, W],
				[0, 1, N]
			])
		);

		expect(drawing.runs).toHaveLength(2);
		expect(sweeps(drawing.runs.map((r) => r.d).join(' '))).toBe(0);
		expect(drawing.fittings).toEqual([]);
	});

	it('splits at a tee: one run in, one per branch out', () => {
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, N | E | W],
				[1, -1, S],
				[2, 0, W]
			])
		);

		expect(drawing.runs).toHaveLength(3);
		// The tee is where runs meet, not a turn: no dot, no sweep.
		expect(drawing.fittings).toEqual([]);
		expect(sweeps(drawing.runs.map((r) => r.d).join(' '))).toBe(0);
	});

	it('keeps a sweep inside its own cell', () => {
		const drawing = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, E | W],
				[2, 0, S | W],
				[2, 1, N | S],
				[2, 2, N]
			])
		);

		const corner = [1, 0.2];
		for (const [x, y] of [...drawing.runs[0].d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [
			Number(m[1]),
			Number(m[2])
		])) {
			const off = Math.hypot(x - corner[0], y - corner[1]);
			expect(off === 0 || off <= SWEEP_RADIUS_M + 1e-9 || off >= CELL_M - 1e-9).toBe(true);
		}
		expect(SWEEP_RADIUS_M).toBeLessThan(CELL_M / 2);
	});

	it('clamps the sweep to half of the shorter leg', () => {
		const big = dripDrawing(
			net([
				[0, 0, E],
				[1, 0, S | W],
				[1, 1, N | S],
				[1, 2, N]
			]),
			10
		);

		// Both legs are one cell, so the curve starts at their midpoints.
		expect(big.runs[0].d).toContain('L 0.4 0.2 Q 0.6 0.2 0.6 0.4');
	});

	it('draws a dot for exactly the elbows the parts list buys', () => {
		const zone = { ...(sampleZones.find((z) => z.method === 'drip') ?? sampleZones[0]) };
		zone.method = 'drip';
		const solved = solveDrip(buildDripInput(zone, sampleYard, { seed: 7 }));
		expect(solved).not.toBeNull();

		const elbows = materialize(solved!, zone, sampleYard).fittings.filter(
			(f) => f.kind === 'elbow'
		);
		// Same yard on both sides: materialize samples keep-outs when it pulls a
		// run taut, and a drawing that skipped them would round corners the
		// parts list still buys.
		expect(dripDrawing(solved!, undefined, undefined, sampleYard).fittings).toHaveLength(
			elbows.length
		);
	});

	it('covers every laid cell exactly once across the runs', () => {
		const zone = sampleZones.find((z) => z.method === 'drip') ?? sampleZones[0];
		const solved = solveDrip(buildDripInput({ ...zone, method: 'drip' }, sampleYard, { seed: 7 }));
		expect(solved).not.toBeNull();
		const drawing = dripDrawing(solved!);

		const seen = new Map<string, number>();
		for (const run of drawing.runs)
			for (let i = 0; i < run.points.length; i++) {
				const k = `${run.points[i][0].toFixed(3)},${run.points[i][1].toFixed(3)}`;
				// Anchors are shared: a run's first point is another's last.
				seen.set(k, (seen.get(k) ?? 0) + (i === 0 ? 0 : 1));
			}
		expect(seen.size).toBe(solved!.cells.length);
		for (const [, times] of seen) expect(times).toBeLessThanOrEqual(1);
	});
});
