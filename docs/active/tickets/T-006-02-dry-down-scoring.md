---
id: T-006-02
story: S-006
title: dry-down-scoring
type: task
status: done
priority: medium
phase: done
depends_on: [T-006-01]
---

## Context

The flat under/ok/over verdict can't tell a lawn from a manzanita: steady
dampness is exactly right for turf and slowly fatal for low-water natives
(irrigation-numbers.md § Scheduling & audit, dry-down note). With a
`MoistureSeries` available (T-006-01), each zone can be judged against the
moisture *regime* its plants actually want — steady moisture near field
capacity, or genuine dry-down between deep soakings.

Read first: `src/lib/irrigation/soilclock.ts` (`MoistureSeries` — frames are
mm of stored PAW per cell; `capacityMm` gives 100%), `src/lib/irrigation/types.ts`
(`ZoneStats`, `Hydrozone`, `PlotKind`), and irrigation-numbers.md § Soil
buckets (MAD) and § Scheduling & audit (dry-down).

## Acceptance Criteria

- New file `src/lib/irrigation/regime.ts`, pure framework-free TS, exporting:
  - `RegimeFit`: `'good' | 'too-wet' | 'too-dry' | 'whiplash'`.
  - `PlantWaterStyle`: `'steady' | 'dry-down'`. Classification for now:
    lawn and bed plots → `steady`; tree-well → `dry-down`; a zone whose
    `lowWater` flag is true → `dry-down` regardless of plot kind. A zone's
    style is `dry-down` if flagged, else `steady` unless ALL its plots are
    tree-wells.
  - `regimeVerdicts(series: MoistureSeries, yard: Yard, zones: Hydrozone[])
    → { zoneId: string; regimeFit: RegimeFit; stressFrames: number }[]`,
    computed from each frame's zone-mean moisture as % of PAW
    (stored / capacity × 100, over the zone's cells).
  - All thresholds below as exported named constants so tests reference them,
    each with a JSDoc source note.
- `types.ts` extended deliberately (never forked locally):
  `Hydrozone.lowWater?: boolean` (optional flag: "these plants want to dry
  out"), and optional `ZoneStats.regimeFit?: RegimeFit` +
  `ZoneStats.stressFrames?: number` so callers can graft verdicts onto the
  report when a series exists. No other shape changes; existing tests stay
  untouched and green.
- Verdict rules (zone-mean % PAW per frame):
  - `steady` zones want moisture ≥ 50% of PAW — MAD 50, the default refill
    trigger (irrigation-numbers.md § Soil buckets) — in ≥ 90% of frames.
    Below that: `too-dry`. Above capacity (surplus present) in ≥ 25% of
    frames: `too-wet`. Crossing the 50% line ≥ 8 times in the series (drying
    past it and being yanked back): `whiplash`. Precedence when several
    trip: `too-wet` > `whiplash` > `too-dry`.
  - `dry-down` zones want real cycles: at least one trough reaching ≤ 35% of
    PAW followed by a rewetting of ≥ 20 percentage points → `good`. A zone
    that never drops below 60% PAW across the whole series scores WORSE than
    steady would — `too-wet` (constant dampness). Spending ≥ 50% of frames
    below 20% PAW: `too-dry`.
  - `stressFrames`: for `steady`, the count of frames below 50% PAW; for
    `dry-down`, the count of frames in any stretch that has stayed above 60%
    PAW for more than 48 consecutive hours.
- `regime.test.ts` (vitest server project) builds small synthetic
  `MoistureSeries` by hand (no simulate call needed) and:
  - hits every one of the four verdicts at least once across the two styles;
  - shows the natives flag flipping a verdict: one constant-damp series
    (mean pinned at ~75% PAW) scores `good` for a steady bed zone and
    `too-wet` for the same zone with `lowWater: true`;
  - checks `stressFrames` counts exactly on a constructed series;
  - ≥ 8 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files except `types.ts` as
  above and (optionally) re-exports from `src/lib/index.ts`.
