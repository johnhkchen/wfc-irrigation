---
id: T-003-01
story: S-003
title: design-capacity
type: task
status: done
priority: high
phase: done
depends_on: [T-001-01]
---

## Context

`Yard.supplyLpm` is today a bare hand-entered number. Real design capacity
falls out of what you can measure at the house: static pressure, meter size,
and the service line. This ticket derives it, so zoning (T-003-02) splits
against a defensible number. Read `src/lib/irrigation/types.ts` first (units:
meters, kPa, Lpm) and `docs/knowledge/irrigation-numbers.md` §"Water supply /
design capacity" and §"Hydraulics" for every constant below.

## Acceptance Criteria

- `src/lib/irrigation/types.ts` gains (extend deliberately, do not fork):
  - `SupplyMeasurement`: `{ staticKPa: number; meterSizeMm: 15 | 20 | 25; serviceLine: { diameterMm: number; material: 'pvc' | 'poly'; lengthM: number } }`.
  - `DesignCapacity`: `{ maxFlowLpm: number; workingKPa: number; notes: string[] }`.
  - `Yard` gains OPTIONAL `supply?: SupplyMeasurement` — no existing fixture
    or test changes; `supplyLpm` stays the fallback.
- New file `src/lib/irrigation/supply.ts`, pure framework-free TS, no DOM/Svelte
  imports, exporting:
  - `METER_SAFE_FLOW_LPM`: `{ 15: 75, 20: 113, 25: 170 }` — meter max safe
    flow per irrigation-numbers.md (5/8″, 3/4″, 1″).
  - `deriveCapacity(m: SupplyMeasurement): DesignCapacity`, applying three
    rules (each source-cited in JSDoc as in `catalog.ts`):
    1. Meter loss budget: reserve **10% of staticKPa** as loss through the
       meter (Rain Bird Rule 1).
    2. Meter flow budget: irrigation flow ≤ **75% of meter safe flow** from
       the table above (Rain Bird Rule 2).
    3. Service velocity: flow capped so service-line velocity ≤ **1.5 m/s**
       (5 ft/s — conservative end of the 1.5–2.3 m/s service band);
       `Q_Lpm = 60000 · v · π/4 · (diameterMm/1000)²`.
    - `maxFlowLpm` = min(rule 2, rule 3). `workingKPa` = staticKPa − 10%
      meter reserve − service-line Hazen-Williams friction at `maxFlowLpm`
      (formula and **C = 150 PVC / 140 poly** per irrigation-numbers.md;
      1 psi = 6.895 kPa, 1 GPM = 3.785 Lpm) − a further 10%-of-static design
      cushion (named in `notes`). `notes` are plain voice and say which rule
      bound ("the meter is the bottleneck", not "constraint 2 active").
  - `effectiveSupplyLpm(yard: Yard): number` — `deriveCapacity(yard.supply).maxFlowLpm`
    when `supply` is set, else `yard.supplyLpm`.
- No `Math.random`; the module is fully deterministic (no rng needed at all).
- `supply.test.ts` (vitest server project):
  - Hunter worked example: `{ staticKPa: 483, meterSizeMm: 15, serviceLine: { diameterMm: 25.4, material: 'poly', lengthM: 30 } }`
    (70 psi, 5/8″ meter, 1″ poly service) → `maxFlowLpm` within ±10% of
    **49.2** (13 GPM), i.e. in [44.3, 54.1]; `workingKPa` within ±10% of
    **345** (50 psi), i.e. in [310.5, 379.5].
  - Meter rule individually binding: 15 mm meter + 32 mm service →
    `maxFlowLpm` = 56.25 ± 0.1 (75% of 75 Lpm).
  - Velocity rule individually binding: 25 mm meter + 20 mm service →
    `maxFlowLpm` = 28.3 ± 0.1 (1.5 m/s through 20 mm; the meter alone would
    allow 127.5).
  - Meter-loss rule visible: `lengthM: 0` → `workingKPa` = 0.8 × staticKPa
    (±1e-6) — the 10% meter reserve plus the 10% cushion, no friction.
  - `effectiveSupplyLpm` falls back to `supplyLpm` on a yard without `supply`.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies.
