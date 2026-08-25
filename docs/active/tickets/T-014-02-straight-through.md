---
id: T-014-02
story: S-014
title: straight-through
type: task
status: done
priority: high
phase: done
depends_on: [T-014-01]
---

## Context

The router's Dijkstra prices cells, not turns: a path that jogs
stair-stepping across the yard costs the same as one that runs straight.
Installers pull straight runs — every direction change is a bend stake, a
fitting, or a fight with the tubing coil. Make the deterministic router
direction-aware so long unbroken runs fall out of the search itself.

Read first: `steiner.ts` (the multi-source Dijkstra in `routeSteiner`, the
delete-and-reroute in `improveSteiner`), `wfc.ts` `installerScore`
(T-014-01).

## Acceptance Criteria

- The Dijkstra searches over (cell, incoming direction) states: continuing
  straight through a cell costs the normal cell cost; changing direction
  adds `TURN_COST` (exported integer constant, suggest 15 — a turn ≈ 1.5
  open cells, matching `ELBOW_COST`'s scale against `OPEN_COST = 10`).
  Determinism preserved: integer costs, fixed tie order, two runs
  byte-for-byte identical.
- `improveSteiner` accepts a re-route iff it improves `installerScore`
  (not raw tubing), so the refinement pass stops trading one long run for
  two short jogs. Idempotence and the T-013-01 lattice-optimality pins still
  hold (on those fixtures the comb is still optimal by installer score).
- Tests: sample-yard supply networks' total elbow count strictly decreases
  vs. a `TURN_COST = 0` control (same inputs, control in test); no supply
  network gains tubing beyond the T-011-02 `TUBING_BOUND` ratio recorded in
  its notes; every network `validateNetwork` green; madrona-yard smoke
  routes with keep-outs respected.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
