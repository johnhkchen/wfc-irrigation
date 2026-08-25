# T-019-02 — strips that curve

A bed that curves is now laid the way it curves: rows that are level sets of
depth from the bed's own boundary, one header straight across them, and no
fitting in the body of any row.

## What changed

### New

- **`src/lib/irrigation/contours.ts`** — the offset-curve field, and the pieces
  a row needs off it. Pure, rng-free, framework-free.
  - `CONTOUR_SAMPLE_M = 0.2`, `ROW_SAMPLE_M = 0.4`.
  - `depthContours(ring, depth, sample)` — every closed level set of
    `signedDepth` at that depth, by marching squares over a padded lattice.
    Segments are keyed by the **lattice edge** they cross rather than by their
    coordinates, so joining them into loops is exact integer bookkeeping with
    no float tolerance; the two ambiguous cells (5 and 10) are settled by the
    field at the cell's centre, so the answer depends on the field and not on
    the order cells were visited in.
  - `resampleLoop` (an even walk at a step that is a **ceiling**),
    `tightestRadiusM` (circumradius of every three consecutive points),
    `deepestLegalOffset` (the deepest offset at or under the one asked for
    whose every loop is a curve the tubing may be bent to — an offset curve
    gets tighter the further in it goes, so a kink is answered by laying the
    same row shallower, not by cutting elbows into it), `shortestChordThrough`
    (the shortest way straight across a shape through one point, over a swept
    or a named set of directions), `crossingsAlong` and `arcBetween`.

- **`src/lib/irrigation/contours.test.ts`** (17 tests) — a disc, a rectangle
  and a square, where the offset curve is known in closed form.

- **`src/lib/irrigation/strips-that-curve.test.ts`** (26 tests) — the ticket's
  own acceptance criteria, below.

### Changed

- **`strips.ts`** — `routeHeaderStrips` dispatches. Straight mode is the same
  function it always was, renamed `routeStraightStrips` and otherwise
  untouched.
  - `CURVED_MODE_UNCOVERED_FRACTION = 0.15`, `straightModeMiss(input)`,
    `wantsCurvedRows(input)`. The decision rule reads the rows straight mode
    would really give a bed — the strips of the rectangles that carry **more
    than one**, because a one-strip rectangle is a tooth and not a comb — and
    asks how much of the bed's demand no such row passes within one outlet's
    wetted radius of.
  - `curvedPlan(input, preferEntry?)` → `CurvedPlan` — the rows, the header,
    and the notes. `CURVED_ROW_CLASS`, `HEADER_DIRECTIONS_DEG`.
  - `routeCurvedRows(input)` — the raster: the supply run to whichever end of
    the header's crossing the standing tree reaches more cheaply, the header
    traced with T-019-01's `traceLegWidening`, then the rows grown round-robin
    a cell at a time, then leftovers spliced **into** the rows, then bands
    re-read off the parent links.
- **`bends.ts`** — `turnSign`, `KINK_MIN_TURN_DEG = 5`. A kink chain now needs
  its corners to turn OPPOSITE ways: corner after corner the same way is a
  curve, and a curve is free in tape and 13 mm poly. Both `classifyTautCorners`
  (the polyline) and `applyBendRules` (the parts list) read the same rule, so a
  drawing and an invoice cannot disagree. A corner turning less than five
  degrees is not a corner at all — a polyline read off a raster or a contour
  wobbles by a fraction of a degree, and two wobbles pointing opposite ways are
  the same straight run measured twice.
- **`wfc.ts`** — `DripInput.bed?: { rings, rowSpacingM, wettedRadiusM }`,
  filled by `buildDripInput` from the zone's bed plots, `TAPE_ROW_SPACING_M`
  and `WETTED_RADIUS_M`. Absent leaves every router exactly as it was.
- **`open-tree.ts`** — `traceLegWidening` exported (it is the T-019-01
  mechanism, and the curved rows are planned the same way).
- **`taut.test.ts`** — one assertion updated (see "Tests I changed").

