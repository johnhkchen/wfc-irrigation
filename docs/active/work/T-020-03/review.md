# T-020-03 — the looped header

A bed's ladder can now be **closed**: a return header along the far end of the
rows, so every row is fed from both sides. It is generated as a candidate of its
own and ships only where `installerScore` — pressure term included — says it
earns its tubing and its fittings.

## What changed

| File | What |
| --- | --- |
| `src/lib/irrigation/types.ts` | New `ClosureSegment`, and `DripNetwork.closureSegments?`. A leg names the two cells it joins, the polyline it is laid as, its meters, and the fitting cut in at each of its ends (`startFitting` / `endFitting`, `'elbow' \| 'tee'`). |
| `src/lib/irrigation/feed-point.ts` | `pipePressure` now re-prices every row a closure lands on as fed from both ends. New exported constant `LOOPED_ROW_FEEDS` carries the whole documented approximation; `worstPathLossKPa`'s doc cites it and the friction table (`frictionLossKPa`, hydraulic-audit.ts) the audit uses. |
| `src/lib/irrigation/strips.ts` | `routeHeaderStrips` now lays both variants and picks (`bestLadder`). `routeStraightStrips(input, loop)` closes each rectangle along the far edge of its strips (`closeStraightLadder`); `routeCurvedRows(input, loop)` carries each contour row on along its own offset curve back to the header's other crossing. |
| `src/lib/irrigation/wfc.ts` | `pricedScore` charges `closureCost`: the return header's meters (less anything laid in ground already open) plus every fitting its legs name. Without this the loop would be free and would win everywhere. |
| `src/lib/irrigation/materialize.ts` | Closure legs become `PipeSegment`s of the run class plus their fittings, hung off the part at the strip end they leave — so they reach the parts list and stay below the kit. |
| `src/lib/irrigation/trenches.ts` | `recordTrench` claims a closure's cells, and the edge between them where they are neighbours, so T-011-03 sharing applies to the return run. |
| `src/lib/irrigation/drip-path.ts` | `dripDrawing` draws one run per closure leg, corners classified like any other run's. |
| `src/lib/irrigation/looped-header.test.ts` | New — 16 tests. |

## The shape of the answer

A loop is not a tree, and `validateNetwork` is untouched. The looped network is
**the open ladder's cells, byte for byte** (the test asserts `net.cells`,
`net.fittings` and `net.tubingM` are identical to the open layout's) plus the
marked `closureSegments` list. The band walk, the unique-parent rule, the edge
count and the fittings recount all see exactly what they always saw.

Hydraulically, a closed row is priced at **half length, half flow per side**:
every cell of it is charged the friction of its distance from the *nearer* of
its two feeds, at half the row's flow. At the middle of the row — the only place
the worst path can be — that is exactly the criterion's wording. `LOOPED_ROW_FEEDS`
says out loud that a real two-header ladder is a mesh and that this is the
tailgate approximation, not Hardy-Cross.

## Test coverage

`pnpm vitest --project=server --run` — **67 files, 1020 tests, all green**.

The two constructed fixtures the criterion asks for (`looped-header.test.ts`):

- **Loop wins**: three strips 30 m long, 14 Lph a cell, 150 kPa inlet. Ships
  looped; the note reads `looped header: spread 32→15 kPa` — a **53% drop**,
  past the 40% the criterion asks. The test also pins that the loop is *more*
  expensive on hardware alone (`installerScore` with no pressure context) and
  wins only once pressure is priced.
- **Open ladder stays**: the same bed with 10 m rows. No `closureSegments`; the
  note says what closing it would have cost and what it would have bought.

Also pinned: BOM meters and fittings move by exactly the closure's, the trench
ledger grows by exactly the return run's meters, every part sits below
`KIT_NODE_ID` (T-016-04), the drawing gains one run per leg, and the layout is
byte-for-byte reproducible.

Fence bed and crescent bed re-evaluated, with the pressure number in the
assertion rather than a count: **both keep the open ladder**, and the reason is
that neither has any unevenness to take out — 18 m of ½″ line carrying 2.2 Lph
tape outlets loses well under 1 kPa end to end (`pressureSpreadKPa < 1` is
asserted for both). The crescent's note records what the loop would have cost:
9-odd m of return header in 4 legs and 4 tees.

## Concerns and limits

1. **The ticket's illustrative numbers are 31→17 kPa; my fixture reads 32→15.**
   The example in the criterion is not reproducible without knowing its exact
   bed; the fixture is tuned to the same neighbourhood and the assertion pins
   the real numbers (`/looped header: spread 32→15 kPa/`) plus the ≥40% drop.
2. **No shipping yard takes the loop.** Every bed in the sample, madrona and
   crescent yards runs tape outlets at 2.2 Lph, where friction is a fraction of
   a kPa and a second header is pure cost. That is the criterion working as
   written ("chosen only when earned"), but it does mean the looped path is
   exercised on constructed fixtures rather than on a shipping plan.
3. **The pressure context comes from `DripInput.lossRail`** (`cls` +
   `budgetKPa`), which is what `buildDripInput` already derives from
   `tapPressureKPa`. An input with no rail — a hand-built test fixture — judges
   the loop on hardware alone and therefore never takes it. `PressureContext`
   is deliberately not a `DripInput` field (wfc.ts says why), so this reuses the
   rail rather than adding one.
4. **`feed-choice.ts`'s re-rooted `walkPipe` is not loop-aware.** Only the
   whole-network `pipePressure` applies the closure correction; a feed-point
   candidate walk on a looped net would price it as an open ladder. Nothing
   calls that path on a looped network today (looped nets only come out of
   strips.ts, and the feed-point pass runs on laterals), but it is a real edge.
5. **Curved-mode closure is the rest of the contour, not a second chord.** A
   curved bed's rows are the two halves of a closed level set; closing them
   means carrying each row on along its own offset curve back to the header's
   other crossing, which turns each level set into the ring it already was.
   That is what "following the boundary offset" was read to mean. It costs one
   closing tee per leg and no elbows, because a swept curve buys no fitting
   (bends.ts).
6. **Trench sharing on the return run is coarse in the score.** `closureCost`
   forgives a leg's meters only when *both* of its end cells sit on
   `OPEN_TRENCH`. The ledger (`recordTrench`) is exact; the score's discount is
   a per-leg approximation, consistent with how the cell tally does it per cell.
7. **Shared working tree.** T-020-02 and T-021-01 were in flight in the same
   tree while this ran. Each `lisa commit-ticket` names only the eight paths
   this ticket owns; `plan.ts` (T-021-01's grain work) was deliberately left
   alone and is still uncommitted in the tree. One `git stash`/`git stash pop`
   cycle was run mid-session to check whether three lint errors pre-existed —
   they do — and the pop restored the tree intact; nothing was lost, but it was
   an unnecessary risk on a shared branch and is recorded here.

`pnpm exec tsc --noEmit` reports only the pre-existing scaffold errors
(`hooks.server.ts`, `$app/env/private`, `worker-configuration.d.ts`, two
`.svelte.test.ts` argument types) — nothing new from these files. `eslint` on
the eight changed files reports the same three pre-existing errors it reports on
`HEAD~` (`freeChain`, `nonEmitter`, `open`) and nothing else. Prettier-formatted
with tabs. No new npm dependencies.
