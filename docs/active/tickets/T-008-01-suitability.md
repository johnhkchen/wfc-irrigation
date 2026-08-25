---
id: T-008-01
story: S-008
title: suitability
type: task
status: done
priority: medium
phase: done
depends_on: [T-006-01]
---

## Context

First half of the biomes loop: simulated soil moisture (T-006-01) crossed
with soil texture becomes a per-cell suitability field — which planting
classes could live here, and how happily. Whittaker's biome diagram does this
with temperature × precipitation; ours uses moisture regime × soil texture.
T-008-02 collapses this field into a mosaic, so its shape is the contract.

Read first: `src/lib/irrigation/soilclock.ts` (`MoistureSeries` — frames in
mm of stored PAW, `capacityMm` = 100%), `src/lib/irrigation/types.ts`
(`SoilTexture`, `GridSpec`), `src/lib/irrigation/catalog.ts` (constants
style), and irrigation-numbers.md § Scheduling & audit (the dry-down note:
low-water natives/succulents want genuine dry-down; vegetables/turf want
steady moisture near FC — the two ends of the moisture axis).

## Acceptance Criteria

- New file `src/lib/irrigation/biomes.ts`, pure framework-free TS (no DOM, no
  Svelte, no `Math.random`), whose module docblock documents the
  Whittaker-style scheme: axis 1 = moisture regime (mean % PAW over the
  series + whether real dry-down troughs occur), axis 2 = soil texture, and
  how the two combine into per-class weights.
- Exports:
  - `PlantingClass`: `'succulents' | 'natives' | 'mediterranean' | 'lawn' |
    'perennials' | 'vegetables' | 'fruit-trees'` (this exact 7, this exact
    order — T-008-03's legend and colorway index into it).
  - `CLASS_MOISTURE`: per class `{ meanPctPaw: [lo, hi]; toleratesDryDown:
    boolean; needsDryDown: boolean }`. Encode exactly (design defaults,
    anchored to the irrigation-numbers.md dry-down note; keep as the single
    source tests read):
    succulents [5, 35] tolerates+needs; natives [15, 50] tolerates+needs;
    mediterranean [25, 55] tolerates, doesn't need; perennials [35, 75]
    tolerates, doesn't need; fruit-trees [40, 80] tolerates, doesn't need;
    lawn [50, 85] neither; vegetables [55, 90] neither. "Needs dry-down"
    zeroes the class where no trough ≤ 35% PAW occurs; "doesn't tolerate"
    zeroes it where troughs ≤ 35% do occur.
  - `CLASS_SOIL`: per class × `SoilTexture` multipliers in [0, 1]. Encode
    exactly: succulents sand 1.0 / loam 0.7 / clay 0.3; natives 1.0 / 0.9 /
    0.6; mediterranean 0.9 / 1.0 / 0.5; lawn 0.7 / 1.0 / 0.8; perennials
    0.7 / 1.0 / 0.8; vegetables 0.7 / 1.0 / 0.4 (dislike heavy clay);
    fruit-trees 0.8 / 1.0 / 0.6.
  - `SuitabilityField`: `{ grid: GridSpec; classes: readonly
    PlantingClass[]; weights: Float32Array }` — row-major cells × 7 weights
    (cell-major stride 7), all-zero rows for non-plantable/NaN cells.
  - `buildSuitability(series: MoistureSeries, yard: Yard) →
    SuitabilityField` and `suitabilityAt(field, col, row) →
    { class: PlantingClass; weight: number }[]` — only classes with
    weight > 0, weights normalized to sum to 1.
- Weight per class per cell: 1.0 when the cell's series-mean % PAW falls
  inside the class band, fading linearly to 0 over ±10 percentage points
  outside it; × the dry-down gate above; × the soil multiplier; then
  normalized across classes. Deterministic.
- `biomes.test.ts` (vitest server project), with hand-built series (no
  simulate call needed):
  - Wet loam (mean ~75% PAW, no dry troughs): vegetables and lawn among the
    admitted classes; succulents absent.
  - Dry sand (mean ~25% PAW, troughs ≤ 35%): succulents and natives
    admitted; vegetables and lawn absent.
  - Every non-empty cell's weights sum to 1 within 1e-5; NaN/non-plantable
    cells return `[]`.
  - Needs-dry-down gate: the same dry-mean series with troughs never
    reaching 35% drops succulents.
  - ≥ 8 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files except (optionally)
  re-exports from `src/lib/index.ts`.
