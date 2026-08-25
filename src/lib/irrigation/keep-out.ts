/**
 * Where a pipe may be buried, and where it may not.
 *
 * There are two different questions about a piece of ground and they used to
 * be answered by the same guess. "What is this?" is `PlotKind` — a lawn, a
 * bed, the house, the front walk. "May we dig it?" is this module. A patio
 * slab can be lifted and sleeved one summer; a deck never can; a stretch of
 * open lawn can be off limits because a pool is going in next year. None of
 * that follows from the kind, so it is said out loud: `Plot.keepOut` on a
 * plot, `Yard.keepOuts` on ground that belongs to no plot.
 *
 * `isDiggable` is the ONLY place that decides. Every passability mask in the
 * planner is built from it, and `validateNetwork` re-asks it of every pipe
 * cell rather than trusting the mask it was handed — so a mask built wrong
 * and a network laid on it fail in the same breath.
 *
 * Kind still carries the default: a `structure` or `paving` plot with no flag
 * stays un-diggable exactly as it always was. The flag only ever adds.
 *
 * Pure, framework-free TS. Meters, y down (see types.ts).
 */
import { pointInRing } from './geometry';
import type { GridSpec, Plot, PlotKind, Vec2, Yard } from './types';

/** Kinds nothing is trenched through even when no one said so. */
const SOLID_KINDS: ReadonlySet<PlotKind> = new Set<PlotKind>(['structure', 'paving']);

/**
 * Is this plot off limits to digging — either because it is hard standing by
 * kind, or because someone flagged it?
 */
export function plotIsKeepOut(plot: Plot): boolean {
	return plot.keepOut === true || SOLID_KINDS.has(plot.kind);
}

/**
 * May a pipe be buried at this point?
 *
 * False inside a `structure` plot, inside a `paving` plot, inside a plot of
 * ANY kind carrying `keepOut`, and inside a standalone `Yard.keepOuts` ring.
 * True everywhere else, including outside the yard's own bounds — nothing
 * here knows about the property line.
 */
export function isDiggable(p: Vec2, yard: Yard): boolean {
	for (const plot of yard.plots) {
		if (plotIsKeepOut(plot) && pointInRing(p, plot.ring)) return false;
	}
	for (const ring of yard.keepOuts ?? []) {
		if (pointInRing(p, ring)) return false;
	}
	return true;
}

/**
 * `isDiggable` sampled at every cell CENTER of a grid, row-major
 * (`r * cols + c`): 1 = a pipe may occupy the cell, 0 = it may not. This is
 * the passability mask every solver input carries.
 */
export function diggableMask(grid: GridSpec, yard: Yard): Uint8Array {
	const { origin, cellM, cols, rows } = grid;
	const mask = new Uint8Array(cols * rows);
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const p: Vec2 = [origin[0] + (c + 0.5) * cellM, origin[1] + (r + 0.5) * cellM];
			mask[r * cols + c] = isDiggable(p, yard) ? 1 : 0;
		}
	}
	return mask;
}
