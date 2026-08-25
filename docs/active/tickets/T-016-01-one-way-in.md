---
id: T-016-01
story: S-016
title: one-way-in
type: task
status: done
priority: high
phase: done
depends_on: [T-015-03]
---

## Context

Supply still enters the same area by redundant paths — the current render
shows two and three near-parallel runs crossing into one lawn region where
an installer would bring one pipe in and branch inside. Cross-network trench
sharing (T-011-03) helps strangers share; this is about ONE network being
disciplined with itself.

Read first: `laterals.ts` (`routeLaterals`, `buildLateralInput`),
`steiner.ts` (the router the supply path uses since T-013-02), the taut
geometry from T-015-03, zone boundary rings in `types.ts`.

## Acceptance Criteria

- **Portal choice**: before routing a zone's supply, pick ONE portal — the
  boundary cell minimizing (distance from the zone's valve/manifold) +
  (resulting worst in-zone path length, cells) — deterministic tie-break by
  row-major index. All supply for that zone crosses its boundary at that
  portal only.
- **Enforced, not hoped**: a test walks every zone's supply network and
  counts boundary crossings — exactly 1 per zone, unless the network's
  `notes` carries an explicit hydraulic justification for a second portal
  (T-016-03 may add one later; today the count is 1).
- **Self-parallel cleanup**: within one network, two taut runs may not lie
  within 1 cell of each other for more than 3 consecutive meters unless they
  are the two sides of the same tee — assert on the sample yard's back lawn
  and fence-bed supply (the worst offenders in the current render), same
  seeds as the pinned tests.
- Tubing, fitting count, and `installerScore` for every reworked network
  come out ≤ the pre-change control (same seeds, control in test) — one
  portal should never cost more than three.
- `validateNetwork` green everywhere; hydraulic audit still passes;
  madrona + crescent smoke tests route.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
