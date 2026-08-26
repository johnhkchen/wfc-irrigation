---
id: T-026-03
story: S-026
title: one-trench-many-pipes
type: task
status: done
priority: high
phase: done
depends_on: [T-026-02]
---

## Context

The grid comb keeps winning duels by riding trench-sharing credit: the
grid router knows opened trenches (`DripInput.openGround`) and the open
planner does not, so after the first station every later one ships as a
staircase that happens to be cheap. Sharing is REAL — John's trunks are
shared corridors — but it should shape WHICH corridor a run takes, not
license staircases.

Read first: trenches.ts (who records opened ground, and in what order),
steiner.ts `duelPrice` + `SHARED_COST`, wfc.ts `sharedCreditM` (credits
the DIG per shared cell — the model to mirror), freespace.ts offset-curve
corridors (`EDGE_FOLLOW_FACTOR`, `CURVE_NODE_SPACING_M` — the mechanism to
copy for trench corridors), open-tree.ts `routeOpen`.

## Acceptance Criteria

- **The open planner sees opened trenches.** Earlier runs' polylines reach
  the free space as corridors the way plot boundaries already do: nodes
  along each opened run, steps between consecutive ones discounted by an
  exported `TRENCH_FOLLOW_FACTOR` — set it from the real arithmetic
  (a shared meter saves `DIG_COST_PER_M` of digging on a meter that costs
  `1 + DIG_COST_PER_M` laid fresh, so document the factor as that ratio,
  not taste). Wire the polylines through `SupplyRouteOptions`/`routeOpen`
  from the same source trenches.ts already feeds `openGround` from —
  routing order unchanged.
- **Sharing credit capped.** In `pricedScore`, the shared-meters credit a
  network may claim is capped at the digging its FRESH meters would cost —
  a run can ride trenches to free, never to profit — with the cap named in
  the score-terms note. Exported constant, one test constructing a
  network that would previously profit.
- **Teeth:** on the crescent kidney lawn (all three stations planned in
  yard order) and the sample yard, every shipped lateral run's polyline
  has ZERO right-angle kink pairs within a meter (the
  route-in-the-open.test.ts helper, applied per station), and every
  lateral carries `routes` (planned in the open or constructed — the
  corridor-taut fallback ships nowhere on these yards).
- Trunk consolidation is observed, not decreed: the sample yard's
  laterals' trenched meters (passes.ts) fall against the T-026-02 state,
  pinned as a ≤ bound with the measured number in a comment.
- Determinism per seed; standard verification: `pnpm vitest
  --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm
  exec tsc --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
