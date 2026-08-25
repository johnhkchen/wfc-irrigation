# T-008-01 — suitability

## What changed

- **`src/lib/irrigation/biomes.ts`** (new). Pure, framework-free TS. Crosses a
  `MoistureSeries` with the yard's soil texture into a per-cell planting field,
  Whittaker-style: axis 1 is the moisture regime (series-mean % PAW plus
  whether genuine dry-down troughs happen), axis 2 is soil texture. Exports
  `PlantingClass` (the fixed 7, in legend order), `PLANTING_CLASSES`,
  `CLASS_MOISTURE`, `CLASS_SOIL`, `BAND_FADE_POINTS`, `SuitabilityField`,
  `ClassMoisture`, `ClassWeight`, `buildSuitability`, `suitabilityAt`.
  Weight per class per cell = band membership (1.0 inside the band, fading
  linearly to 0 over ±10 points) × dry-down gate × soil multiplier, then
  normalized across the seven classes. Non-plantable/NaN cells stay all-zero.
- **`src/lib/irrigation/biomes.test.ts`** (new). 10 tests, ~25 assertions,
  vitest `server` project, all series hand-built (no `simulate` call).
- **`src/lib/index.ts`** — re-exports only, the one change the ticket allows.

No other file touched, no new dependencies.

## How it is tested

`pnpm vitest --project=server --run` — 26 files, 272 tests, green (10 of them
new). Coverage maps onto the ticket's cases:

- Wet loam (mean 75% PAW, no troughs): vegetables and lawn admitted,
  succulents absent.
- Dry cycling sand (mean 27.5% PAW, troughs at 10%): succulents and natives
  admitted, vegetables and lawn absent.
- Needs-dry-down gate: the same dry mean held flat at 25% drops succulents and
  natives, keeps mediterranean.
- Every non-empty cell's weights sum to 1 within 1e-5 (checked across loam,
  sand and clay); the NaN-capacity cell and an out-of-range cell return `[]`,
  and its row in `weights` is all zeros.
- Determinism (same inputs → identical `Float32Array`), soil sensitivity
  (succulents lose weight in clay), grid/stride/classes shape, and the table
  invariants (bands ordered, multipliers in (0, 1], only low-water classes
  need a dry-down).

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces no new
errors: nothing under `src/lib/irrigation/` reports. The pre-existing scaffold
noise (`.svelte-kit/output/**`, `hooks.server.ts`, `src/lib/server/**`,
`worker-configuration.d.ts`) is unchanged. Files are prettier-formatted with
tabs.

## Judgment calls and concerns

- **What counts as a "trough."** The ticket asks that a dry-mean series whose
  troughs never reach 35% drop succulents. A cell held flat at 25% PAW is
  below 35% at every frame, so "any frame ≤ 35%" cannot express that test.
  `hasDryDownTrough` therefore uses `regime.ts`'s existing definition of a
  dry-down cycle: a trough at or under `DRY_DOWN_TROUGH_PCT` (35) that is
  later soaked back up by at least `DRY_DOWN_REWET_POINTS` (20) percentage
  points. Flat-and-thirsty is not dry-down; soak-and-dry is. The constants are
  imported from `regime.ts` rather than restated, so the two modules cannot
  drift. Worth a reviewer's eye: it is the one place the implementation reads
  the criterion rather than transcribing it.
- **`yard` is used only for `yard.soil`.** Non-plantable ground is already
  encoded as NaN capacity in the series, so the field does not re-derive plot
  ownership. The parameter stays in the signature as the ticket specifies, and
  leaves room for per-plot inputs later.
- **`suitabilityAt` sorts heaviest first** (ties broken by class order). The
  ticket does not require an order; T-008-03's legend may want the fixed class
  order instead, in which case it should read `field.weights` directly.
- The 100/0 band edges mean a class exactly `BAND_FADE_POINTS` outside its
  band lands on weight 0 and is dropped, not admitted at epsilon. That is
  intentional, and it is why dry sand admits perennials only faintly.
