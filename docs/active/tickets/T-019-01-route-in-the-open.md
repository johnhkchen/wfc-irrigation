---
id: T-019-01
story: S-019
title: route-in-the-open
type: task
status: done
priority: high
phase: done
depends_on: [T-016-04]
---

## Context

Supply topology is chosen with rectilinear distances and the taut pass may
only smooth within each run's own corridor (`corridorOf(net.grid, cells,
yard)` — `materialize.ts:230`), so staircases soften but comb-tooth trees
survive. Plan the route in continuous space instead; rasterize back to
cells only to keep `validateNetwork`'s guarantees.

Read first: `taut.ts`, `steiner.ts` (greedy + `improveSteiner`),
`materialize.ts`, `bends.ts` (what each material may do at an angle),
`keep-out.ts` (`isDiggable` — the only oracle), T-016-01 portals,
T-016-02 `worstPathLossKPa`.

## Acceptance Criteria

- **Euclidean shortest paths**: export from a new `freespace.ts` a
  deterministic obstacle-aware Euclidean shortest-path between two points
  over diggable ground (implementer's choice: visibility graph over
  inflated obstacle corners, or grid search + taut against ALL open ground
  — not the run's own corridor). Clearance: paths keep ≥ half a trench
  width from un-diggable ground, sampled ≤ cellM/2.
- **Topology on true distances**: the Steiner build (greedy + refine) for
  supply networks measures candidate connections with the Euclidean
  free-space metric. Where three runs meet, relax the junction point
  toward the angle-balanced position (Weiszfeld-style iteration, fixed
  count, deterministic) so junctions sit at natural ~120° meets when open
  ground allows — a comb of teeth into a trunk collapses to sweeps.
- **Edge-following preference**: candidate corridors along offset curves of
  plot boundaries (bed edges, path edges, at trench offset) cost slightly
  less per meter (exported factor, suggest 0.9), because one clean trench
  beside a feature line is how installers dig — visible on the crescent
  yard as supply that follows the walkpath's curve instead of stepping
  around it.
- **Grid as validator only**: the continuous tree rasterizes to cells
  (supercover of each segment) to build the `DripNetwork` that
  `validateNetwork` checks — tree, bands, diggability all still enforced;
  the continuous polylines ride along (extending the T-015-03 mechanism)
  and are what materialize, BOM, `installerScore`, fittings (via
  `bends.ts` policy — poly sweeps free, PVC snapped to 22.5/45/90), and
  rendering consume.
- Tests: kidney-lawn supply — total taut meters ≤ 0.9× the grid-routed
  control (same terminals, control in test) and zero 90° fitting pairs
  closer than 1 m (the staircase signature, gone); a three-terminal open
  triangle fixture yields one junction within 5° of all-120° meeting;
  crescent-yard supply along the walkpath stays within one trench width of
  the path's offset curve for ≥ 70% of its length; every network still
  `validateNetwork` green; hydraulic audit green; determinism per seed;
  fence-bed header-and-strips unchanged (straight is already optimal).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
