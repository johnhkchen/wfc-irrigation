# T-005-01 — raised-bed-model

## What changed

- **`src/lib/irrigation/types.ts`** — `Plot` gains `raisedCm?: number`, JSDoc'd as
  "height of a raised bed above grade, centimeters; `0` or `undefined` means at
  grade". Nothing else in the file moved.
- **`src/lib/irrigation/components.ts`** — new `TapeSpec` interface and frozen
  `TAPE_SPEC` at the top of the file, JSDoc citing
  `docs/knowledge/irrigation-numbers.md` ("Drip / tape") line by line.
  T-001-01's numbers were already correct, so nothing needed correcting — but
  they were written out twice, so the second copies now read from `TAPE_SPEC`:
  - `PIPE_CLASSES['drip-tape'].maxRunM` → `TAPE_SPEC.maxRunM`
  - `DEVICE_CATALOG['inline-tape']` curve endpoints and nominal point →
    `TAPE_SPEC.minKPa` / `nominalKPa` / `emitterLph` / `maxKPa`
  - `TAPE_EMITTER_SPACING_M`, `TAPE_REGULATOR_KPA`, `DEFAULT_FILTER_MESH` →
    `TAPE_SPEC.emitterSpacingM` / `nominalKPa` / `filterMeshMin`
  Every emitted value is byte-identical to what it was; only the source moved.
- **`src/lib/irrigation/fixtures/sample-yard.ts`** — `fence-bed` gains
  `raisedCm: 30`. Nothing else in the fixture changed.
- **`src/lib/irrigation/components.test.ts`** — two new `describe` blocks,
  8 tests / 30 assertions.

## How it is tested

`pnpm vitest --project=server --run` — **19 files, 197 tests, all green.**

New coverage:
- `TAPE_SPEC` asserted number-for-number (8 assertions: spacing 0.3 m,
  2.2 Lph, 28/55/103 kPa, 150 m, 150–200 mesh).
- `Object.isFrozen(TAPE_SPEC)`.
- Pressure window ordering (min < nominal < max, meshMin ≤ meshMax) — catches a
  future edit that swaps two fields.
- Single-source-of-truth: `drip-tape` max run, the `inline-tape` curve's first,
  nominal and last points, and the three exported tape constants all asserted
  equal to their `TAPE_SPEC` field. Editing `TAPE_SPEC` alone can no longer
  leave a stale duplicate behind, and these tests fail if someone re-inlines one.
- Flow cap still equals a full run of outlets: 150 / 0.3 = 500 × 2.2 = 1100 Lph.
- `sampleYard`'s fence bed is `raisedCm === 30`, and every other sample plot is
  `undefined` (so the flag is genuinely opt-in, not defaulted).
- Optionality is exercised at compile time *and* at runtime: a `Plot` literal
  with no `raisedCm` at all is built, typed as `Plot`, and handed to the
  existing `layoutSprinklerZone` inside a yard — it type-checks and lays heads.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — **zero errors under
`src/lib/irrigation/`**. The remaining output is the pre-existing scaffold noise
CLAUDE.md documents (`.svelte-kit/output`, `hooks.server.ts`, the better-auth /
drizzle demo), untouched by this ticket. Prettier-clean (tabs). No new deps.

## Concerns

- **Nothing reads `raisedCm` yet.** It is a model-only field until T-005-02
  lays tape; a raised bed currently plans exactly like an at-grade one. That is
  the intended split, but it means the field carries no behavioral test — only
  the shape and the fixture value are pinned.
- **`filterMeshMax: 200` has no consumer.** `DEFAULT_FILTER_MESH` is the
  minimum, which is what the control-zone kits ship. The ceiling is recorded
  for the tape-layout work but is currently dead data.
- **`maxRunM: 150` is a simplification** of the 90% EU table (490–595 ft at 12″
  spacing) and is JSDoc'd as such. It is the round planning number, not a
  hydraulic result; T-005-02 should not treat it as one.
- Mid-session, an unrelated scratch file `src/lib/irrigation/zzprobe.test.ts`
  (a console.log probe with no assertions, from another thread) appeared and
  then disappeared in the tree. It briefly failed the server run under
  `requireAssertions`. It is not ticket-owned, was never committed here, and is
  gone from the tree as of the final green run — noted only so a reviewer who
  sees it again knows it is not from this ticket.
