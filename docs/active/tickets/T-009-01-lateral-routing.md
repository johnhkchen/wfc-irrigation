---
id: T-009-01
story: S-009
title: lateral-routing
type: task
status: done
priority: high
phase: done
depends_on: [T-001-02, T-003-02, T-010-01]
---

## Context

Sprinkler heads are placed but nothing feeds them — the key missing layout
help. Route each station's lateral network with the SAME banded-WFC solver
that lays drip: source = the station's valve takeoff, must-reach cells = every
head of the station, passable = diggable ground (`isDiggable`, T-010-01).
Connectivity, tree topology, and turn pricing all come free from the existing
machinery; do not fork the solver.

Read first: `wfc.ts` (DripInput, solveDrip, scoreNetwork, validateNetwork),
`stations.ts`, `heads.ts` (head positions), `components.ts` pipe classes,
`materialize.ts`.

## Acceptance Criteria

- New `src/lib/irrigation/laterals.ts`:
  `buildLateralInput(station, yard, opts?): DripInput` — grid at 0.5 m
  cells; emitters = the cell containing each head (snap; two heads in one
  cell is fine); source = the station's valve cell (manifold near the tap
  until T-009-02 refines placement); maxBands from a 90 m lateral run cap;
  passable via `isDiggable`.
  `routeLaterals(stations, yard): LateralNetwork[]` — solveDrip per station,
  null-solves reported as plain-voice notes, never silently dropped.
- Materialization maps lateral networks to pipe class `lateral-19mm`
  (add it to `components.ts`: 19 mm poly, C=140, Hunter chart cap 49 Lpm
  (13 GPM) per irrigation-numbers.md) with heads as terminal devices; bend
  rules apply (poly sweeps lone turns).
- Every station's heads reached: `validateNetwork` green per network in
  tests; heads-as-emitter-cells asserted 1:1.
- Sample yard: all 6 sprinkler stations route successfully in < 10 s total
  (test with timeout 60_000); with a keep-out ring dropped over the front
  walk, routes go around and still validate.
- `buildPlan` carries lateral networks on the plan object; analysis untouched
  (laterals carry no emitters).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
