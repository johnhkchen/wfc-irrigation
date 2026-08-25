---
id: T-015-03
story: S-015
title: pull-it-taut
type: task
status: done
priority: high
phase: done
depends_on: [T-014-02, T-014-03, T-015-01]
---

## Context

Routes solve on the 4-connected grid, so every diagonal is a staircase and
every curve is 90° jogs — then the BOM bills those rectilinear meters (a
diagonal run reads 41% long) and the renderer can only spline what the cells
say. Keep the grid contract exactly as is (cells, bands, `validateNetwork`
untouched) and fix it at materialization: pull each run's polyline taut —
the shortest path its corridor allows — then measure, price, and render THAT.
This is where the awkward 15–75° moments become honest: a 30° sweep in poly
is just a bend; a 75° turn in PVC is the nearest real fitting.

Read first: `materialize.ts`, `bends.ts` (`PIPE_BEND_POLICY`,
`minBendRadius`), `drip-path.ts` (spline rendering), `bom.ts` (lengths,
fittings), `wfc.ts` `installerScore` call sites (T-014-01/02).

## Acceptance Criteria

- Taut pass in `materialize`: for each run (junction-to-junction pipe
  segment), string-pull the cell-center polyline to the shortest polyline
  that (a) stays within the run's passable corridor — verified by sampling
  every ≤ cellM/2 against keep-outs and impassable cells — and (b) keeps its
  endpoints and junction order. Junction topology, cells, bands, and
  `validateNetwork` are untouched; the taut polyline is derived geometry on
  the materialized run. Deterministic.
- Bend classification on the taut polyline via `bends.ts`:
  - poly / feeder / tape: direction changes realized as sweeps at ≥ the
    class's `minBendRadius` are counted bends (bought: nothing), consistent
    with the existing policy; a required turn tighter than the min radius
    inserts the fitting the policy already prescribes.
  - **PVC: every turn snaps to the nearest real fitting angle — 22.5°, 45°,
    or 90° (or a two-fitting combo when closer) — and the BOM lists those
    fittings**; the polyline is adjusted to the snapped angles.
- Honest numbers: `bom.ts` lengths and `installerScore` tubing use taut
  Euclidean meters (`polylineLength`); each network's notes record the
  saving ("laid 31.9 m taut vs 38.0 m rectilinear"). The T-011-02
  `TUBING_BOUND` comparisons use taut meters on BOTH sides (ratio semantics
  unchanged).
- Rendering: `drip-path.ts` splines follow the taut polyline; on the
  crescent yard the run along the walkpath renders as sweeps that follow
  the path's curve, not staircases.
- Tests: a constructed two-terminal diagonal fixture (open ground) comes out
  ≤ 1.05× the straight-line distance; crescent-yard taut totals strictly
  below rectilinear totals with keep-outs still clean; the fence bed's
  header-and-strips runs (T-014-03) are unchanged by the pass (straight
  stays straight, meter-identical); sample-yard suite green with expected
  lengths repointed only where the ticket's own honesty change moves them —
  note any criteria disputes per the Lisa flow.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
