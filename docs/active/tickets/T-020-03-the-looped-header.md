---
id: T-020-03
story: S-020
title: the-looped-header
type: task
status: done
priority: medium
phase: done
depends_on: [T-019-02]
---

## Context

The reference bed manifolds close the ladder: a header at BOTH ends of the
rows, so every row feeds from both sides — worst-path loss drops the same
way center-feeding drops it (half length, half flow per side), at the cost
of a return header's tubing and elbows. Sometimes that trade wins,
sometimes not; let the hydraulics decide, per bed.

Read first: `strips.ts` (straight + curved modes), T-016-02
(`worstPathLossKPa`, `PRESSURE_PENALTY`), `bom.ts`, `validateNetwork`'s
tree requirement.

## Acceptance Criteria

- `routeHeaderStrips` gains a looped variant: a return header joining the
  far ends of all rows (following the boundary offset in curved mode).
  Loops break the tree contract — so model it as the tree the validator
  accepts plus a marked `closureSegments` list on the network (typed in
  `types.ts` deliberately): the return header's segments, included in BOM
  meters/fittings and rendering, excluded from the band walk. Document the
  hydraulic approximation next to `worstPathLossKPa`: a looped row is
  priced as fed from both ends (half length, half flow per side) — cite
  the same friction table the audit uses.
- **Chosen only when earned**: the looped candidate enters the best-of set
  and wins only when `installerScore` (pressure term included) says so.
  Constructed fixtures assert both outcomes: a long-row bed where the loop
  wins (spread drops ≥ 40%, note records "looped header: spread 31→17
  kPa") and a short-row bed where the open ladder stays.
- Fence bed and crescent bed re-evaluate; whichever wins, the pinned tests
  update with the pressure numbers in the assertion (not just counts), and
  the T-016-04 step-down rule still holds (the loop lives entirely below
  the zone's kit).
- BOM: return header meters, elbows, and the two closing fittings counted;
  trench sharing (T-011-03) applies to the return run like any other.
- Determinism; audits green on all fixtures; `validateNetwork` untouched
  and green (closure segments never enter its walk).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
