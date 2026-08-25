---
id: T-005-01
story: S-005
title: raised-bed-model
type: task
status: done
priority: medium
phase: done
depends_on: [T-001-01]
---

## Context

Before the tape layout engine (T-005-02) can treat raised beds differently, the
model has to know which beds are raised and what tape actually is. This ticket
adds the `Plot.raisedCm` flag and pins the tape spec in
`src/lib/irrigation/components.ts` as named, sourced constants. Read
`src/lib/irrigation/types.ts` and T-001-01's `components.ts` first — T-001-01
already defines the `drip-tape` pipe class and `inline-tape` device; this
ticket confirms those values and gathers them into one spec object rather than
duplicating them. Every number below is from
`docs/knowledge/irrigation-numbers.md` (Drip / tape); cite it in JSDoc.

## Acceptance Criteria

- `Plot` in `types.ts` gains `raisedCm?: number` — height of a raised bed
  above grade in centimeters; `0` or `undefined` means at grade. JSDoc says
  exactly that. No other field changes; every existing fixture and test
  compiles and passes UNMODIFIED except the one sample-yard edit below.
- `components.ts` exports `TAPE_SPEC` (single frozen object) with, values
  confirmed against (or corrected to) irrigation-numbers.md:
  - `emitterSpacingM: 0.3` (12″ default spacing),
  - `emitterLph: 2.2` (≈ 0.4 gpm/100 ft class tape),
  - `minKPa: 28` (4 psi), `nominalKPa: 55` (8 psi), `maxKPa: 103` (15 psi —
    preset regulator mandatory, deformation risk from ~30 psi),
  - `maxRunM: 150` (simplified from the 90% EU table: 490–595 ft at 12″
    spacing, rule of thumb 300–600 ft),
  - `filterMeshMin: 150`, `filterMeshMax: 200` (150–200 mesh filtration
    required for tape).
  If T-001-01's `drip-tape` / `inline-tape` entries disagree with these, fix
  them to match and note the correction in JSDoc — one source of truth, no
  second copy of the numbers.
- Sample yard (`fixtures/sample-yard.ts`): the `fence-bed` plot gains
  `raisedCm: 30`. Nothing else in the fixture changes.
- `components.test.ts` extended (vitest server project), ≥ 6 new assertions:
  - `TAPE_SPEC` values asserted number-for-number as listed above.
  - `drip-tape` pipe class and `inline-tape` device agree with `TAPE_SPEC`
    where they overlap (max run, emitter flow, spacing).
  - Type-safe optionality: a `Plot` literal without `raisedCm` compiles and is
    accepted by an existing function (compile-time check exercised in the
    test file); `sampleYard`'s fence bed has `raisedCm === 30`.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted
  (tabs). No new npm dependencies.
