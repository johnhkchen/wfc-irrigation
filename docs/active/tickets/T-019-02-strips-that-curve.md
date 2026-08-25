---
id: T-019-02
story: S-019
title: strips-that-curve
type: task
status: done
priority: high
phase: done
depends_on: [T-019-01, T-014-03]
---

## Context

Header-and-strips (T-014-03) lays straight rows per rectangular segment —
right for the fence bed, wrong for a crescent: its render shows comb teeth
clipped to an arc. Dripline in a curved bed is laid the way the bed curves:
concentric rows offset inward from the boundary, the header crossing them
once. Flexible dripline does this with zero fittings — the curve is free.

Read first: `strips.ts` (T-014-03), `geometry.ts` (`signedDepth` — depth
from the boundary is exactly the offset-curve field), `tape.ts` row
spacing, `bends.ts` (poly/tape curve limits), T-019-01's rasterize-and-
validate mechanism.

## Acceptance Criteria

- `routeHeaderStrips` learns a curved mode, chosen when a bed's boundary
  curvature makes straight rows a poor fit (decision rule: straight-mode
  rows would leave > 15% of the bed's demand cells farther than the wetted
  radius from any row — exported threshold): rows become **level sets of
  `signedDepth`** at row-spacing intervals (marching-squares-style contour
  extraction at ≤ 0.4 m sampling, deterministic) — for a crescent,
  concentric arcs; emitters spaced along each row's ARC length; every row
  curve respects the tape/poly minimum bend radius from `bends.ts`
  (contours tighter than the radius are trimmed to the deepest legal
  offset and noted).
- **Header crosses once**: one header from the zone's portal (its
  control-zone kit, T-016-04) crossing the rows roughly perpendicular
  along the shortest connecting path, one tee per row, no fittings
  anywhere mid-row (curves are free in tape/poly — document this next to
  the `bends.ts` policy).
- Straight mode remains byte-for-byte for the fence bed and raised beds
  (regression gate); mode choice lands in the network's `notes` ("curved
  bed: 4 contour rows").
- Candidate selection unchanged: curved strips enter the best-of set with
  WFC and Steiner, judged by `installerScore` on taut Euclidean meters.
- Crescent-bed tests: shipped network is contour rows (assert every row
  point's `signedDepth` within ±0.15 m of its row's nominal offset); tee
  count == row count; zero elbows/fittings mid-row; coverage: every demand
  cell within the wetted radius of some row; emitter count and weekly
  liters within 10% of the bed's straight-mode control (coverage parity,
  fewer fittings); `validateNetwork` green via the T-019-01 raster.
- Kidney-lawn smoke: unaffected (it's spray, not strips). Madrona + sample
  yards: no network changes at all (assert).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