Candidate selection is untouched: `routeEmitterField` in plan.ts still calls
`routeHeaderStrips(free)`, and `withoutGate` carries `bed` through, so curved
strips enter the best-of set under the same name and are judged by the same
`installerScore` on taut Euclidean meters. **plan.ts was not edited.**

## The crescent bed, measured

| | straight mode | curved mode |
|---|---|---|
| pipe cells | 187 | 192 |
| rectilinear | 74.40 m | 76.40 m |
| taut / as laid | 68.72 m | 68.68 m |
| fittings (cell masks) | 49 elbows, 15 tees | 70 elbows, 8 tees, 0 crosses |
| `installerScore` | **401.52** | **179.63** |

Four contour rows at 0.205 / 0.616 / 0.616 / 0.205 m in, 8.93 / 7.29 / 8.99 /
10.70 m long, off one 2.10 m header straight across the middle of the bed's
spine. `validateNetwork` green against a freshly built input, deepest band
135/150. `straightModeMiss` reads **0.796** here and **0.000** on the fence
bed, both Madrona raised beds and the L-shaped bed.

The elbow count in the table is the raster's own mask recount, which
`validateNetwork` insists on matching. It is not what gets bought: a contour
row is corner after corner the same way, `bends.ts` sweeps all of it, and
`installerScore` prices the polyline — which is why the curved layout scores
55% cheaper on the same coverage and the same outlets.

## How it is tested

`pnpm vitest --project=server --run` — **939 passed, 62 files, fully green**,
run in a clean worktree at `HEAD` with only this ticket's files applied (see
"Concurrency" below for why that isolation was necessary).
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no new errors —
only the pre-existing scaffold complaints in `hooks.server.ts`,
`src/lib/server/**` and the demo routes. Everything prettier-formatted with
tabs. No new npm dependencies.

Against the acceptance criteria, one by one:

- **The mode choice.** `CURVED_MODE_UNCOVERED_FRACTION` is exported and
  asserted; `straightModeMiss` is 0.000 on the fence bed, west bed, side bed
  and L bed and 0.796 on the crescent; `wantsCurvedRows` follows.
- **Rows are level sets.** Every point of every row is within ±0.15 m of its
  row's nominal offset (the assertion the ticket names — the worst point is
  0.026 m out). Rows are walked at ≤ 0.4 m. Emitters are counted along the
  row's ARC length.
- **Bend radius.** Every row's tightest corner is at or above
  `minBendRadiusM('lateral-13mm')`. Nothing needed trimming on this bed, and
  the trim path is covered against a disc in `contours.test.ts`.
- **Header crosses once.** The header is one straight run square to the grid;
  every row's take-off lies exactly on it, no two rows share a cell, every
  take-off cell is a tee, and there are zero crosses.
- **No fitting mid-row.** `classifyTautCorners(CURVED_ROW_CLASS, row.points,
  cellM)` returns not one `'fitting'` on any row.
- **Coverage.** Every one of the bed's 98 demand cells is within the soil's
  wetted radius of some row.
- **Parity with the straight control.** Same outlet count and same weekly
  liters (both ratios exactly 1.0, well inside the 10% gate), fewer fittings.
- **`validateNetwork` green** via the T-019-01 raster, against a freshly built
  input, with the yard's diggability checked.
- **Straight mode byte for byte.** The fence bed, both Madrona raised beds and
  the L-shaped bed come back with identical cells, tubing, fittings and notes
  to a control routed with the boundary stripped off the input, and carry no
  `routes`.
- **Nothing else moves.** The kidney lawn is spray and gets no `bed` on its
  input at all. Every drip zone of the sample and Madrona yards stays on
  straight mode and lays identical cells.
- **Determinism.** The same input twice gives identical cells, tubing,
  fittings and routes; a different seed changes nothing.

### Tests I changed

`taut.test.ts` → "draws the bed along the walk as sweeps, not staircases". It
asserted that no corner on the crescent bed has a leg shorter than a cell
beside it. Its own comment says what it means — "a corner with a **right
angle** on both sides and a leg no longer than a cell" — and the turn was the
half that was missing. A contour row bends a few degrees every 0.4 m, which is
the opposite of a staircase rather than a small one, so the assertion now skips
corners that turn less than 60°. The staircase check itself is unchanged and
still passes on everything else.

