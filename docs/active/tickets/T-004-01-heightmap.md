---
id: T-004-01
story: S-004
title: heightmap
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

Every module so far assumes a flat yard. This ticket adds the terrain model the
rest of S-004 stands on: a heightmap raster, a bilinear elevation sampler, a
slope sampler, and a hilly fixture yard the audit (T-004-02) and slope-aware
solver (T-004-03) tests will both use. Read `src/lib/irrigation/types.ts` first
(units: meters, plan-local, y DOWN; angles in degrees clockwise-on-screen from
+x) and reuse `GridSpec` — do not invent a second raster shape. Elevation is a
z value in meters above an arbitrary local datum; it is independent of the
y-down plan axes. Pure framework-free TS, no `Math.random`.

## Acceptance Criteria

- New file `src/lib/irrigation/terrain.ts` exporting:
  - `Terrain`: `{ grid: GridSpec; elevationM: Float32Array }` — one sample per
    cell, at the cell CENTER, row-major `r * cols + c`, meters.
  - `elevationAt(t: Terrain, p: Vec2): number` — bilinear interpolation between
    the four surrounding cell centers; exact at cell centers; outside the
    outermost centers, clamp to the border sample (never NaN, never
    extrapolate).
  - `slopeAt(t: Terrain, p: Vec2): { deg: number; downhillDeg: number }` —
    `deg` = atan of the gradient magnitude of the bilinear surface, in degrees
    (0 = flat); `downhillDeg` = direction of steepest DESCENT in the standard
    angle convention (degrees clockwise-on-screen from +x). Document the finite
    -difference step used (e.g. `cellM / 2` central differences).
- `Yard` in `types.ts` gains `terrain?: Terrain` (optional). No other type
  changes; every existing test file stays green UNMODIFIED — flat behavior is
  the absence of `terrain`, not a zero-filled default object.
- New fixture `src/lib/irrigation/fixtures/hilly-yard.ts` exporting
  `hillyYard: Yard` and `hillyZones: Hydrozone[]`:
  - 20 × 14 m backyard; hose bib (`poc`) in the top (north, low-y) corner.
  - Terrain: elevation varies only with y (contours run east-west); two
    near-flat benches (slope ≤ 3°) at top and bottom of the lot separated by a
    mid-yard bank at ≈ 12° at least 2 m deep in y; total fall (max − min
    elevation) 3.2 m ± 0.2. The bib sits at the local high.
  - Plots: one lawn on the upper bench, two beds — one running down the west
    side from y ≈ 0.5 to y ≈ 13.5 so its footprint spans ≥ 3.0 m of elevation
    change (T-004-03's split-note test relies on this), one on the lower
    bench — and three shrubs as small `tree-well` plots on the bank. Names in
    plain English ("West bed", "Shrub (bank)", …).
  - Zones: one spray zone (lawn), one drip zone for the west bed ("the bank
    zone"), one drip zone for the lower bed + shrubs.
- `terrain.test.ts` (vitest server project), ≥ 10 assertions:
  - `elevationAt` returns the exact stored sample at ≥ 2 cell centers of a
    small hand-built terrain; the midpoint between two adjacent centers equals
    their average; the center of a 2×2 block equals the four-sample average.
  - Clamping: a point outside the grid returns the nearest border sample.
  - On a constructed ramp with elevation = 0.2 · x: `slopeAt(...).deg` within
    0.5° of atan(0.2) ≈ 11.31°, and `downhillDeg` within 2° of 180°.
  - Hilly fixture invariants: total fall in [3.0, 3.4] m; `elevationAt` at the
    poc within 0.05 m of the fixture maximum; some point on the bank has
    `slopeAt(...).deg ≥ 10`; the west bed's ring spans ≥ 3.0 m of elevation.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted
  (tabs). No new npm dependencies.
