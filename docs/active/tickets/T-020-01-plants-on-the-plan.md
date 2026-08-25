---
id: T-020-01
story: S-020
title: plants-on-the-plan
type: task
status: done
priority: high
phase: done
depends_on: [T-019-01]
---

## Context

Beds are uniform area demand; real drip targets plants. Model plants as
point targets so routers can visit them and the analysis can meter them.
Extend `types.ts` deliberately — this is the contract everything else will
read.

Read first: `types.ts` (Plot/Hydrozone), `analysis.ts` (cone drip
deposition), `biomes.ts` (planting suggestions + spacing), fixtures,
`catalog.ts` emitter specs.

## Acceptance Criteria

- `types.ts`: `Plot` gains optional `plants: Plant[]` with `Plant = { at:
  Vec2; kind: PlantKind; flowLph: number }`; `PlantKind` covers at least
  shrub, tree, perennial, vegetable, groundcover. Documented in the same
  voice as the rest of the contract.
- **Demand model**: a bed with plants becomes point demand — each plant
  wants its `flowLph` × the regimen's runtime (liters/week at a point) —
  while plantless beds keep uniform area demand. `analysis.ts` deposits
  plant-mode water as the existing wetted cones AT the plant positions;
  zone stats report per-plant satisfaction ("14 of 15 plants fully
  watered") alongside mm/week; the ZoneCard copy stays kitchen-table
  plain.
- **Sources of plants**: the crescent bed and madrona's ornamental beds
  gain hand-placed plants in their fixtures (realistic spacing); the
  biome/planting layer's suggestions can generate plant points at its
  recommended spacing for a chosen bed (deterministic, seeded via
  `makeRng`) — UI wiring beyond what exists is NOT this ticket.
- **Rows meet plants**: where strips (straight or contour) serve a bed
  with known plants, emitter positions snap along the row to the nearest
  plant within half the emitter spacing (else keep uniform position);
  assert on a constructed row-with-plants fixture.
- Regression: all plantless yards byte-for-byte unchanged (sample, hilly
  fixtures untouched); existing suites green unmodified.
- `#lib` re-exports the new types.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
