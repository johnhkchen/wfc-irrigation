---
id: T-024-01
story: S-024
title: count-the-passes
type: task
status: done
priority: high
phase: done
depends_on: [T-023-02]
---

## Context

`installerScore` prices meters, fittings, pressure, twist, and laying
context — but not the number of times a crew sets up a dig. A trench
network is installed as PASSES: position the trencher, string the line,
cut one straight run. Long straight passes are cheap per meter; every
additional pass costs a setup; a pass too short or too bent to machine is
hand work. Count them and price them.

Read first: the taut polyline structures (T-015-03/T-019-01),
`installerScore` and the T-022-01 laying contexts (only `dig`/`sleeve`
meters ride in passes — surface drip uncoils, it is not trenched),
`bom.ts` reporting, T-023-02's junction-spacing walk (adjacent machinery).

## Acceptance Criteria

- Export `digPasses(plan): Pass[]` from a new pure module: decompose all
  trenched (dig/sleeve context) taut geometry into maximal passes — a
  pass extends while the polyline's bearing stays within ±10° of the
  pass's chord (exported tolerance); a spine RUNS THROUGH a tee (the
  branch starts a new pass, the spine's pass continues); shared-trench
  meters (T-011-03) belong to one pass, not two. Deterministic; unit
  tests on constructed shapes (straight line = 1 pass; L = 2; a
  three-tooth trident = 4; a 6-bend snake = 7).
- Pricing, exported with installer justifications: `PASS_SETUP_COST = 4`
  (meters-equivalent: move machine, string, start cut) per pass;
  `SHORT_PASS_FACTOR = 2` multiplier on dig meters of passes shorter
  than `MIN_MACHINE_PASS_M = 2` (hand-dig premium). Integrated into
  `installerScore` for trenched geometry only.
- Teeth: a constructed fixture where the same heads can be served by a
  meter-minimal 6-bend snake (fewer meters, 1-2 tees) or a trident
  (slightly more meters, 3 tees, 4 straight passes) — the trident must
  score lower; document the arithmetic in the test (this is the
  criterion that proves late-branching lost its false advantage).
- Every fixture re-solves: validator + audit green, meters within the
  T-011-02 tubing bound, and networks whose shape changes carry a note
  naming pass pricing as the cause. Sample-yard pass count per network
  lands in the BOM's new work-session summary ("dig day: 46 m in 5
  passes, longest 18 m") — totals reconcile with taut meters exactly.
- The `?profile` strip and audit panel copy stay kitchen-table plain
  ("5 trench runs" not "pass decomposition cardinality").
- Determinism; standard verification: `pnpm vitest --project=server
  --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc
  --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
