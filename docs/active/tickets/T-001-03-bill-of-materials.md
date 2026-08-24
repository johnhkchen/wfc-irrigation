---
id: T-001-03
story: S-001
title: bill-of-materials
type: task
status: done
priority: high
phase: done
depends_on: [T-001-02]
---

## Context

A plan you can't shop from is a picture. This ticket turns a finished
`IrrigationPlan` plus its materialized `DripSystem`s (T-001-02) into a flat,
stable parts list. Read `src/lib/irrigation/types.ts` (`IrrigationPlan`,
`SprinklerLayout`, `SprinklerHead`), `components.ts` (`DripSystem`, `PipeClass`,
`FittingKind`, `DeviceKind`, `ControlZoneKit`), and `catalog.ts`
(`HEAD_MODELS`). T-001-04 may run in parallel on the same branch — do NOT edit
`src/lib/index.ts`, `components.ts`, or any other existing file; consumers
import from `src/lib/irrigation/bom.ts` directly.

## Acceptance Criteria

- New file `src/lib/irrigation/bom.ts`, pure framework-free TS, exporting
  `billOfMaterials(plan: IrrigationPlan, systems: DripSystem[]): BomLine[]`
  and `BomLine = { category: 'head' | 'pipe' | 'fitting' | 'device' | 'control-zone'; item: string; spec: string; quantity: number; unit: 'each' | 'm' }`
  (define `BomLine` in bom.ts).
- Heads: one line per distinct `(modelId, set nozzle radiusM rounded to 0.1 m,
  arc band)` across all `plan.sprinklers`, unit `each`. Arc band from
  `arcDeg`: `Q` ≤ 135°, `H` 135–225°, `F` 225–<360°, `360` = 360° — encode
  exactly these boundaries.
- Pipe: one line per `PipeClass` present, unit `m`, quantity =
  `Math.ceil((totalM * 1.1) / 5) * 5` — +10% waste allowance, then rounded up
  to 5 m increments (rolls are sold that way). Lateral totals come from
  `DripSystem` segment lengths per class.
- Fittings: one line per `FittingKind` present, unit `each`. Devices: one line
  per `DeviceKind` present, unit `each`. Control-zone kits: a single line,
  quantity = `systems.length`, unit `each`.
- Output order is deterministic: category in the union order above, then
  `item` ascending — so two calls on the same inputs are deeply equal.
- `bom.test.ts` (vitest server project) runs
  `buildPlan(sampleYard, sampleZones, { seed: 1 })`, materializes each drip
  net, and asserts: total head-line quantity equals the head count across
  `plan.sprinklers`; the `lateral-13mm` pipe line equals
  `Math.ceil((Σ net.tubingM * 1.1) / 5) * 5` for the materialized nets'
  lateral sums; every category present with all quantities > 0; the
  control-zone line quantity equals the number of drip systems; calling twice
  yields deeply equal arrays. Plus one hand-built micro-fixture asserting the
  arc-band boundaries (90 → Q, 180 → H, 270 → F, 360 → 360) and the 5 m/+10%
  rounding on a known length (e.g. 4.5 m → 5 m; 46 m → 55 m).
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `bom.ts` and `bom.test.ts` only.
