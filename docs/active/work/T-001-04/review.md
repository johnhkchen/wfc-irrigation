# T-001-04 — flow accumulation

## What changed

Two new files, nothing else touched (no edits to `src/lib/index.ts`,
`components.ts`, or any existing module — T-001-03 runs in parallel).

- **`src/lib/irrigation/hydraulic-flow.ts`** — pure, framework-free TS.
  Exports `checkFlows(system: DripSystem, yard: Yard): FlowReport`, plus the
  two types the ticket specifies (`FlowReport`, `FlowViolation`) and
  `LPH_PER_LPM = 60`, the module's one unit bridge.

  Accumulation: build a `child → parent` map from `system.edges` once, then
  push each device's `flowLph` up its parent chain, adding it to every
  `segment` ref on the way to the kit. `segmentFlows` is seeded with every
  segment at `0`, so a segment with nothing hanging below it still appears.
  Limits are read from `PIPE_CLASSES[segment.class].maxFlowLph` — never
  restated. The supply check is `Σ device Lph / 60` against `yard.supplyLpm`.

  Violation order is stable: `segment-capacity` in `system.segments` order,
  then the single `supply` violation if there is one.

- **`src/lib/irrigation/hydraulic-flow.test.ts`** — four tests in the vitest
  `server` (node) project.

## How it is tested

1. **Hand-built 10-cell tree** (the T-001-02 fixture, rebuilt locally and run
   through `materialize`): a 30 Lph bubbler on the tree-well leaf, a 4 Lph
   point emitter on the bare leaf. Asserts exact equality on the *whole*
   `segmentFlows` record — trunk 34, the bubbler branch 30 the whole way down,
   the emitter branch 4 the whole way down including the ¼″ feeder stub — and
   that the key set is exactly the system's segment ids. No violations.
2. **Overload**: a hand-built `DripSystem` of one `feeder-6mm` segment with
   enough bubblers on it to ask for exactly `2 × PIPE_CLASSES['feeder-6mm']
   .maxFlowLph` (the limit is read from the catalog in the test, not typed in).
   Exactly one `segment-capacity` violation, naming that segment, with both
   numbers.
3. **Supply**: the same fixture against a yard whose `supplyLpm` is half the
   system's total Lpm — one `supply` violation carrying both numbers — and the
   same system against a tap twice the size, where there is none.
4. **Sample yard**: `buildPlan(sampleYard, sampleZones, { seed: 1 })`,
   materialize the `z-bed` net, `checkFlows` against `sampleYard` →
   `violations` is empty, and the total draw is below the 30 Lpm supply.

Verification run:

- `pnpm vitest --project=server --run` → 11 files, 91 tests, all green.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` → 9 errors, all
  pre-existing scaffold complaints in `hooks.server.ts`, `lib/server/auth.ts`,
  `lib/server/db/index.ts`, and the better-auth demo routes. None in
  `src/lib/irrigation/`; no new errors.
- `pnpm exec prettier --write` on both files (tabs).
- No new npm dependencies.

## Concerns and limitations

- **Cycle guard, not a validator.** The device walk is bounded by
  `system.edges.length + 1` hops, so a malformed (cyclic or orphaned) system
  stops quietly rather than spinning — it does not report the malformation.
  Tree well-formedness is `validateNetwork`'s job upstream; if a
  `DripSystem`-level validator ever lands, this walk should defer to it rather
  than grow its own diagnostics.
- **Floating point.** Flows are summed as plain `number`. The catalog figures
  in the tested paths (30, 4, 2.2-derived tape) add exactly, and the ticket's
  exact-equality assertions hold, but a system mixing many non-terminating
  decimals could land a hair either side of a `maxFlowLph` boundary. No
  epsilon is applied deliberately — inventing one would be a hydraulic
  judgment this module has no business making.
- **Comparison is strict `>`.** A segment carrying exactly its rating is not a
  violation. That reads as correct for a "most flow this class should ever
  carry" cap, but it is a choice worth knowing about.
- **Scope.** Flow only. No pressure loss, no run-length check against
  `maxRunM`, no per-zone simultaneity — a system whose zones never run
  together still totals every device against the supply. That matches the
  ticket (one `DripSystem` at a time) but is not a whole-plan hydraulic audit.
