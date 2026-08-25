---
id: T-013-01
story: S-013
title: refine-the-router
type: task
status: done
priority: high
phase: done
depends_on: [T-011-01]
---

## Context

`routeSteiner` (T-011-01) is a greedy terminal-to-tree heuristic: good, but
greedy insertion order can leave 5–15% of tubing on the table. Add a
deterministic refinement pass that closes most of that gap, with fixtures
where the true optimum is provable by hand.

Read first: `steiner.ts` (the whole file — the Dijkstra fan-out and cost
constants are reused), `wfc.ts` `scoreNetwork`, `validateNetwork` in
`validate.ts`.

## Acceptance Criteria

- Export `improveSteiner(net: DripNetwork, input: DripInput): DripNetwork`
  from `steiner.ts`. The pass, deterministic and rng-free:
  - **Delete-and-reroute sweeps**: for each terminal in a fixed order, remove
    its private branch (the path from the terminal back to the nearest cell of
    degree ≥ 3 or the source), re-route it against the remaining tree with the
    same multi-source Dijkstra, keep the result iff strictly shorter (tie →
    keep the original). Sweep until a full pass changes nothing.
  - **Order duel**: `routeSteiner` currently inserts nearest-first; also build
    the farthest-first tree, refine both, return the one with less tubing
    (tie → nearest-first).
- Invariants, all tested:
  - Output passes `validateNetwork`; bands stay tree depth; `maxBands`
    respected (a refinement that would exceed it is rejected like any
    non-improvement).
  - `improveSteiner` tubing ≤ its input's tubing, always; idempotent (running
    it twice returns the same network byte-for-byte); same input → same
    output.
- Optimality pins (construct these fixtures in the test, obstacle-free):
  - Uniform lattice of N terminals at spacing s with the source on a lattice
    corner: any tree needs ≥ (N−1)·s of tubing and the comb achieves it, so
    refined tubing must EQUAL (N−1)·s. Assert exact meters for a 3×3 and a
    5×2 lattice.
  - At least one constructed fixture where `improveSteiner` returns strictly
    less tubing than raw `routeSteiner` (a cross/spread arrangement that
    punishes greedy insertion order works) — proving the pass has teeth.
- `compareRouters` uses the refined result as the baseline; the T-011-02
  bound machinery picks up the tighter yardstick with no interface change.
- Sample-yard regression: for every zone, refined tubing ≤ the greedy tubing
  the T-011-01 tests pinned; note in each network's `notes` when refinement
  saved meters ("refined: 41.2 m → 38.6 m").
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
