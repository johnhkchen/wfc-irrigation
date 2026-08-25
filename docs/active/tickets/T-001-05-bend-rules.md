---
id: T-001-05
story: S-001
title: bend-rules
type: task
status: done
priority: high
phase: done
depends_on: [T-001-02]
---

## Context

Fittings are currently counted as if every 90° turn needs one. Real materials
disagree: 13 mm drip poly sweeps a gentle turn without any fitting (min bend
radius ≈ 10× diameter ≈ 0.15 m, well inside a 0.4 m cell), 6 mm micro tubing
bends freely, and rigid pipe (mainline PVC) turns ONLY at a proper fitting.
What poly cannot do is zigzag: two connected turn cells (a staircase kink)
force real elbows or a re-route. Encode this so the BOM and the plan stop
overcounting elbows and the layouts read like something an installer would pull.

Read first: `src/lib/irrigation/materialize.ts` and its tests (landed in
T-001-02), `components.ts` pipe classes, `wfc.ts` `scoreNetwork` (the solver
already prices kinked elbow pairs at 2 points each), and
`docs/knowledge/irrigation-numbers.md`.

## Acceptance Criteria

- `materialize.ts` (or a small `bends.ts` it uses) classifies every direction
  change in a `DripSystem` by the segment's pipe class:
  - `lateral-13mm`: an isolated 90° turn becomes a **swept bend** — recorded in
    a new `bends` count on the system, NOT an elbow fitting. Two or more
    consecutive turn cells on one run are a **kink chain**: each turn in the
    chain stays an elbow fitting AND the system's notes flag it
    (`"kinked run near (x, y) — N elbows; consider re-routing"`).
  - `feeder-6mm`: all turns free — no fittings, no bend count.
  - `mainline`: every turn is an elbow fitting; a mainline run between fittings
    must be straight (assert in tests).
  - Tees/crosses are junction fittings in every class, unchanged.
- The bill of materials (`bom.ts`) reflects the reclassification: elbow lines
  drop to fitting-required turns only; swept bends appear as a zero-cost
  informational line (`"swept bends in poly: N"`).
- `validateNetwork` and the solver are untouched — this is materialization-side
  semantics only.
- Tests: a hand-built system per pipe class asserting exact elbow/bend counts;
  a staircase run produces the kink note and keeps its elbows; BOM totals match
  the reclassified counts; sample-yard BOM elbow count strictly decreases vs.
  the pre-ticket count (assert with a recorded before value in the test).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
