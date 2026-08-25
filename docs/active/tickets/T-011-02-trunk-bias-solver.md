---
id: T-011-02
story: S-011
title: trunk-bias-solver
type: task
status: done
priority: high
phase: done
depends_on: [T-011-01]
---

## Context

The WFC solver's samples wander because nothing rewards sharing: each branch
finds its own way home. With the Steiner baseline (T-011-01) as the yardstick,
teach the sampler to build trunks — and hold it to a bound.

Read first: `steiner.ts`, `wfc.ts` (weights, `scoreNetwork`, sampling loop,
`perCellWeight`).

## Acceptance Criteria

- **Trunk bias**: before sampling, compute the Steiner baseline for the input;
  cells on its tree get a per-cell weight boost (×3, exported constant) via
  the existing `perCellWeight` mechanism (compose, don't overwrite, with slope
  shaping). The WFC still explores — the boost shapes, hard rules unchanged,
  `validateNetwork` untouched.
- **Parallel-run penalty**: `scoreNetwork` gains a term: for each pair of
  laterally adjacent cells that are BOTH pipe but NOT connected to each other
  (parallel runs sharing a corridor wall), +0.6 per pair (exported constant).
  Document why: an installer pulls one trunk, not two side-by-side lines.
- **Adaptive sampling**: keep collecting samples (up to `maxAttempts`) until
  best tubing ≤ 1.25 × Steiner baseline tubing or the budget runs out; the
  bound, samples used, and final ratio go in `notes`. If the budget exhausts
  above the bound, return the better of (best WFC sample, Steiner baseline) —
  the plan never ships a network worse than the deterministic router's.
- Tests: sample-yard drip zones and all sprinkler stations end within the
  1.25× bound (assert per network); the parallel-run pair count on the fence
  bed supply run strictly decreases vs. a no-penalty control solve (same
  seed); determinism per seed preserved; existing suite untouched and green.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
