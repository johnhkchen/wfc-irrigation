---
id: T-001-01
story: S-001
title: component-catalog
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

The drip model needs a component-first vocabulary: today `DripNetwork` is bare
grid cells. This ticket adds the typed hardware taxonomy everything later builds
on (materialization T-001-02, BOM T-001-03, flow checks T-001-04). Read
`src/lib/irrigation/types.ts` first (units: meters, y-down, Lph/Lpm) and follow
its conventions; read `docs/knowledge/irrigation-numbers.md` for the constants.

## Acceptance Criteria

- New file `src/lib/irrigation/components.ts`, pure framework-free TS, exporting:
  - `PipeClass`: `'mainline' | 'lateral-13mm' | 'feeder-6mm' | 'drip-tape'`,
    each with `{ innerDiameterMm, maxFlowLph, maxRunM, hazenWilliamsC }`.
    Values per irrigation-numbers.md (poly C=140; ½″ lateral max run 60 m;
    tape nominal 8 psi, max run from the 90% EU table simplified to 150 m at
    0.3 m emitter spacing).
  - `FittingKind`: `'elbow' | 'tee' | 'cross' | 'coupler' | 'valve' | 'flush-end'`.
  - `DeviceKind`: `'emitter-pc' | 'emitter-basic' | 'flag-emitter' | 'bubbler' | 'micro-spray' | 'inline-tape'`
    with `{ flowLphAtPressure: { kPa: number; lph: number }[], pressureCompensating: boolean, wettedRadiusM? }`.
    Catalog entries: PC emitter 4 Lph flat 100–350 kPa; basic emitter varying;
    bubbler 30 Lph; inline tape 2.2 Lph per emitter at 0.3 m spacing.
  - `SourceSpec`: `{ at: Vec2, facingDeg: number, staticKPa: number, maxFlowLpm: number }` —
    `facingDeg` constrains which direction the first segment may leave the bib.
  - `ControlZoneKit`: ordered component list `backflow → valve → filter(mesh) → regulator(kPa) → header`
    with defaults: 150-mesh filter, 55 kPa (8 psi) regulator for tape zones,
    170 kPa (25 psi) for point-emitter zones.
- JSDoc on every export states the source (spec sheet or extension guidance) as
  in `catalog.ts`.
- `components.test.ts` (vitest server project): catalog completeness (every
  PipeClass/DeviceKind has spec values), monotonic flow-vs-pressure for the
  non-PC emitter, PC emitter flat within its compensation range, kit ordering
  fixed, ≥ 8 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No changes to existing files except (optionally) re-exports from `src/lib/index.ts`.
