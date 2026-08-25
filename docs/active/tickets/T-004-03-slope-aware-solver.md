---
id: T-004-03
story: S-004
title: slope-aware-solver
type: task
status: done
priority: medium
phase: done
depends_on: [T-004-01, T-001-02]
---

## Context

Rain Bird's slope rule is "run laterals along contours, never up-slope"
(irrigation-numbers.md, Slopes). This ticket teaches the WFC solver that
preference as WEIGHT SHAPING ONLY: steep pipe directions get depressed sampling
weights, hard rules stay untouched, and `validateNetwork` is not edited or
weakened in any way (per CLAUDE.md, tests trust the validator). It also adds
the two slope fittings — check valves and air relief — as a pass over the
materialized `DripSystem`, and the elevation-band note. Read
`src/lib/irrigation/wfc.ts` first (tile table, `DIR_BITS` order N,E,S,W, how
observation samples tiles by weight), then `terrain.ts` (T-004-01) and the
`DripSystem` shape from T-001-02. Pure framework-free TS, seeded `makeRng`
only.

## Acceptance Criteria

- `DripInput` in `wfc.ts` gains optional
  `perCellWeight?: Float32Array` — length `cols * rows * 4`, indexed
  `(r * cols + c) * 4 + dir` with dir 0..3 in `DIR_BITS` order (N, E, S, W).
  During observation, a pipe tile's sampling weight in a cell is multiplied by
  the factor of every direction in its connection mask; 1.0 is neutral. With
  the field absent, solver output is unchanged — every existing wfc/plan test
  stays green unmodified.
- `buildDripInput` fills `perCellWeight` when `yard.terrain` is set: for each
  cell and direction, compute the grade to the neighbor cell center
  (|Δelevation| / cellM); where grade > tan 8° (≈ 0.1405, this ticket's
  contour threshold implementing the Rain Bird rule), the factor is 0.15;
  otherwise 1.0. State both numbers in code comments. Impassable or off-grid
  neighbors keep factor 1.0.
- Elevation-band note: when a zone's emitter cells span ≥ 3 m of elevation
  (irrigation-numbers.md, Slopes: dripline elevation change ≥ 10 ft / 3 m →
  zone the bottom third separately), the solved `DripNetwork.notes[]` gains a
  plain-English recommendation to split the bottom third into its own zone.
  The note ONLY — actual splitting belongs to T-003-02's structures.
- New file `src/lib/irrigation/slope.ts` exporting
  `applySlopeFittings(system: DripSystem, terrain: Terrain): DripSystem`:
  - Walking each lateral downstream, insert a check-valve fitting each time
    cumulative elevation DROP since the source or the last check valve reaches
    1 m (irrigation-numbers.md: check valves roughly every 3 ft / 1 m of
    elevation change on drip hillsides).
  - Insert an air-relief fitting at each local summit — a node whose elevation
    is ≥ both its path neighbors' (NRCS CPS 441: air/vacuum relief at lateral
    summits).
  - `FittingKind` in `components.ts` is extended with
    `'check-valve' | 'air-relief'` (additive; existing consumers compile
    unchanged).
- Tests (in `wfc.test.ts` and a new `slope.test.ts`, vitest server project),
  ≥ 8 new assertions:
  - `solveDrip` with `perCellWeight` undefined on the sample yard, seed 1,
    produces the same network as before this ticket (assert against current
    tubingM/fittings, or snapshot before changing).
  - Contour preference, statistically: on the hilly fixture's bank zone, for
    seeds 1, 2, 3, the mean over seeds of mean |elevation change per pipe
    segment| of the weighted solve is strictly lower than the unweighted solve
    (same inputs minus `perCellWeight`). All solves still pass
    `validateNetwork` with zero messages; `validateNetwork`'s body has no
    diff.
  - `applySlopeFittings` on a hand-built straight lateral descending 2.5 m →
    exactly 2 check valves; a lateral with a 1-node peak in the middle → an
    air-relief at that node; a flat lateral → zero of both.
  - The bank zone's solved network notes[] contains the bottom-third split
    recommendation; a flat-yard zone's does not.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted
  (tabs). No new npm dependencies.
