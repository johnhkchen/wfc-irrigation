---
id: T-004-02
story: S-004
title: hydraulic-audit
type: task
status: done
priority: high
phase: done
depends_on: [T-004-01, T-001-04]
---

## Context

With terrain in the model (T-004-01) and flow accumulated up the component tree
(T-001-04), we can finally say what pressure each device actually sees — and
catch the zones that physics will quietly ruin. Read
`src/lib/irrigation/components.ts` (T-001-01: `PipeClass.hazenWilliamsC`,
device catalog, `SourceSpec.staticKPa`), the `DripSystem` graph shape from
T-001-02's materialize module, and T-001-04's flow accumulation — reuse its
per-segment flows, do not recompute demand a second way. Constants below are
from `docs/knowledge/irrigation-numbers.md`; keep them inline with a comment
citing that doc. Pure framework-free TS.

## Acceptance Criteria

- New file `src/lib/irrigation/hydraulic-audit.ts` exporting:
  - `HydraulicViolation`: `{ zoneId: string; kind: 'zone-variation' | 'end-of-run'; nodeId?: string; message: string }`
    — `message` in plain kitchen-table English.
  - `HydraulicAudit`: `{ nodePressures: Map<string, number>; worstPath: { nodeId: string; kPa: number; lengthM: number }; violations: HydraulicViolation[] }`
    — pressures in kPa; `worstPath` is the lowest-pressure device node and the
    pipe length from the source to it.
  - `auditDrip(system: DripSystem, yard: Yard, staticKPa: number): HydraulicAudit`
    — walk the tree from the source: start at `staticKPa`, per segment subtract
    Hazen-Williams friction and apply elevation head from
    `yard.terrain` (`elevationAt` at segment endpoints); missing terrain means
    the elevation term is exactly zero.
  - `auditSprinklers(layout: SprinklerLayout, yard: Yard, staticKPa: number): HydraulicAudit`
    — per head, approximate its lateral path as the straight run POC → head
    carrying the zone's accumulated downstream flow (document this
    simplification in JSDoc), same friction + elevation terms.
- Formulas, stated inline with the source comment (irrigation-numbers.md,
  Hydraulics):
  - Hazen-Williams: `hf(ft/100ft) = 0.2083 × (100/C)^1.852 × Q(gpm)^1.852 / d(in)^4.866`,
    C = 150 PVC / 140 polyethylene (take C and inner diameter from the
    segment's `PipeClass`); convert to metric internally, output kPa.
  - Elevation head: 9.8 kPa per meter — SUBTRACT per meter of rise, ADD per
    meter of fall along the flow direction.
- Violations flagged (both kinds, per irrigation-numbers.md):
  - `zone-variation`: pressure spread (max − min) across a zone's device nodes
    > 20% of the zone's average device pressure (NRCS CPS 442).
  - `end-of-run`: any drip-tape device node below 28 kPa, or any point-emitter
    device node below 103 kPa (tape min 4 psi; point emitters ≥ 15 psi at end
    of run).
- `hydraulic-audit.test.ts` (vitest server project), ≥ 8 assertions:
  - A hand-computed 3-segment path — three 10 m `lateral-13mm` segments
    (C = 140) carrying 600 / 400 / 200 Lph, plus 1.5 m of rise — matches the
    audit's end pressure within 1 kPa; the full hand computation appears as a
    comment in the test.
  - Flat: the same system audited with no `terrain` and with an all-zeros
    terrain produces identical node pressures (elevation term exactly 0).
  - Hilly fixture (`fixtures/hilly-yard.ts`): solve + materialize the bank
    zone; `auditDrip` returns at least one violation naming that zone.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted
  (tabs). No new npm dependencies.
