/**
 * Terrain: the ground under the plan.
 *
 * A yard is a heightmap plus two samplers. The raster reuses `GridSpec` (the
 * same raster shape the drip solver and the water analysis already use), with
 * ONE elevation sample per cell, taken at the cell CENTER, row-major
 * (`r * cols + c`), in meters above an arbitrary local datum.
 *
 * Elevation is a z value. It is independent of the plan axes — x still grows
 * right and y still grows DOWN (see types.ts) — so "uphill" says nothing about
 * north or south on its own.
 *
 * Between cell centers the surface is bilinear. Outside the outermost centers
 * (the half-cell skirt around the raster, and anything past it) the sampler
 * CLAMPS to the nearest border sample rather than extrapolating: a point off
 * the edge of the map reads as the edge of the map, never NaN.
 */
import type { GridSpec, Vec2 } from './types';
import { angleOfDeg } from './geometry';

/** A heightmap over a yard: one elevation sample per cell center, meters. */
export interface Terrain {
	grid: GridSpec;
	/** Elevation at each cell center, meters, row-major (`r * cols + c`). */
	elevationM: Float32Array;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Plan-local position of the center of cell (col, row), meters. */
export function cellCenter(grid: GridSpec, col: number, row: number): Vec2 {
	return [grid.origin[0] + (col + 0.5) * grid.cellM, grid.origin[1] + (row + 0.5) * grid.cellM];
}

/**
 * Build a terrain by evaluating an elevation function at every cell center.
 * The only sanctioned way to make one — it keeps the "sample at the center"
 * rule in one place instead of in every fixture.
 */
export function makeTerrain(grid: GridSpec, elevationOf: (p: Vec2) => number): Terrain {
	const elevationM = new Float32Array(grid.cols * grid.rows);
	for (let r = 0; r < grid.rows; r++) {
		for (let c = 0; c < grid.cols; c++) {
			elevationM[r * grid.cols + c] = elevationOf(cellCenter(grid, c, r));
		}
	}
	return { grid, elevationM };
}

/**
 * Elevation at an arbitrary plan point, meters.
 *
 * Bilinear between the four surrounding cell centers; exact at a cell center;
 * clamped to the border sample outside the outermost centers.
 */
export function elevationAt(t: Terrain, p: Vec2): number {
	const { origin, cellM, cols, rows } = t.grid;
	// Continuous index in "cell center" space: center of cell 0 sits at 0.
	const fx = clamp((p[0] - origin[0]) / cellM - 0.5, 0, cols - 1);
	const fy = clamp((p[1] - origin[1]) / cellM - 0.5, 0, rows - 1);
	const c0 = Math.min(Math.floor(fx), cols - 1);
	const r0 = Math.min(Math.floor(fy), rows - 1);
	const c1 = Math.min(c0 + 1, cols - 1);
	const r1 = Math.min(r0 + 1, rows - 1);
	const tx = fx - c0;
	const ty = fy - r0;
	const e = t.elevationM;
	const z00 = e[r0 * cols + c0];
	const z10 = e[r0 * cols + c1];
	const z01 = e[r1 * cols + c0];
	const z11 = e[r1 * cols + c1];
	const top = z00 + (z10 - z00) * tx;
	const bottom = z01 + (z11 - z01) * tx;
	return top + (bottom - top) * ty;
}

/**
 * Steepness and downhill bearing at a plan point.
 *
 * `deg` is atan of the gradient magnitude of the bilinear surface, in degrees
 * (0 = dead flat). `downhillDeg` is the direction of steepest DESCENT in the
 * standard convention (degrees clockwise-on-screen from +x, y DOWN); it is 0
 * on ground flat enough to have no downhill.
 *
 * The gradient comes from CENTRAL DIFFERENCES with a step of `cellM / 2` —
 * half a cell either side, so the pair of samples straddles at most one cell
 * boundary and the estimate stays local to the facet you are standing on.
 * Near the raster edge the clamped sampler flattens the difference, which is
 * the honest answer there: past the border there is no measured ground.
 */
export function slopeAt(t: Terrain, p: Vec2): { deg: number; downhillDeg: number } {
	const h = t.grid.cellM / 2;
	const gx = (elevationAt(t, [p[0] + h, p[1]]) - elevationAt(t, [p[0] - h, p[1]])) / (2 * h);
	const gy = (elevationAt(t, [p[0], p[1] + h]) - elevationAt(t, [p[0], p[1] - h])) / (2 * h);
	const mag = Math.hypot(gx, gy);
	if (mag < 1e-9) return { deg: 0, downhillDeg: 0 };
	return { deg: (Math.atan(mag) * 180) / Math.PI, downhillDeg: angleOfDeg([-gx, -gy]) };
}
