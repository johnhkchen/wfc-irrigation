# T-004-01 — heightmap

## What changed

- **`src/lib/irrigation/terrain.ts`** (new). `Terrain = { grid: GridSpec; elevationM: Float32Array }`
  — one sample per cell, at the cell CENTER, row-major `r * cols + c`, meters above a local
  datum. Reuses `GridSpec`; no second raster shape.
  - `elevationAt(t, p)` — bilinear between the four surrounding cell centers. Exact at a cell
    center, clamped to the nearest border sample outside the outermost centers (never NaN,
    never extrapolated).
  - `slopeAt(t, p)` — `deg` is atan of the gradient magnitude of the bilinear surface;
    `downhillDeg` is the steepest-descent bearing in the house convention (degrees
    clockwise-on-screen from +x, y down), and is 0 on flat ground. The gradient uses **central
    differences with a step of `cellM / 2`** — documented in the function's doc comment.
  - `makeTerrain(grid, elevationOf)` and `cellCenter(grid, c, r)` are small extras beyond the
    listed exports: they keep the "sample at the center" rule in one place instead of copying
    it into every fixture and test.
- **`src/lib/irrigation/types.ts`** — `Yard` gains `terrain?: Terrain` and a type-only import.
  Nothing else changed. Flat is the *absence* of `terrain`, not a zero-filled default.
- **`src/lib/irrigation/fixtures/hilly-yard.ts`** (new) — `hillyYard` and `hillyZones`.
  20 x 14 m backyard, hose bib at the northwest (low-y) corner sitting on the local high.
  Contours run east-west (elevation depends only on y): upper bench y 0–3.5, bank y 3.5–10.5,
  lower bench y 10.5–14; 3.2 m of total fall. Plots: `upper-lawn` on the upper bench,
  `west-bed` running y 0.5 → 13.5 down the west fence (spans ~3.17 m of elevation, for
  T-004-03's split-note test), `lower-bed` on the lower bench, and three `tree-well` shrubs on
  the bank. Zones: one spray zone (lawn), one drip zone for the west bed, one drip zone for
  the lower bed plus shrubs.
- **`src/lib/irrigation/terrain.test.ts`** (new) — 10 tests, 25 assertions.

## How it is tested

`pnpm vitest --project=server --run` — **16 files, 154 tests, all green**. No existing test file
was modified.

`terrain.test.ts` covers, on a hand-built 3x3 stair terrain: exact samples at three cell
centers; the midpoint of two adjacent centers equalling their average (both axes); the center
of a 2x2 block equalling the four-sample average; and clamping in four directions off the grid.
On a constructed `0.2 · x` ramp: `deg` within 0.5° of atan(0.2) = 11.31° and `downhillDeg`
within 2° of 180°; plus a dead-flat terrain reading exactly `{deg: 0, downhillDeg: 0}`. On the
fixture: total fall in [3.0, 3.4]; the poc within 0.05 m of the maximum; benches ≤ 3° and the
bank ≥ 10°; downhill bearing ≈ 90° (south); the west bed's ring spanning ≥ 3.0 m; all three
shrubs sitting on bank-slope ground.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces no new errors — zero errors in
`src/lib/irrigation/`; the remaining output is the pre-existing scaffold noise from
`.svelte-kit/output/` and the unused drizzle/better-auth demo (CLAUDE.md scaffold note).
Prettier-formatted with the project config (tabs). No new npm dependencies.

## What still concerns you

1. **The bank is ~23°, not the ticket's "≈ 12°".** The ticket's three fixture numbers cannot all
   hold at once: 3.2 m of fall inside a 14 m yard is ~12.9° averaged over the *whole* lot, so a
   12° bank of any depth cannot deliver 3.2 m unless the "near-flat benches (slope ≤ 3°)" are
   also near 12°, which would erase the benches. I held the two numbers the acceptance tests
   name (total fall in [3.0, 3.4]; bank ≥ 10°) and the benches' ≤ 3° bound, and let the bank
   land at ~23.3° over 7 m of y (≥ 2 m as required) — a normal cut bank in a sloping backyard,
   and steeper than 12° only because the arithmetic forces it. If T-004-02/03 want a gentler
   bank, the lever is `TOTAL_FALL_M` in the fixture, and the ticket's fall range would need to
   move with it. **This is the one thing worth a human's eye.**
2. **Bench/bank joins are kinks, not curves.** The elevation profile is piecewise linear in y,
   so slope steps at y = 3.5 and y = 10.5. Bilinear sampling smooths it across one cell, but a
   slope sample taken right on a join reads somewhere between bench and bank. Every test samples
   well away from the joins. If a later ticket needs continuous curvature, swap `clamp01` for a
   smoothstep — but that raises the bank's peak slope further, so it interacts with concern 1.
3. **`slopeAt` flattens at the raster edge.** Clamping means a point in the half-cell skirt reads
   a smaller gradient than the ground really has. That is the honest answer (there is no measured
   ground past the border), but a slope-aware solver walking a plot flush against the yard
   boundary will see the edge as gentler than it is. Documented in the function comment.
4. **`makeTerrain` / `cellCenter` are beyond the listed exports.** Small and pure, but they widen
   the module's surface slightly; reject them if you would rather the fixture inline the loop.
