---
id: T-021-02
story: S-021
title: lay-with-the-grain
type: task
status: done
priority: high
phase: done
depends_on: [T-021-01, T-019-02, T-020-02]
---

## Context

The field exists (T-021-01); make routing pay to fight it. Two levers: leg
costs during free-space routing (off-grain bearings cost more), and a
twist term in the score (turning degrees beyond what the grain itself
required). Splits then land where the trunk family meets the cross family
— clean, parallel, installable — without any hard rule saying so.

Read first: `grain.ts`, `freespace.ts` leg costing, `steiner.ts` refine
acceptance, `installerScore` and its constants, the wandering line
(T-020-02 — its tour legs also take the multiplier), strips' curved mode
(T-019-02 — contour rows already follow the grain by construction; must
not double-pay).

## Acceptance Criteria

- **Leg cost**: free-space leg cost becomes `euclideanM × (1 +
  GRAIN_WEIGHT × offGrainCost(legBearing, fieldAt(midpoint)))` with
  exported `GRAIN_WEIGHT = 0.35` — strong enough that a 45°-off shortcut
  loses to a slightly longer on-grain dogleg, weak enough that a keep-out
  detour still routes (document both bounds with the arithmetic in the
  comment). Long legs sample the field every ≤ 2 m and integrate, so a
  leg crossing a curving field pays honestly.
- **Twist term**: `installerScore` gains `TWIST_COST = 0.04` per degree of
  excess turning: total absolute turn over the taut polyline MINUS the
  turning the local grain itself does along that path (so contour rows
  and wandering lines through a curved field pay nothing for the curve,
  and a zigzag through a straight field pays every degree). Shares the
  field-sampling helper with the leg cost.
- **Fixture teeth**: on the kidney lawn and crescent supply — ≥ 80% of
  taut meters bear within ±15° of one of the two local grain directions;
  every tee's branch leaves within 15° of the grain direction
  perpendicular to its trunk's, except where `isDiggable` forces
  otherwise (network note names the forced ones); total turning degrees
  strictly below the GRAIN_WEIGHT=0 control (same seeds, control in
  test).
- Rectilinear yards: sample + madrona supply stays within the T-011-02
  tubing bound and `installerScore` ≤ control — the grain must never make
  a straight yard worse (its grain IS the axes).
- Wandering-line beds: tour legs take the multiplier (plant order may
  change); per-plant satisfaction stays 100%; zero-tee guarantee
  untouched.
- Determinism per seed; every network `validateNetwork` green; audits
  green; existing pinned meters repointed only where the twist/grain
  change moves them — criteria disputes per the Lisa flow.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.

## Operator decision (resolves the review block)

The reviewer's arithmetic is accepted in full: an on-grain dogleg is
`√(1+sin2θ)`× the direct leg while the multiplier only charges
`1 + w·sin²(2θ)`, and `√(1+s) < 1 + 0.35·s²` has no solution — the pinned
intent was wrong, not the implementation. The ruling principle going
forward: **the plan is minimally spanning. Alignment must never buy
meters.** Concretely:

- `GRAIN_WEIGHT` defaults to **0**. Keep the mechanism and its tests;
  put the reviewer's proof in the constant's comment (any effective
  weight must exceed √2 − 1 ≈ 0.4142, which is why none is used).
- **Declined by design**: do NOT add grain-aligned candidate vertices to
  `freespace.ts`. Their only purpose is to spend meters on alignment.
- The grain keeps three zero-meter jobs:
  1. **Tie-break**: among route candidates within 1% of equal cost,
     choose the one with the smaller integrated `offGrainCost` —
     deterministic, then the existing row-major tie order. Add one test:
     a constructed symmetric fixture with two exactly-equal routes picks
     the on-grain one.
  2. **The twist term stays as built** (its tests are green; excess
     turning is a real installer cost, unlike bearing).
  3. **Reporting**: bearings feed the T-023-02 findability report.
- Repointed teeth (replacing the ≥80% on-grain and turning-below-control
  criteria, which are withdrawn): at the weight-0 default the two red
  T-019-01 acceptance tests are green again unmodified; sample-yard
  supply `installerScore` ≤ the pre-ticket control (the 0.13% grain-era
  drift gone); madrona byte-identical; determinism per seed.
- The `relaxJunctions` fix (judging on meters, not cost) is right — keep.
- Everything else in the original criteria stands where it doesn't
  contradict the above.
