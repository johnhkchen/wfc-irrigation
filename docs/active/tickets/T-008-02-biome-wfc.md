---
id: T-008-02
story: S-008
title: biome-wfc
type: task
status: done
priority: medium
phase: done
depends_on: [T-008-01]
---

## Context

Second half of the biomes loop: wave-function-collapse turns the per-cell
suitability field (T-008-01) into a coherent planting mosaic — clustered,
buffered, no confetti. Same discipline as the drip solver: seeded rng only,
restart on contradiction, deterministic per seed.

Read first: `src/lib/irrigation/biomes.ts` (`SuitabilityField`,
`PlantingClass` order), `src/lib/irrigation/wfc.ts` (house WFC style:
min-entropy pick, seeded restarts — the drip solver is the reference, but do
NOT modify it), and `src/lib/irrigation/geometry.ts` (`makeRng` — the only
randomness allowed; `Math.random` is banned repo-wide).

## Acceptance Criteria

- `src/lib/irrigation/biomes.ts` extended (same module, part 2) with:
  - `BiomeMosaic`: `{ grid: GridSpec; cells: Int8Array }` — row-major, the
    index of the cell's `PlantingClass` in the exported class order, `-1`
    outside the plantable mask (cells whose suitability row is all zero).
  - `ADJACENCY`: symmetric 7×7 pair-weight matrix, exported so tests read
    it. Encode: like-with-like ≥ 1 on the diagonal; vegetables↔vegetables
    and vegetables↔perennials boosted (weight 2); succulents↔vegetables and
    succulents↔lawn are HARD ZERO (forbidden — a `perennials` or `natives`
    cell must buffer them); everything else weight 1. Document each
    non-default pair with a one-line reason.
  - `collapseBiomes(field: SuitabilityField, seed: number) → BiomeMosaic`.
- Solver rules:
  - Domain per cell = classes with suitability weight > 0; cells with empty
    domains stay `-1` and are excluded from adjacency checks.
  - Min-entropy collapse: repeatedly pick the undecided cell with lowest
    Shannon entropy over its weighted domain (ties broken deterministically
    by cell index), sample a class by weight (suitability × neighbor
    adjacency weights) with `makeRng(seed)`, propagate: neighbors drop
    classes whose pair weight with the placed class is 0.
  - Contradiction (a cell's domain empties) → full restart with the next
    derived seed; cap **50** restarts, then throw an `Error` naming the cap.
  - Post-pass: any 4-connected patch smaller than **4 cells** merges into
    its dominant (most-bordering) neighbor class, skipping merges that would
    create a forbidden (zero-weight) adjacency; repeat until stable.
- Deterministic per seed: no `Math.random`, no iteration-order dependence on
  anything but the inputs.
- `biomes.test.ts` extended (same vitest server file/project):
  - Every plantable cell (non-empty suitability row) gets a class that had
    weight > 0 in its own domain; every masked cell stays `-1`.
  - No forbidden adjacency anywhere in the output (scan all 4-neighbor
    pairs against the zero entries of `ADJACENCY`).
  - Same seed twice → identical `cells`; two different seeds on a roomy
    field → at least one differing cell.
  - Patch-size floor: after the post-pass, every 4-connected same-class
    patch has ≥ 4 cells, except where its entire connected plantable region
    is smaller than 4.
  - ≥ 8 new assertions.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files (in particular not
  `wfc.ts`) except (optionally) re-exports from `src/lib/index.ts`.
