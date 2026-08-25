# T-010-01 — keep-out model

"May we dig here?" is now a question the yard answers out loud, in one place,
instead of being inferred from what a plot happens to be.

## What changed

**New: `src/lib/irrigation/keep-out.ts`** — the single decision point.

- `isDiggable(p, yard)` — false inside a `structure` plot, inside a `paving`
  plot, inside a plot of ANY kind carrying `keepOut`, and inside a standalone
  `Yard.keepOuts` ring. True everywhere else.
- `plotIsKeepOut(plot)` — the per-plot half of the same rule. Kind still
  carries the default, so `paving` with no flag stays un-diggable exactly as
  before; the flag only ever adds. `keepOut: false` on paving is not a permit.
- `diggableMask(grid, yard)` — `isDiggable` sampled at every cell center,
  row-major, honoring `grid.origin`. This is what a solver input's `passable`
  now is.

**`types.ts`** — `Plot.keepOut?: boolean` and `Yard.keepOuts?: Ring[]`, both
documented with why they are distinct from kind.

**`wfc.ts`** — `buildDripInput` no longer filters plots by kind; its seven
lines of mask building are now one call to `diggableMask`. `validateNetwork`
takes an optional third argument, the `yard`: given one, it re-asks
`isDiggable` of every pipe cell instead of trusting `input.passable`, and
complains `sits on ground that may not be dug`. Called without a yard it
behaves exactly as it did.

**The three ingest formats** — each accepts the flag, and each turns a marked
shape that is *not* a plot into a `Yard.keepOuts` ring rather than dropping it:

| format | flag on a plot | standalone area |
| --- | --- | --- |
| SVG | `data-keep-out` (present = yes; `false`/`0`/`no`/`off` = no) | a marked shape with no kind |
| GeoJSON | `properties.keepOut` (`true`, `"true"`, `"yes"`, `1`) | a marked Polygon with no kind |
| canonical-plan | `attributes.keep_out` (`keepOut` read too) | a marked semantic that is no plot kind |

Supporting standalone areas in ingest goes one step past the letter of the
criterion, which named only the flag. Without it `Yard.keepOuts` would exist
with no way to author it, so it is written and tested.

**`src/lib/index.ts`** — `isDiggable`, `plotIsKeepOut`, `diggableMask` exported
from `#lib`.

## Note on how this landed in history

`types.ts` and `wfc.ts` carry my edits, but the commits that contain them are
T-005-03's (`65b27ff`, and the `wfc.ts` change under its later commits): that
ticket ran `lisa commit-ticket --include` on the same two files while my edits
sat in the shared working tree, and whole-file includes swept them up. Nothing
is lost and nothing is wrong in the tree, but the history attributes those two
files to the wrong ticket. My own two commits are:

- `8ee7f21` — keep-out.ts, its tests, the wfc tests, the barrel export
- `1d20ff7` — the three ingest modules and their tests

Between T-005-03's completion and `8ee7f21` the branch was momentarily broken:
HEAD's `wfc.ts` imported `keep-out.ts`, which was still untracked. It is
committed now. The underlying cause is a missing dependency edge — T-005-03
and T-010-01 both own `types.ts` and `wfc.ts` and ran concurrently.

## How it is tested

`pnpm vitest --project=server --run` — **33 files, 419 tests, all green.**

- `keep-out.test.ts` (10 new tests): kind defaults preserved; the flag on every
  kind; `keepOut: false` cannot un-forbid paving; standalone rings; the mask
  agrees with `isDiggable` at every cell center of an offset, non-unit grid.
- `wfc.test.ts` (7 new tests):
  - a plain lawn is open and the same lawn closes once flagged, with the closed
    cells being exactly those whose centers fall in the ring;
  - a standalone ring closes precisely what the same ring as a flagged plot did;
  - a solve routes around flagged ground and still reaches the bed behind it;
  - **tampering, two ways** — a network solved on open ground is rejected with
    `may not be dug` when validated against a yard that forbids that ground
    (the mask is unchanged, so this is the yard-derived check firing, not the
    mask); and a cell spliced onto masked-off ground is rejected as
    `impassable`;
  - validating without a yard still reports nothing.
- **Sample-yard regression** (2 new tests): the mask `buildDripInput` produces
  for the sample yard is asserted cell-by-cell equal to the old kind-only rule
  recomputed in the test, and the seed-1 `z-trees` solve is asserted deep-equal
  to the same solve run against a mask rebuilt the old way. The regression is
  written as an invariant rather than as recorded numbers, so it cannot rot
  when unrelated solver work changes the layout.
- Nine new ingest tests, three per format, covering the flag, the alternate
  spellings, the standalone area, and the absent-flag case leaving `keepOuts`
  undefined.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no errors in
`src/lib/irrigation`. The remaining errors are the pre-existing scaffold ones
(`hooks.server.ts`, `src/lib/server/`, `src/routes/demo/`, and the stale
`.svelte-kit` build output), untouched by this work.

Prettier-clean (tabs) on every file changed. No new npm dependencies.

## What still concerns me

1. **A flagged *bed* has no graceful failure.** `buildDripInput` marks every
   in-bed cell an emitter without consulting the mask (the tree-well branch
   does consult it — that asymmetry predates this ticket). Flag a bed, or a bed
   overlapping a keep-out, and `solveDrip` returns `null` with no note saying
   why. That is honest but unhelpful, and it is the first thing the UI ticket
   (T-010-02) will trip over. Out of scope here; worth its own ticket.
2. **`validateNetwork`'s yard argument is optional.** Existing call sites that
   do not pass one keep exactly the old strength. That is what makes the change
   safe to land, but it also means the from-first-principles check is opt-in;
   the new wfc tests pass the yard, most older ones do not.
3. **Ring containment is `pointInRing`**, which is undefined on the boundary
   itself. A keep-out edge that runs exactly through a cell center may fall
   either way. This matches how every other mask in the planner already
   behaves; no cell-size tolerance was introduced.
4. **Standalone keep-outs do not size an SVG or GeoJSON yard.** In canonical
   plans they do (they join the no-boundary bbox); in SVG the viewBox already
   fixes the size, and in GeoJSON they were folded into the projection centroid
   and bbox like any other kept ring. Consistent within each format, not
   identical across them.