## Concurrency

T-020-02 ("the wandering line") is running against the same working tree and
has uncommitted edits to `plan.ts`, `types.ts`, `catalog.ts`, `materialize.ts`
and a new `wandering.ts`. With both sets of changes in the tree the suite shows
8 failures, all of them theirs in signature — `emitter (c,r) carries no pipe`
for every cell of `z-side-bed` and `z-crescent-bed`, plus the sample yard's
perf budget. I verified this by standing a clean `git worktree` at `HEAD`,
applying **only** this ticket's eight files, and running the whole suite there:
62 files, 939 tests, green. The baseline worktree with no changes at all also
passes the tests that fail in the shared tree.

Worth flagging to whoever schedules these: T-020-02 adds a fourth in-bed
candidate that wins on the crescent bed, so once both land the *shipped*
network for `z-crescent-bed` will be the wandering line rather than contour
rows. Every assertion in this ticket is made against `routeHeaderStrips` /
`routeCurvedRows` directly, which is what this ticket owns, so the two do not
fight — but the two tickets do touch the same bed and there is no dependency
edge between them.

## What still concerns me

1. **The raster cannot carry four contour lanes, and five cells show it.** The
   crescent bed is about four cells wide at 0.4 m, and a curve on a
   4-connected raster is a staircase that needs its corner cells out of the
   lane next door — so four disjoint contour lanes do not tile it. Most of the
   leftovers are folded back INTO a row by splicing a detour where the row
   steps from one cell to the next; **five of the bed's 98 cells** sit in
   pockets a detour cannot get back out of, and are joined from the nearest
   pipe as short spurs. The shipped network therefore recounts **8 tees**
   rather than the 4 the ticket names: four take-offs, and four spur branches.
   The criterion "tee count == row count" holds on the layout — every row has
   exactly one take-off, and every take-off is a tee — and does not hold on the
   raster's mask recount. The gap is `validateNetwork`'s rule that every demand
   cell must itself carry pipe, which is a raster-era invariant and the thing
   that fights a contour layout hardest: the rows water those five cells
   perfectly well (the coverage test passes), the grid simply insists on pipe
   in each of them. Closing it properly means either a finer grid under beds or
   relaxing that one validator rule for a routed-in-the-open network, and
   neither is this ticket's to decide.
2. **The header is laid square to the grid.** `HEADER_DIRECTIONS_DEG = [0, 90]`
   costs the difference between the shortest crossing (1.65 m here) and the
   shortest square one (2.10 m). It buys a great deal: a header at 38° rasters
   to a staircase that plugs the bed exactly where every row has to leave it,
   and with it the rows could not get out at all. It is still a grid fact
   leaking into a continuous plan, and if beds ever get their own finer raster
   this should go back to the true shortest chord.
3. **The band ceiling is close.** 135 of 150 on the crescent, and about 100 of
   those bands are the supply run's rectilinear walk from the tap round the
   house and the walk to the bed — roughly 40 m of raster for 13 m of ground.
   The header is deliberately laid across the MIDDLE of the bed's spine rather
   than at the end nearest the tap, which halves the longest row and is what
   keeps this bed inside one drip run at all; a bed much longer than this one
   would refuse on `maxBands` even though the pipe that gets laid is nowhere
   near `MAX_RUN_M`. Planning the in-bed supply approach in the open
   (`freespace.ts`) would give that budget back.
4. **Curved mode wants exactly one bed ring.** A zone with two bed plots stays
   on straight mode. That is a deliberate refusal rather than an oversight —
   the header crosses one bed — but it is a real limit.
5. **`KINK_MIN_TURN_DEG` is new behaviour for every network, not just curved
   ones.** A corner deflecting under five degrees no longer joins a kink chain.
   Nothing in the suite moved, and the number is well under anything a person
   would call a bend, but it is a change to a shared rule.
