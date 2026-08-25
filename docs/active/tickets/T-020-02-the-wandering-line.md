---
id: T-020-02
story: S-020
title: the-wandering-line
type: task
status: done
priority: high
phase: done
depends_on: [T-020-01]
---

## Context

For an ornamental bed the installer's layout is one continuous 13 mm line
from the valve, wandering plant to plant, a button dripper punched at each
— no tees, no elbows, the coil just curves. Tubing is the cheap thing;
fittings and cuts are the dear thing; a tour maximizes the former to spend
none of the latter. Build that router.

Read first: `freespace.ts` (T-019-01 Euclidean paths + raster-validate),
`bends.ts` (13 mm min bend radius), T-020-01 plant model, T-016-02/03
hydraulic machinery, `installerScore`.

## Acceptance Criteria

- Export `routeWanderingLine(input): DripNetwork | null` (module beside
  `strips.ts`): a deterministic tour of the zone's plants from its portal —
  nearest-neighbor construction then 2-opt passes to convergence (fixed
  iteration cap, exported), all legs measured by the free-space Euclidean
  metric (obstacle-aware, clearance rules from T-019-01), the polyline
  respecting the 13 mm bend radius (an infeasible tight visit becomes a
  short `feeder-6mm` spur off the line — the one exception, counted).
- Button drippers at plants: 1× or 2× per plant by `flowLph` vs. the
  dripper spec in `catalog.ts`; BOM lists drippers, not uniform emitters,
  for wandering-line zones.
- **Zero tees by default**: the shipped line has no tees or crosses; when
  `worstPathLossKPa` or max-run breaks the single line, the T-016-03
  ladder splits the tour into the fewest branches that pass (each split an
  earned tee, noted) — assert both behaviors with constructed fixtures
  (a passing 20-plant bed: 0 tees; an overlong one: exactly 1).
- Selection: plant-mode beds enter the best-of set (wandering line vs
  strips vs WFC) judged by `installerScore` on taut Euclidean meters —
  expected and asserted: the wandering line wins the crescent-bed-with-
  plants fixture and ornamental madrona beds; veg-style dense beds keep
  strips (assert one such control).
- Rasterizes to cells for `validateNetwork` (tree, bands, diggability) via
  the T-019-01 mechanism; per-plant satisfaction (T-020-01 analysis) is
  100% on shipped fixtures; hydraulic audit green; determinism per seed.
- Rendering: the line draws as one smooth curve through the bed (existing
  spline path), drippers as the planting layer's dot glyphs; legend names
  it "drip line, drippers at plants".
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
