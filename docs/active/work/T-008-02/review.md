# T-008-02 — biome-wfc

## What changed

- **`src/lib/irrigation/biomes.ts`** (extended, part 2 of the same module):
  - `BiomeMosaic` — `{ grid, cells: Int8Array }`, row-major, the index of the
    cell's `PlantingClass` in `PLANTING_CLASSES`, `-1` where the suitability
    row is all zero.
  - `ADJACENCY` — symmetric 7×7 pair-weight matrix, built once by a small
    private `buildAdjacency()` so the four non-default pairs are named rather
    than counted out in a literal. Diagonal 1 (like-with-like, ≥ 1 as asked);
    `vegetables×vegetables` and `vegetables×perennials` boosted to 2;
    `succulents×vegetables` and `succulents×lawn` hard zero; everything else 1.
    Each non-default pair carries a one-line reason in the doc comment.
  - `MAX_COLLAPSE_RESTARTS = 50`, `MIN_PATCH_CELLS = 4` — exported so the
    tests read the numbers instead of restating them.
  - `collapseBiomes(field, seed)` — observe/propagate WFC: domain = classes
    with suitability > 0; observe the undecided plantable cell with the lowest
    Shannon entropy over its weighted domain, ties by ascending cell index;
    sample by suitability × the adjacency weights against already-settled
    4-neighbors, drawn from `makeRng`; propagate by dropping zero-weight
    classes from undecided neighbors. An emptied domain restarts the whole
    attempt from the next derived seed (`seed + attempt * 0x9e3779b1`), capped
    at 50, then `throw new Error(... 50 restarts ...)`.
  - `mergeSmallPatches` (private post-pass) — every 4-connected same-class
    patch under 4 cells folds into its most-bordering class, repeating until
    nothing moves.
- **`src/lib/irrigation/biomes.test.ts`** (extended, same file/project) — 15
  new tests, ~60 new assertions, in `describe('ADJACENCY')` and
  `describe('collapseBiomes')`.
- **`src/lib/index.ts`** — the optional re-exports the ticket allows:
  `collapseBiomes`, `BiomeMosaic`, `ADJACENCY`, `MAX_COLLAPSE_RESTARTS`,
  `MIN_PATCH_CELLS`.

No other files touched. `wfc.ts` is untouched. No new npm dependencies.

## How it is tested

`pnpm vitest --project=server --run` — **286 passed / 286**, whole suite.

The mosaic tests build a `SuitabilityField` by hand (`gradientField`) rather
than driving the soil clock, so the input is held still. Moisture runs dry
(west) to wet (east) with a small row-wise wobble; each cell admits three to
five classes, which deliberately puts succulent ground within a cell or two of
lawn/vegetable ground — the case the buffer rule has to catch. Six cells are
masked to all-zero rows.

Covering the acceptance criteria:

- Domain respect — every plantable cell's class had weight > 0 in its own row,
  and the planted count equals `cols*rows - masked`.
- Mask — the six masked cells are `-1`, and exactly six cells are `-1`.
- Forbidden adjacency — all 4-neighbor pairs scanned against the zeros of
  `ADJACENCY`, on the main mosaic and again across five more seeds.
- Determinism — same seed twice gives an identical `cells`; seed 12345 vs 9876
  on the 14×12 field differ.
- Patch floor — every 4-connected same-class patch has ≥ 4 cells (the test
  carries the "unless its whole plantable region is smaller than 4" escape
  hatch, but on this field no region is that small, and the across-seeds test
  asserts the floor unconditionally).
- Matrix shape — 7×7, symmetric, diagonal ≥ 1, and the set of zero pairs is
  exactly `{succulents|lawn, succulents|vegetables}` — so a future zero added
  by accident fails the test rather than passing quietly.
- Edge cases — an entirely unplantable field returns all `-1`; a single-option
  field plants that option everywhere; a three-cell field engineered to be
  unsatisfiable (forced succulents / vegetables / lawn in a row) throws with
  the cap in the message.

Typecheck: `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no
error in `biomes.ts`, `biomes.test.ts`, or `index.ts`. The remaining output is
the pre-existing scaffold noise CLAUDE.md documents (generated `.svelte-kit`
nodes, `hooks.server.ts`, the better-auth/drizzle demo).

Formatting: `prettier --check` clean on all three files (tabs).

## What still concerns me

1. **Propagation is one step deep, by design.** The ticket specifies
   "neighbors drop classes whose pair weight with the placed class is 0" and
   that is what the solver does — no transitive arc consistency. Because the
   only constraint is between a *settled* cell and its neighbor, the output is
   still guaranteed free of forbidden pairs; the cost is that some
   contradictions are discovered later than a full AC-3 would find them, which
   spends restarts. On the fields tested it never restarts at all. If a real
   yard turns out to thrash, deeper propagation is the lever — it would not
   change the contract.

2. **The post-pass can decline a merge.** A patch only merges when the target
   class is plantable in *every* cell of the patch and creates no forbidden
   adjacency on the new edge. Both guards are necessary — without the first,
   the post-pass would plant something a cell has zero suitability for and
   break the domain-respect criterion. So the patch floor is a strong
   tendency, not a theorem: a small patch pinched between incompatible
   neighbors is left alone rather than made invalid. Every seed tested clears
   the floor, and the main patch-floor test encodes the ticket's own
   region-smaller-than-4 exception, but a pathological field could in
   principle leave a 1–3 cell patch behind. I judged an occasional small patch
   better than a banned pair or a plant in soil that will not have it; flag if
   the opposite trade is wanted.

3. **Observe is an O(n) linear scan per collapse**, so the solver is O(n²) in
   cell count. Entropy is cached and recomputed only when a domain actually
   shrinks, which keeps the constant small, but a very large grid (say
   200×200) would want a priority queue. Nothing in the plan sizes grids that
   way today.

4. **The entropy is over suitability alone**, not suitability × neighbor
   adjacency. Sampling *does* use the neighbor term; only the cell-ordering
   heuristic ignores it. That is what keeps the incremental cache cheap and it
   affects only which cell is visited next, never correctness.
