---
id: T-006-01
story: S-006
title: soil-bucket
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

The water report is a weekly average; this ticket gives it time. Each analysis
cell becomes a soil bucket that fills while its zone runs (no faster than the
soil can drink), drains once it's past field capacity, and is drawn down daily
by ET. The resulting frame series is what S-006's regime verdicts (T-006-02),
recommender (T-006-03), timeline UI (T-006-04), and S-008's biomes all read.

Read first: `src/lib/irrigation/types.ts` (units: meters, y-down, mm depth;
`AnalysisGrid` row-major `Float32Array` with NaN = outside every watered plot),
`src/lib/irrigation/analysis.ts` (`analyze` builds the weekly `mmPerWeek`
raster this ticket reuses as its inflow field), `src/lib/irrigation/catalog.ts`
(constants style), and `docs/knowledge/irrigation-numbers.md` § Soil buckets
and § Scheduling & audit — every constant below traces there.

## Acceptance Criteria

- New file `src/lib/irrigation/soilclock.ts`, pure framework-free TS (no DOM,
  no Svelte imports, no `Math.random`), exporting:
  - `ScheduledRun`: `{ zoneId: string; day: number; startHour: number; minutes: number }`
    (`day` 0–6, `startHour` 0–23) — a minimal local shape; do NOT import any
    program/controller type from other modules.
  - `MoistureSeries`: `{ grid: GridSpec; stepHours: number; frames: Float32Array[];
    capacityMm: Float32Array; runoffMm: Float32Array; deepPercMm: Float32Array }`.
    Each `Float32Array` is row-major over `grid` like `AnalysisGrid.mmPerWeek`;
    frames hold stored plant-available water in mm per cell (0 = wilting point;
    values may transiently exceed `capacityMm` while surplus above field
    capacity is still draining); NaN where no watered plot covers the cell.
    `runoffMm` / `deepPercMm` are cumulative per-cell totals over the whole run.
  - `simulate(yard: Yard, zones: Hydrozone[], sprinklers: SprinklerLayout[],
    dripNets: DripNetwork[], program?: ScheduledRun[], days = 14, stepHours = 6)
    → MoistureSeries` with exactly `days * 24 / stepHours` frames (56 at the
    defaults), one per elapsed step.
- Bucket model, with every constant an exported named table (per
  irrigation-numbers.md § Soil buckets; JSDoc cites the source line as
  `catalog.ts` does):
  - Capacity (mm of PAW) = AWC × root depth. AWC by texture (mm water per m
    of soil, inside the NRCS feel-method bands): sand 65, loam 150, clay 135.
    Root depth by `PlotKind`: lawn 0.15 m, bed 0.3 m, tree-well 0.6 m
    (structure/paving: NaN cells). Initial condition: every cell starts full
    at field capacity (stored = capacity).
  - Inflow: reuse the per-cell application rates the analysis layer computes
    (`analyze`'s `mmPerWeek` raster divided across that zone's runs — do not
    re-derive head/emitter physics). With `program` given, runs land at their
    scheduled frame; without one, spread each zone's `regimen.runsPerWeek`
    runs across the week deterministically (run *i* of *n* on day
    `floor(i * 7 / n)` at the 04:00–06:00 pre-dawn frame) using
    `regimen.minutes` per run.
  - Intake cap: application rate above the soil's basic intake rate is lost as
    runoff. Intake by texture (mm/hr, from the in/hr bands in
    irrigation-numbers.md): sand 15, loam 8, clay 3.8. Excess depth
    accumulates in `runoffMm`.
  - Drainage: storage above field capacity decays exponentially to
    `deepPercMm` with a per-texture half-life: sand 12 h, loam 30 h, clay
    60 h (consistent with "sand ~24 h to FC; silt/clay 2–3 days").
  - ET draw: daily ETo 5 mm (summer default) × plot-kind coefficient — lawn
    0.8, bed 0.5, tree-well 0.7 — stated in JSDoc as WUCOLS-flavored defaults
    (ETL = ETo × KL). Applied evenly per frame, floored so storage never goes
    below 0.
- Fully deterministic: same inputs → bit-identical series (no `Math.random`,
  no `Date`).
- `soilclock.test.ts` (vitest server project), using existing fixtures or
  small constructed yards:
  - Conservation per cell: total applied = Δstored + ET drawn + runoff +
    deep percolation, within ±1%.
  - Texture race: starting 20 mm above field capacity with no watering and ET
    zeroed, sand is back within 1 mm of capacity in ~1 day (≤ 30 h) while
    clay takes ~2.5 days (≥ 54 h).
  - A no-watering fortnight (empty program, all regimens zeroed): every
    cell's stored series is monotonically non-increasing.
  - Frame count is exactly 56 at the defaults; ≥ 10 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files except (optionally)
  re-exports from `src/lib/index.ts`.
