---
id: T-021-01
story: S-021
title: find-the-grain
type: task
status: done
priority: high
phase: done
depends_on: [T-019-01]
---

## Context

Before pipe can follow the grain, the grain must exist. Per region it is
the principal-axis pair of the boundary: for a straight-edged plot, the
eigenvectors of the edge-direction covariance; along a curved boundary, the
local tangent and its normal, blended smoothly into the interior.

Read first: `geometry.ts` (rings, `signedDepth`, `longestEdgeAngleDeg` —
the single-angle ancestor of this), `types.ts` `GridSpec`, the T-019-01
free-space module it will feed.

## Acceptance Criteria

- New pure module `grain.ts` exporting:
  - `principalBearingDeg(ring): number` — the dominant axis in [0, 90):
    build the 2×2 covariance of unit edge directions weighted by edge
    length using DOUBLED angles (so θ and θ+180 agree and θ vs θ+90
    resolve correctly), take the leading eigenvector, halve the angle
    back. Document the doubled-angle trick in the comment.
  - `grainField(ring, grid): Float32Array` — per cell, the local bearing
    in [0, 90): near the boundary (within 2 cells) the boundary tangent
    folded to [0, 90); the interior blended by inverse-distance from the
    nearest boundary samples, smoothed (fixed small kernel, fixed passes)
    so the field varies continuously; conventions: degrees, y-down,
    clockwise-from-+x as everywhere.
  - `offGrainCost(bearingDeg, fieldDeg): number` = `sin²(2Δ)` where Δ is
    the acute angle between them — 0 along either principal direction,
    1 at 45°. Exported so routing and tests share one definition.
- Tests on shapes whose grain is known: an axis-aligned rectangle → field
  ≈ its long axis everywhere (±2°); a rectangle rotated 30° → ≈ 30°
  everywhere; the crescent-bed ring → sampled field within ±10° of the
  local boundary tangent along the bed's spine; an L-shape → each arm gets
  its own axis with a continuous seam (no cell jumps > 45° from all
  neighbors).
- Determinism: identical output across runs; no rng, no time.
- Cost: field computation for the largest fixture under a profiler span
  ("find the grain") — wired into `buildPlan`'s span tree but NOT yet used
  by routing (that is T-021-02); no behavior change to any plan (assert
  byte-for-byte on all fixtures).
- `#lib` re-exports.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
