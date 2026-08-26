---
id: T-026-01
story: S-026
title: settle-the-new-ground
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

The working tree carries a session of operator-built changes, unsealed and
38 tests red. The CODE is the decided state — this ticket updates the TESTS
to pin it, and touches engine code only where a criterion below names a
bug. Read the diff first: `git diff` against HEAD plus the untracked test
edits. The pieces, and where they live:

- Junctions settle on the installer's bill, not the Fermat point
  (open-tree.ts `junctionCost`, `relaxJunctions`); pass-through junction
  debris collapses; `plannedRun` (taut.ts) chains multi-leg runs and drops
  hairpin stubs.
- The open-vs-grid duel is judged by pass-aware `installerScore`
  (steiner.ts `duelPrice`); the seeded WFC comparison note is pinned to
  seed 1.
- Wandering tours pay `TWIST_COST` per degree at each stop
  (wandering.ts `wanderingTour` with `points`).
- Drip is LOW-PRESSURE end to end and may cross narrow hardscape ON GRADE:
  keep-out.ts `isLayable` / `layableMask` / `SURFACE_CROSS_REACH_M = 2`,
  `DripInput.surfaceCross`, freespace `crossable` rings, laying.ts
  hardscape → `surface`, islands `offIsland` ignoring no-island slab
  points. The kit (network source) still stands in dirt.
- The overland drip tier (hose.ts `'no-tap-overland'`,
  `OVERLAND_DRIP_MAX_M = 30`) and its tests — already green.

## Operator decisions (pin these, do not relitigate)

1. **Straight beats curve-hugging.** The crescent mainline no longer hugs
   the walk's offset curve — under honest pass/twist pricing a straighter
   pull won. Rewrite `route-in-the-open.test.ts > supply beside the
   crescent yard's walk` to hold what now matters: the shipped run's
   `installerScore` ≤ the curve-hugging control's, and no kink pairs.
2. **Drip on layable ground, not diggable ground.** Every "stays on ground
   that may be dug" assertion over a DRIP network (deterministic-supply,
   steiner.test, straight-through) becomes `isLayable(p, yard, true)`.
   Pressurized runs keep `isDiggable` exactly as they were.
3. **Remote boxes must still pay somewhere.** The sample-yard tee-in
   choices flipped to the headworks because near-slab meters stopped being
   sleeved. Re-pin the tap-in/manifold/tap/deterministic-supply tests to
   the new outcomes — AND add one constructed fixture to tap-in.test.ts
   where a drip zone sits ≥ 25 m from the headworks along the mainline
   with no hardscape shortcut, asserting it still earns a remote box with
   the arithmetic in its note. If no such fixture can win a box, that is a
   criteria dispute, not a softer assertion.

## Acceptance Criteria

- `pnpm vitest --project=server --run` fully green, no test deleted, no
  `.skip`. Digest pins in grain.test.ts re-pinned once, at the end.
- laying.test.ts pins the NEW context table: low-pressure inside hardscape
  = `surface`; lawn = `sleeve`; pressurized unchanged.
- The three decisions above are carried out as written; every re-pinned
  number gets a one-line comment saying which session change moved it.
- `zz-spurs.test.ts`, `zz-wiggle.test.ts`, `zz-notes.test.ts` and
  `zz-scratch.test.ts` are session scratch — delete them.
- Standard verification: `pnpm exec svelte-kit sync && pnpm exec tsc
  --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
