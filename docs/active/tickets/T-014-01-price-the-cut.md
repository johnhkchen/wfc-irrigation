---
id: T-014-01
story: S-014
title: price-the-cut
type: task
status: done
priority: high
phase: done
depends_on: [T-013-02]
---

## Context

`scoreNetwork` prices a tee at 1.5 and an elbow at 1.5 — meters-equivalent.
Real install cost: a tee is a cut, a barb fitting, two clamps, minutes of
work; an installer would lay 8+ extra meters of tape before choosing one.
Crosses are worse. Branching is therefore far too cheap, and every selector
downstream inherits the bias. Reprice complexity and make every selection
path choose by the installer's cost, not the surveyor's.

Read first: `wfc.ts` (`scoreNetwork`, the best-of-samples selection, the
T-011-02 bound machinery), `steiner.ts` (`improveSteiner` acceptance,
`compareRouters`), the T-013-02 call sites in `plan.ts`/`laterals.ts`.

## Acceptance Criteria

- Export `installerScore(net: DripNetwork, grid): number` (same module as
  `scoreNetwork`), with exported constants and a doc comment justifying each
  in installer terms:
  - `TEE_COST = 8`, `CROSS_COST = 20`, `ELBOW_COST = 2.5` — meters of tubing
    an installer would rather lay than cut in that fitting.
  - Keep the kink-pair (2) and parallel-run (`PARALLEL_RUN_PENALTY`) terms.
  - `DEPTH_WEIGHT = 0.05` × the deepest band — a tiebreak-scale nudge toward
    shallower trees, small enough to never beat a junction saved.
- Every selection path selects by `installerScore`: WFC best-of-samples,
  `improveSteiner`'s accept-iff-better, `compareRouters`, and the T-013-02
  supply-vs-control comparisons. The T-011-02 `TUBING_BOUND` stays a bound on
  tubing (safety rail) — selection *within* the bound is by installer score.
  `scoreNetwork` remains exported for the tests that pin its terms.
- Fixture with teeth (construct in test): a bed-shaped region where a
  many-tooth comb minimizes tubing but a 3-strip layout has ≥10% more tubing
  and far fewer tees — assert the 3-strip network has the LOWER
  `installerScore`, and that the WFC solve on that fixture ships a network
  with strictly fewer tees than a `scoreNetwork`-selected control (same
  seeds).
- Sample yard: total junction count (tees + crosses) across all networks
  strictly decreases vs. the pre-change control (same seeds, control in
  test); every network still passes `validateNetwork`; hydraulic audit still
  green.
- Existing tests that pin exact `scoreNetwork` values stay untouched; tests
  that pinned *selection outcomes* may repoint — note any criteria disputes
  per the Lisa flow.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
