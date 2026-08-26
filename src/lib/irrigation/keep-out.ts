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
import { distToRing, pointInRing } from './geometry';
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
 * How far into hard standing a surface line may reach from its edge, meters:
 * **2** — so a CROSSING is at most about four meters of slab, which is a
 * garden walk or the waist of a patio, pinned at both edges.
 *
 * The cap is what keeps "drip crosses a walk" from becoming "drip treks the
 * driveway": a line lies across paving it can be pinned at the edges of and
 * stepped over knowingly, and the middle of a broad slab is neither. It also
 * keeps the tee-in economics honest (T-022-02) — a remote patch is still
 * reached by a mainline spur and a box, not by an overland line the length of
 * the yard.
 */
export const SURFACE_CROSS_REACH_M = 2;

/**
 * May LOW-PRESSURE line lie at this point, on the surface if it cannot be
 * buried?
 *
 * Drip tube is not a trench's prisoner: 13 mm poly or tape crosses a walk ON
 * grade, pinned at the edges, because nothing has to be dug for it — so a
 * `paving` plot that is hard standing ONLY by kind does not stop it, out to
 * {@link SURFACE_CROSS_REACH_M} from its own edge. What still does: a
 * `structure` (nothing lies through a wall), any plot flagged `keepOut`
 * (somebody said keep out, and they did not mean "unless it's drip"), every
 * standalone keep-out ring, and the deep interior of a slab too broad to be a
 * crossing at all. `isDiggable` remains the only oracle for what a trench may
 * open; this is the oracle for what a surface line may cross.
 */
export function isLayable(p: Vec2, yard: Yard, surfaceCross: boolean): boolean {
	if (!surfaceCross) return isDiggable(p, yard);
	for (const plot of yard.plots) {
		if (!pointInRing(p, plot.ring)) continue;
		if (plot.keepOut === true || plot.kind === 'structure') return false;
		if (SOLID_KINDS.has(plot.kind) && distToRing(p, plot.ring) > SURFACE_CROSS_REACH_M)
			return false;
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

/**
 * {@link isLayable} sampled the same way — the passability mask a LOW-PRESSURE
 * network's input carries when its line is allowed to cross hard standing on
 * grade (`DripInput.surfaceCross`).
 */
export function layableMask(grid: GridSpec, yard: Yard): Uint8Array {
	const { origin, cellM, cols, rows } = grid;
	const mask = new Uint8Array(cols * rows);
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const p: Vec2 = [origin[0] + (c + 0.5) * cellM, origin[1] + (r + 0.5) * cellM];
			mask[r * cols + c] = isLayable(p, yard, true) ? 1 : 0;
		}
	}
	return mask;
}
