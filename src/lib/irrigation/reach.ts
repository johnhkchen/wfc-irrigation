/**
 * Can a pipe get there at all?
 *
 * `keep-out.ts` answers "may we dig HERE". That is a local question, and a
 * plan can pass it everywhere and still be impossible: mark the strip between
 * the house and the fence and the bed behind it is an island — every cell of
 * it diggable, and no way to walk a trench to any of them from the tap.
 *
 * So this module asks the connected question. Flood the yard from the tap
 * through diggable ground, and a plot is routable when the flood arrives
 * somewhere inside it. Nothing here decides where a pipe actually goes — that
 * is the solver's job — it only decides whether asking is worth it, so the
 * plan can say "the fence bed can't be reached" in words instead of quietly
 * laying no pipe.
 *
 * Pure, framework-free TS. Meters, y down (see types.ts).
 */
import { bbox, pointInRing, ringCentroid } from './geometry';
import { diggableMask } from './keep-out';
import type { GridSpec, Plot, Vec2, Yard } from './types';

/**
 * How finely the flood samples the ground, meters. Half a meter is finer than
 * any trench is wide and coarse enough that a 30 x 20 m lot is 2400 cells —
 * this runs on every edit, so it stays cheap.
 */
export const REACH_CELL_M = 0.5;

/** The sampling grid over a yard's whole bounds. */
export function reachGrid(yard: Yard, cellM: number = REACH_CELL_M): GridSpec {
	return {
		origin: [0, 0],
		cellM,
		cols: Math.max(1, Math.ceil(yard.size[0] / cellM)),
		rows: Math.max(1, Math.ceil(yard.size[1] / cellM))
	};
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), hi);

/**
 * Ground a trench could actually get to, from the tap, 1 = reachable.
 *
 * Four-connected on purpose: a trench does not cross a keep-out corner
 * diagonally any more than it crosses the middle of one.
 *
 * The tap's own cell is always the start whether or not it is diggable — a
 * spigot on the house wall is the normal case, and the pipe leaves the ground
 * there rather than being buried under it.
 */
export function reachableMask(
	yard: Yard,
	grid: GridSpec = reachGrid(yard),
	diggable: Uint8Array = diggableMask(grid, yard)
): Uint8Array {
	const { cols, rows, cellM, origin } = grid;
	const seen = new Uint8Array(cols * rows);
	const c0 = clamp(Math.floor((yard.poc[0] - origin[0]) / cellM), 0, cols - 1);
	const r0 = clamp(Math.floor((yard.poc[1] - origin[1]) / cellM), 0, rows - 1);

	const queue: number[] = [r0 * cols + c0];
	seen[queue[0]] = 1;
	for (let head = 0; head < queue.length; head++) {
		const i = queue[head];
		const c = i % cols;
		const r = (i - c) / cols;
		if (c > 0) visit(i - 1);
		if (c < cols - 1) visit(i + 1);
		if (r > 0) visit(i - cols);
		if (r < rows - 1) visit(i + cols);
	}
	return seen;

	function visit(j: number): void {
		if (seen[j] || !diggable[j]) return;
		seen[j] = 1;
		queue.push(j);
	}
}

/** One flood over one yard: the grid it was sampled on, and both masks. */
export interface ReachField {
	grid: GridSpec;
	/** Where a pipe may be buried at all — `diggableMask`. */
	diggable: Uint8Array;
	/** Which of those cells a trench from the tap can actually get to. */
	reached: Uint8Array;
}

/** Flood a yard once; ask it about as many plots as you like. */
export function reachField(yard: Yard, cellM: number = REACH_CELL_M): ReachField {
	const grid = reachGrid(yard, cellM);
	const diggable = diggableMask(grid, yard);
	return { grid, diggable, reached: reachableMask(yard, grid, diggable) };
}

/**
 * What a plot's ground amounts to, for pipe:
 * - `ok` — some of it may be dug and a trench can get there from the tap.
 * - `no-ground` — none of it may be dug at all; it is keep-out itself.
 * - `blocked` — diggable, but walled off; no path from the tap reaches it.
 */
export type PlotReach = 'ok' | 'no-ground' | 'blocked';

/**
 * Which of the three a plot is. Sampled on the same grid the flood used; a
 * plot too small to hold a cell center falls back to its own centroid, so a
 * tree well never disappears between the samples.
 */
export function plotReach(plot: Plot, field: ReachField): PlotReach {
	const { grid, diggable, reached } = field;
	const { origin, cellM, cols, rows } = grid;
	const box = bbox(plot.ring);
	const c0 = clamp(Math.floor((box.min[0] - origin[0]) / cellM), 0, cols - 1);
	const c1 = clamp(Math.floor((box.max[0] - origin[0]) / cellM), 0, cols - 1);
	const r0 = clamp(Math.floor((box.min[1] - origin[1]) / cellM), 0, rows - 1);
	const r1 = clamp(Math.floor((box.max[1] - origin[1]) / cellM), 0, rows - 1);

	let sampled = 0;
	let diggableCells = 0;
	for (let r = r0; r <= r1; r++) {
		for (let c = c0; c <= c1; c++) {
			const p: Vec2 = [origin[0] + (c + 0.5) * cellM, origin[1] + (r + 0.5) * cellM];
			if (!pointInRing(p, plot.ring)) continue;
			sampled++;
			const i = r * cols + c;
			if (!diggable[i]) continue;
			diggableCells++;
			if (reached[i]) return 'ok';
		}
	}
	if (sampled > 0) return diggableCells > 0 ? 'blocked' : 'no-ground';

	// Too small to catch a cell center: ask the one point every ring has.
	const at = ringCentroid(plot.ring);
	const c = clamp(Math.floor((at[0] - origin[0]) / cellM), 0, cols - 1);
	const r = clamp(Math.floor((at[1] - origin[1]) / cellM), 0, rows - 1);
	const i = r * cols + c;
	if (!diggable[i]) return 'no-ground';
	return reached[i] ? 'ok' : 'blocked';
}

/** A plot no pipe can be run into, and which of the two ways it is stuck. */
export interface UnroutablePlot {
	plot: Plot;
	why: Exclude<PlotReach, 'ok'>;
}

/**
 * Every plot of the given list that no trench can serve, in the order given.
 * The flood runs once for the whole list — callers pass the plots their zones
 * actually water.
 */
export function unroutablePlots(yard: Yard, plots: readonly Plot[]): UnroutablePlot[] {
	const field = reachField(yard);
	const stuck: UnroutablePlot[] = [];
	for (const plot of plots) {
		const reach = plotReach(plot, field);
		if (reach !== 'ok') stuck.push({ plot, why: reach });
	}
	return stuck;
}
