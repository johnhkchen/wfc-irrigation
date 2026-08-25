---
id: T-013-02
story: S-013
title: deterministic-supply
type: task
status: done
priority: high
phase: done
depends_on: [T-013-01, T-011-03]
---

## Context

Supply runs (mainline, station laterals, drip supply spines) have fixed
terminals — sampling toward a baseline is indirection when we can just take
the best known path. Make refined Steiner the primary router for supply
networks; the WFC solver keeps what it is genuinely for: laying dense emitter
fields inside beds. This re-points where T-011-02's bound machinery is used —
read that ticket's landed code before touching the call sites.

Read first: `plan.ts` (`buildPlan` routing call sites), `laterals.ts`
(`routeLaterals` ordering from T-011-03), `steiner.ts`, `materialize.ts`
(rendered geometry), `bom.ts` trench accounting.

## Acceptance Criteria

- **Deterministic-first**: every supply network in `buildPlan` routes as
  `improveSteiner(routeSteiner(input), input)`. `solveDrip` (with its
  T-011-02 bound) remains the router for in-bed emitter fields (fence bed,
  raised beds, any zone whose emitters form the field rather than sit at
  heads). Each network's `notes` names its router and tubing; supply networks
  also record the WFC comparison ratio via `compareRouters` (info only — no
  sampling on the shipping path).
- **Sharing composes into costs**: T-011-03's routing order (mainline first,
  then stations by descending flow, then drip) is preserved, and its
  prefer-opened-ground rule is expressed in the Dijkstra costs: entering a
  cell within one cell of an already-routed network costs `SHARED_COST`
  (exported integer constant < `ADJACENT_COST`, suggest 6). The T-011-03
  sample-yard test (≥15% trench reduction vs. the no-sharing control, sharing
  named in the BOM) must still pass with the deterministic router primary.
- **No stubs, no loops**: a test walks the materialized plan geometry and
  asserts every pipe run's free end terminates at the tap, a valve box, a
  sprinkler head, or a bed inlet — no dead-end segments, no closed loops.
  (The current plan renders orphan dashed stubs; this pins their absence.)
- **Strictly shorter**: sample-yard total supply tubing is strictly less than
  a control run routed WFC-primary (same seeds, control computed in the
  test). Madrona-yard smoke: routes, audit passes, keep-outs respected.
- Every network still passes `validateNetwork`; the hydraulic audit criteria
  from T-009-02 still hold; determinism: two `buildPlan` calls on the same
  input produce identical supply networks.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
