# T-021-01 — find-the-grain

## What changed

The ground now has a readable grain: one or two principal directions per
region, taken from the shape of the boundary. Nothing routes by it yet — that
is T-021-02 — but the field exists, it is priced, and it is on the profiler's
record.

### New

- **`src/lib/irrigation/grain.ts`** — pure, framework-free, no rng and no clock.
  - `principalBearingDeg(ring)` — the dominant axis in `[0, 90)`. The 2x2
    second moment of unit edge directions at DOUBLED angles, weighted by edge
    length; leading eigenvector; angle halved back. The comment spells out why
    the doubling is there (theta vs theta+180) and why it is a covariance
    rather than a mean (theta vs theta+90 must reinforce, not cancel — a
    rectangle's long and short edges are exactly that pair).
  - `grainField(ring, grid)` — a `Float32Array` of bearings in `[0, 90)`,
    row-major (`row * cols + col`). Within `GRAIN_EDGE_CELLS = 2` cells of the
    boundary a cell takes the nearest boundary tangent; deeper in it is an
    inverse-square-distance blend of every boundary sample; then
    `GRAIN_SMOOTH_PASSES = 2` passes of a 3x3 box blur. Angles are averaged as
    vectors at FOUR times their angle, never as numbers, because a grain wraps
    at 90 (averaging 1 and 89 arithmetically would give 45 — the worst possible
    answer).
  - `offGrainCost(bearingDeg, fieldDeg)` = `sin^2(2 * delta)` over the acute
    angle: 0 along either principal direction, 1 at 45. The one definition,
    exported, so routing and its tests share it.
  - Supporting exports: `fold90`, `grainAt`, `grainAtPoint`,
    `boundaryTangentDeg` (the exact tangent a test can check the grid against),
    and `grainFieldFor(rings, grid)` — several rings blended into one field,
    which is what the yard-level call in `plan.ts` uses. `grainField` is that
    with a single ring.
  - The ring is sampled by ARC LENGTH at the grid's own cell size, so a
    densified curve does not outvote a long wall by vertex count, and the cost
    scales with the grid rather than with how finely a fixture was chopped.

- **`src/lib/irrigation/grain.test.ts`** — 25 tests.

### Changed

- **`src/lib/irrigation/plan.ts`** — `planSteps` opens with a `find the grain`
  span that computes `yardGrain(yard)`: the yard outline plus every plot ring,
  blended over the trench raster, and discarded. `void`-ed on purpose and
  commented as such. It is computed now so that the cost is on the record
  before T-021-02 charges anything against it, and so wiring it into routing
  later moves no plan that this ticket did not already move.
- **`src/lib/index.ts`** — `#lib` re-exports the grain module.

## How it is tested

`pnpm vitest --project=server --run` — **67 files, 1020 tests, all green.**

Shapes whose grain is known:

- Axis-aligned rectangle: field within **2°** of its axes in every cell of the
  grid (ticket asks ±2).
- Rectangle rotated 30°: within **2°** of 30 everywhere. `principalBearingDeg`
  itself is exact to 1e-6 at 10/30/45/60/80°.
- Crescent bed (`crescent-yard` fixture): 255 cell centers inside the bed, each
  compared against `boundaryTangentDeg` at that point — worst **5.3°** against
  the ticket's ±10.
- An L with arms at 0° and 40° (a rectilinear L would be no test at all: mod 90
  both its arms fold to the same answer). Each arm's core is within **1.2°** of
  its own axis; the worst neighbor-to-neighbor step anywhere on the grid is
  **23°**.

Also pinned: the doubled-angle promise (a ring walked backwards answers the
same), density-independence, degenerate rings, every cell in `[0, 90)`,
determinism byte-for-byte across runs, and `offGrainCost` against
`sin^2(2*delta)` at nine angles with a monotone, step-free rise.

No behavior change: `buildPlan(..., { seed: 7 })` for **sample, hilly, madrona
and crescent** hashes to exactly what it hashed on the parent commit, before
grain existed anywhere. Those four hashes are pinned in the test with a comment
saying T-021-02 is the ticket that will move them on purpose.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: **no errors from
`src/lib/`** — the remaining output is the pre-existing scaffold complaint
(`worker-configuration.d.ts`, `$app/env/private`, better-auth demo) plus stale
`.svelte-kit/output` build artifacts, all of it there before this ticket.
Prettier-formatted with tabs. No new npm dependencies.

## Cost

Measured with `makeProfiler` on the two biggest fixtures, seed 7: the `find the
grain` span is **11.7 ms** on crescent (total 2123 ms) and **14.0 ms** on
madrona (total 2475 ms) — under 1% of the run, and a leaf sibling rather than a
stage on the longest path, so no budget in `docs/knowledge/perf-budgets.md`
moves. (The first cut was ~45 ms; turning each sample's angle once, outside the
per-cell loop, is what took it down.)

## What still concerns me

- **The blend is O(cells × boundary samples).** Fine at the trench raster's
  0.5 m over a 30 × 22 m yard, and it is bounded by sampling the ring at the
  grid's cell size rather than at its vertices. A much finer grid or a much
  bigger yard would want a bucket grid over the samples. Not built now because
  nothing yet asks for one.
- **The pinned plan hashes are a maintenance edge.** They are exactly what the
  ticket asked for — byte-for-byte on all fixtures — and they are the only
  thing that can prove finding the grain moved nothing. But they will go red
  the moment T-021-02 lands, which is intended and is written in the comment
  beside them. Whoever takes T-021-02 should repoint them from a measured run,
  not delete them.
- **`yardGrain` blends the yard outline with every plot ring, including
  keep-outs.** That is a judgment call this ticket had to make to have anything
  to measure, and T-021-02 may well want a different mix (per zone, or
  keep-outs weighted differently). Nothing reads the answer yet, so changing it
  there costs nothing.
- **The L-shape criterion "no cell jumps > 45° from all neighbors" is
  vacuously true** as written: two grains mod 90 can never be more than 45°
  apart, so any field satisfies it. The test asserts it literally AND asserts
  the real bound the field meets (< 25°), so the criterion is covered by
  something with teeth rather than by an assertion that cannot fail.
