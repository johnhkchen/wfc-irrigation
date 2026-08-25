---
id: T-006-03
story: S-006
title: schedule-recommender
type: task
status: done
priority: medium
phase: done
depends_on: [T-006-01, T-003-03]
---

## Context

With the soil clock running (T-006-01), the sliders can learn to recommend:
for each zone, search the small space of regimens, simulate the fortnight, and
pick the one that keeps the bucket in its comfort band without pouring water
down the drain — then say why in plain words. Clay and sand should come out
differently by physics alone: clay drinks slowly and holds long (few deep
soaks); sand drinks fast and empties fast (more frequent, shorter runs).

Read first: `src/lib/irrigation/soilclock.ts` (`simulate`, `ScheduledRun`,
`MoistureSeries`), `src/lib/irrigation/types.ts` (`Regimen`, `Hydrozone`),
the program packer produced by T-003-03 (read that ticket in
`docs/active/tickets/` and the module it created — its window-feasibility
check is the constraint this search must honor), and irrigation-numbers.md
§ Soil buckets (MAD 50) and § Stations & electrical (watering window,
sequential stations).

## Acceptance Criteria

- New file `src/lib/irrigation/recommend.ts`, pure framework-free TS (no DOM,
  no Svelte, no `Math.random`), exporting:
  - `Recommendation`: `{ zoneId: string; regimen: Regimen; rationale: string[] }`.
  - `recommendSchedules(yard: Yard, zones: Hydrozone[], sprinklers:
    SprinklerLayout[], dripNets: DripNetwork[]) → Recommendation[]` — one
    entry per zone that waters anything.
- Search, per zone: the bounded grid `minutes ∈ {5, 10, …, 60}` (step 5) ×
  `runsPerWeek ∈ {1 … 7}` — 84 candidates. Each candidate is simulated with
  T-006-01's `simulate` (14 days, 6 h steps, candidates substituted for that
  zone's regimen) and scored; lowest score wins. Score (exported constants,
  computed over the zone's cells):
  - `|mean %PAW − target|` where target is the middle of the zone's comfort
    band: 75% PAW for steady-moisture zones (lawn/bed — MAD 50 refill floor,
    per irrigation-numbers.md), 50% PAW for dry-down zones (tree-well or
    `lowWater` flag if T-006-02 has landed; plot-kind alone otherwise), plus
  - `2 ×` zone-mean cumulative runoff mm, plus
  - `1 ×` zone-mean cumulative deep-percolation mm.
  - Deterministic tie-break: lower `minutes × runsPerWeek` (less water), then
    fewer runs.
- Window feasibility: any candidate the T-003-03 packer cannot fit into the
  watering window (all zones' runs, sequential stations) is discarded before
  scoring; the winning recommendation must be packable. If nothing fits,
  return the feasible-closest candidate with a rationale line saying the
  window is tight.
- `rationale`: non-empty, plain kitchen-table voice keyed to soil and style —
  e.g. "clay drains slowly — two long soaks beat five sprinkles", "sand
  empties fast — short drinks, more often". No jargon (no "MAD", "ET", or
  "percolation" in the strings; "water the ground can't hold" is fine).
- Fully deterministic: same inputs → identical recommendations.
- `recommend.test.ts` (vitest server project):
  - Two identical small yards differing only in `soil`: the sandy one's
    recommended lawn regimen has `runsPerWeek` ≥ the clay one's and
    `minutes` ≤ the clay one's, with at least one comparison strict (assert
    the ordering, not exact values).
  - Every returned recommendation passes the packer's feasibility check.
  - Every recommendation's `rationale` has ≥ 1 non-empty string.
  - ≥ 6 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files except (optionally)
  re-exports from `src/lib/index.ts`.
