---
id: T-003-02
story: S-003
title: zoning-to-capacity
type: task
status: done
priority: high
phase: done
depends_on: [T-003-01]
---

## Context

A zone can draw more than the tap gives: the sample yard's front-lawn zone
draws ~70.9 Lpm against a 30 Lpm supply. The trade fix is valve stations —
split the zone into groups that take turns, each within capacity (Hunter
Step E: sum the flow, divide by capacity, **round UP** to whole stations, per
`docs/knowledge/irrigation-numbers.md` §"Sprinkler layout"). Read
`src/lib/irrigation/types.ts` (SprinklerHead carries `zoneId`, `at`,
`flowLpm`; DripNetwork carries emitter cells and `emitterLph`), then skim
`heads.ts` and `wfc.ts` output shapes. Program packing (T-003-03) and
electrical (T-003-04) both consume this module.

## Acceptance Criteria

- New file `src/lib/irrigation/stations.ts`, pure framework-free TS, exporting:
  - `Station`: `{ id: string; zoneId: string; headIds?: string[]; emitterCells?: Array<{ col: number; row: number }>; flowLpm: number }`
    — sprinkler stations carry `headIds`, drip stations carry `emitterCells`
    (every pipe cell of the network when the zone fits in one station).
  - `buildStations(sprinklers: SprinklerLayout[], dripNets: DripNetwork[], capacityLpm: number, seed?: number): Station[]`
    (seed default 1). Zone flow: Σ head `flowLpm` for a sprinkler layout;
    `emitterCount × emitterLph / 60` for a drip network.
- Station count per zone = `ceil(zoneFlowLpm / capacityLpm)` — exactly, never
  merged across zones (a station belongs to one zone; plots of different
  zones never share a station).
- Splitting is spatially contiguous: greedy nearest-neighbor clustering on
  head positions (drip: emitter-cell centers). Seed heads chosen via
  `makeRng(seed)` from `geometry.ts` — **no `Math.random`**; each cluster
  grows by absorbing its nearest unassigned head (Euclidean, ties by id)
  until its flow reaches `zoneFlow / count`, remainder to the last cluster.
  The how is guidance; the invariants below are the contract.
- Station ids `${zoneId}-s1`, `-s2`, … numbered by cluster centroid,
  ascending x then y (west-to-east reads naturally on the plan).
- `stations.test.ts` (vitest server project), building the sample yard via
  `buildPlan(sampleYard, sampleZones, { seed: 1 })` then
  `buildStations(..., 30)`:
  - Front-lawn zone `z-front` yields **exactly 3 stations**
    (≈70.9 Lpm ÷ 30 Lpm → ceil = 3); also assert the count equals
    `ceil(computed zone flow / 30)` so the test states the rule, not a magic
    number.
  - Every zone's station count equals `ceil(zoneFlow / 30)` against its
    runtime-computed flow; each drip zone (`z-bed`, `z-trees`) yields exactly
    1 station.
  - Every station `flowLpm ≤ 30 + 1e-6`.
  - Partition: for each zone, the union of its stations' `headIds` (or
    `emitterCells`) equals the zone's heads (or pipe cells) with no
    duplicates across stations.
  - Determinism: two calls with seed 7 return deeply equal results.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies.
