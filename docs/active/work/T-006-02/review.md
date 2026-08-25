# T-006-02 — dry-down scoring

## What changed

- **`src/lib/irrigation/regime.ts`** (new, pure framework-free TS). Reduces a
  `MoistureSeries` to a per-zone curve of mean stored PAW (% of capacity, over
  the cells the zone's plots own — same first-plot-wins ownership rule as
  `analyze` and `simulate`), then reads that curve against the regime the
  zone's plants want.
  - `RegimeFit` = `'good' | 'too-wet' | 'too-dry' | 'whiplash'`.
  - `PlantWaterStyle` = `'steady' | 'dry-down'`, via `plantWaterStyle(zone, yard)`:
    `lowWater` wins outright, otherwise `steady` unless every plot is a tree well.
  - `regimeVerdicts(series, yard, zones)` → `{ zoneId, regimeFit, stressFrames }[]`,
    zones in the order given.
  - Every threshold is an exported named constant with a JSDoc source note
    citing irrigation-numbers.md: `MAD_PCT`, `STEADY_OK_FRACTION`,
    `FIELD_CAPACITY_PCT`, `TOO_WET_FRACTION`, `WHIPLASH_CROSSINGS`,
    `DRY_DOWN_TROUGH_PCT`, `DRY_DOWN_REWET_POINTS`, `DRY_DOWN_DAMP_PCT`,
    `DRY_DOWN_PARCHED_PCT`, `DRY_DOWN_PARCHED_FRACTION`, `DAMP_STRETCH_HOURS`.
  - Two helpers are exported alongside them because they are the seams worth
    testing and reusing: `zoneMoisturePct` (the curve) and `scoreCurve` (the
    rules, given a curve and a style).
- **`src/lib/irrigation/regime.test.ts`** (new): 13 tests, 24 assertions.
- **`src/lib/irrigation/types.ts`**: added `Hydrozone.lowWater?: boolean` and
  optional `ZoneStats.regimeFit?` / `ZoneStats.stressFrames?`, plus a type-only
  `import type { RegimeFit } from './regime'`. No other shape changed; nothing
  existing was forked or made required.
- **`src/lib/index.ts`**: re-exports the new module (the ticket's optional half).

No new dependencies. No other files touched.

## Rules as implemented

`steady` (per frame, zone-mean % PAW): `too-wet` if > 100% in ≥ 25% of frames;
else `whiplash` if the 50% line is crossed ≥ 8 times (either direction); else
`too-dry` if fewer than 90% of frames sit at or above 50%; else `good`.
`stressFrames` = frames below 50%.

`dry-down`: `too-wet` if the curve never drops below 60% anywhere in the series;
else `too-dry` if ≥ 50% of frames sit below 20%; else `good` if some trough
≤ 35% is later followed by a rewetting of ≥ 20 percentage points; else
`whiplash`. `stressFrames` = every frame in a stretch that stayed above 60% for
more than 48 consecutive hours (whole stretch, not just the overtime).

Two judgement calls the ticket left open, made explicit here:

1. **The fourth dry-down outcome.** The ticket names `good`, `too-wet`, and
   `too-dry` for dry-down zones but not what a curve that trips none of them is.
   A curve that moves but never reaches a real trough is a zone rewetted before
   it ever dries — that is what `whiplash` describes, so it is the fallthrough.
2. **Empty curves.** A zone owning no watered cells, or a zero-frame series,
   scores `good` with `stressFrames: 0`. A missing curve is not evidence of
   harm, and returning a verdict per zone keeps the array aligned with `zones`.

## How it is tested

`src/lib/irrigation/regime.test.ts`, vitest `server` project. Every series is
hand-built (no `simulate` call): a 2 × 1 m one-plot yard, capacity pinned at
40 mm so each percentage is exact in float32.

- All four verdicts hit under `steady`, all four under `dry-down` (8 verdict cases).
- The flag flip the ticket asks for: one curve pinned at 75% PAW scores `good`
  for a bed zone and `too-wet` for the same zone with `lowWater: true`.
- `stressFrames` checked exactly on constructed curves for both styles —
  including the 48-hour boundary (a 10-frame damp run at 6 h/frame counts, a
  5-frame run does not) and the steady count under a whiplash verdict.
- The `STEADY_OK_FRACTION` boundary tested from both sides (18/20 good, 17/20
  too-dry).
- Edges: zone order preserved, a zone with no cells, NaN cells skipped in the mean.

`pnpm vitest --project=server --run src/lib/irrigation/regime.test.ts` — 13/13 green.

## Concerns

- **Unrelated red in the full server run.** `pnpm vitest --project=server --run`
  currently reports 2 failures in `src/lib/irrigation/wfc.test.ts` ("covers the
  fence bed densely", "leaves the solver untouched when no weights are
  supplied"). Those come from a concurrent thread's uncommitted edit to
  `src/lib/irrigation/wfc.ts` (`git diff --stat src/lib/irrigation/wfc.ts`
  shows +21/-1 in the working tree, not from this ticket). Nothing in this
  ticket touches the solver, and every other file — 229 tests including all of
  `soilclock`, `analysis`, and `plan` — is green.
- **`tsc --noEmit` introduces no new errors.** The pre-existing scaffold
  complaints remain (`worker-configuration.d.ts`, `$app/env/private`,
  `#lib/server/*`, generated `.svelte-kit/output` nodes); none names a file
  this ticket touched.
- **Verdicts are computed, not yet grafted.** `ZoneStats.regimeFit` /
  `stressFrames` are optional and nothing writes them yet — that is the ticket's
  design ("so callers can graft verdicts onto the report when a series exists"),
  but it means the UI shows nothing new until a caller wires it up.
- **Thresholds are one-size-fits-all.** `WHIPLASH_CROSSINGS = 8` and the frame
  fractions are calibrated against the soil clock's default fortnight at 6 h
  per frame. A much shorter or finer-grained series will read differently; the
  crossing count in particular is a raw count, not a rate. Worth revisiting if
  callers start passing non-default `days`/`stepHours`.
- `plantWaterStyle` uses `plotIds.includes` per plot, and `zoneMoisturePct`
  once per cell. Fine at yard scale (hundreds of cells, a handful of plots);
  it would want a Set if zone counts ever grew.
