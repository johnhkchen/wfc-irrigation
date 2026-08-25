---
id: T-005-02
story: S-005
title: tape-layout
type: task
status: done
priority: medium
phase: done
depends_on: [T-005-01, T-001-02]
---

## Context

Raised beds don't want the WFC solver's cell-by-cell wander — farms lay tape in
straight rows off a header. This ticket adds the tape layout engine and makes
the solver deliver ONLY supply to a raised bed's header cell. Read
`src/lib/irrigation/tape`-relevant contracts first: `TAPE_SPEC` and
`ControlZoneKit` in `components.ts` (T-005-01 / T-001-01), the `DripSystem`
shape from T-001-02's materialize module, `buildDripInput` in `wfc.ts`, and
`analyze` in `analysis.ts`. Row-spacing numbers below follow bed practice per
`docs/knowledge/irrigation-numbers.md` (Drip / tape; soil spread per Soil
buckets). Pure framework-free TS, seeded `makeRng` only (no randomness should
be needed — tape rows are deterministic geometry).

## Acceptance Criteria

- New file `src/lib/irrigation/tape.ts` exporting `TapeLayout` and
  `layoutTape(plot: Plot, zone: Hydrozone, yard: Yard): TapeLayout` for bed
  plots (raised or not; callers gate on `raisedCm`):
  - Rows parallel to the bed's long axis. Nominal row spacing by soil:
    sand 0.3 m / loam 0.45 m / clay 0.6 m (state in a comment: tighter in sand
    because water moves down, not sideways — per irrigation-numbers.md).
    `rowCount = max(1, round(widthM / nominalSpacing))`; actual cross pitch =
    `widthM / rowCount`, rows inset half a pitch from each long edge. Row ends
    inset 0.15 m (half of `TAPE_SPEC.emitterSpacingM = 0.3`) from each short
    edge. Emitters per row = `floor(rowLengthM / 0.3) + 1` at
    `TAPE_SPEC.emitterLph = 2.2` Lph each.
  - A header segment along the short edge whose midpoint is nearest
    `yard.poc`; flush-end fittings on every row's far end (`'flush-end'`
    `FittingKind`); a `ControlZoneKit` with the tape regulator (55 kPa) and
    150-mesh filter (150–200 mesh required for tape, irrigation-numbers.md).
  - `TapeLayout` carries: `zoneId`, `plotId`, `rows` (each with start/end
    `Vec2` and emitter count), the header segment, `rowSpacingM`, per-row and
    total run length, total emitter count, and a `DripSystem` fragment
    (`system`) typed so T-001-02/03/04's materialize/BOM/flow code consumes it
    unchanged.
  - Any row longer than `TAPE_SPEC.maxRunM = 150` m throws or is split — pick
    one, document it, and test it.
- `buildDripInput` in `wfc.ts`: for a bed plot with `raisedCm > 0`, the
  per-cell emitter requirement collapses to a single required cell — the
  in-bed cell nearest the header connection point (the POC-side short edge
  midpoint) — so the WFC solver routes ONLY supply from the POC to the header
  and never micro-routes inside the bed. Beds at grade behave exactly as
  today; existing wfc tests stay green unmodified.
- Analysis: `analyze` accounts for tape layouts — each tape emitter (0.3 m
  along each row, 2.2 Lph) contributes through the existing per-emitter
  wetted-cone model. Extend `analyze`'s signature (optional parameter) or
  `buildPlan`'s wiring in `plan.ts`, whichever is smaller — but `buildPlan` on
  the sample yard must produce the fence bed's tape layout end-to-end.
- `tape.test.ts` (vitest server project), ≥ 10 assertions, using the sample
  yard's fence bed (1.2 × 18 m, loam, `raisedCm: 30` from T-005-01):
  - `rowCount === 3` (round(1.2 / 0.45)); cross pitch 0.4 m; rows at 0.2 /
    0.6 / 1.0 m across the width (tolerance 1 cm).
  - Header on the NORTH short edge (nearest the POC at [22.4, 6.8]): header
    endpoints' y < 2; every flush end's y > 17.
  - Row length 17.7 m ± 0.05, ≤ 150 m; emitters per row exactly 60
    (floor(17.7 / 0.3) + 1); total emitters exactly 180.
  - A synthetic 160 m bed exercises the max-run rule.
  - `buildDripInput` for the fence-bed zone yields exactly one required
    emitter cell, inside the bed at its north end.
  - Volume conservation: running `analyze` with the tape layout, total
    liters/week integrated over the raster cells the bed's tape wets (bed ring
    dilated by the loam wetted radius 0.35 m) is within ±10% of the analytic
    total 891 L/week (180 emitters × 2.2 Lph × 0.75 h × 3 runs/week).
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted
  (tabs). No new npm dependencies.
