---
id: T-014-03
story: S-014
title: header-and-strips
type: task
status: done
priority: high
phase: done
depends_on: [T-014-01]
---

## Context

Every real drip bed is laid the same way: a header (supply manifold) along
the edge nearest the valve, and long parallel strips of tape or dripline
teeing off it down the bed's long axis — one tee per strip, no fittings
mid-strip. The WFC solver will never stumble into that pattern reliably;
generate it directly and let it compete. The fence bed should ship as 3
strips.

Read first: `tape.ts` (row spacing / run-length rules from T-005-02),
`wfc.ts` (`DripInput`, `installerScore`, the in-bed solve call site in
`plan.ts`), `validateNetwork`.

## Acceptance Criteria

- Export `routeHeaderStrips(input: DripInput): DripNetwork | null` (new
  module `strips.ts` or inside `steiner.ts` — implementer's call, pure and
  rng-free): decompose the zone's cells into rectangular segments, run the
  header along the supply-entry edge of each segment, lay strips down each
  segment's long axis at the wetted-row spacing `tape.ts` already computes,
  connect each strip to the header with exactly one tee. Strips carry the
  zone's emitters at their existing spacing. Null on the same refusals as
  the other routers (unreachable, over `maxBands`).
- Deterministic; output passes `validateNetwork`; bands are tree depth;
  works on L-shaped beds (each rectangular segment gets its own strip
  direction, joined once at the corner).
- Selection: in-bed drip zones now solve as best-of-three by
  `installerScore` — header-and-strips, WFC (`solveDrip`), refined Steiner —
  winner ships, each network's `notes` naming the candidates and scores.
- Fence-bed tests: the shipped network has exactly 3 strips; its tee count
  is exactly the strip count per rectangular segment (plus at most one
  corner joint for the L); zero elbows mid-strip; the T-005-03 chain stays
  green unmodified (>100 emitters, >500 L/week, heatmap painted, stations
  carry the flow).
- Raised-bed smoke: the tape layout from T-005-02 is consistent with the
  strips (same row count); madrona-yard beds route without regression.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
