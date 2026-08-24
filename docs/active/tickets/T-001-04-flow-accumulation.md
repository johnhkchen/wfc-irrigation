---
id: T-001-04
story: S-001
title: flow-accumulation
type: task
status: done
priority: high
phase: done
depends_on: [T-001-02]
---

## Context

Once the drip layer is a typed tree (T-001-02), hydraulics gets honest: every
segment carries exactly the flow of the devices hanging below it. This ticket
adds that rollup plus capacity checks against the pipe classes and the yard's
supply. Read `components.ts` (`DripSystem` with its `edges` parent references,
`PipeClass` with `maxFlowLph`) and `types.ts` (`Yard.supplyLpm` — supply is
Lpm, devices are Lph; 1 Lpm = 60 Lph). T-001-03 may run in parallel on the
same branch — do NOT edit `src/lib/index.ts`, `components.ts`, or any other
existing file; consumers import from the new module directly.

## Acceptance Criteria

- New file `src/lib/irrigation/hydraulic-flow.ts`, pure framework-free TS,
  exporting `checkFlows(system: DripSystem, yard: Yard): FlowReport` with
  `FlowReport = { segmentFlows: Record<string, number>; violations: FlowViolation[] }`
  (segment id → accumulated Lph) and
  `FlowViolation = { kind: 'segment-capacity'; segmentId: string; flowLph: number; limitLph: number } | { kind: 'supply'; totalLpm: number; supplyLpm: number }`
  — both types defined in this module.
- Accumulation walks the tree once: each device's `flowLph` is added to every
  segment on its path to the kit (via `system.edges`); a segment whose flow
  exceeds its class's `maxFlowLph` (from components.ts — read the limit, never
  restate it) yields a `segment-capacity` violation; the system total in Lpm
  (`Σ device Lph / 60`) exceeding `yard.supplyLpm` yields one `supply`
  violation.
- `hydraulic-flow.test.ts` (vitest server project):
  - The T-001-02 hand-built 10-cell tree (rebuild it locally or via
    `materialize` on the same fixture): with a 30 Lph bubbler on one leaf and
    a 4 Lph emitter on the other, the segment nearest the kit carries exactly
    34 Lph, each branch segment carries exactly its own leaf's flow, and the
    feeder stub carries 4 Lph — exact equality on every entry of
    `segmentFlows`.
  - Overload: a hand-built `DripSystem` whose single `feeder-6mm` segment
    feeds devices totalling more than `feeder-6mm`'s `maxFlowLph` (read the
    catalog limit in the test and exceed it by ×2) produces exactly one
    `segment-capacity` violation naming that segment.
  - Supply: the same fixture against a yard with `supplyLpm` below the
    system's total Lpm produces a `supply` violation with both numbers.
  - Sample yard: `buildPlan(sampleYard, sampleZones, { seed: 1 })`, materialize
    the fence-bed zone (`z-bed`) net, `checkFlows` against `sampleYard` →
    `violations` is empty (30 Lpm supply, ~5 Lpm of tape — headroom is the
    point).
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `hydraulic-flow.ts` and
  `hydraulic-flow.test.ts` only.
