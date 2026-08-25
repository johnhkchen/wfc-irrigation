# T-015-03 — pull it taut

## What changed

The grid contract is untouched: cells, bands, connection masks and
`validateNetwork` are exactly as they were, and no solver rule moved. What
changed is everything downstream of the cells — how long a run is, what
fittings it needs, and how it draws.

**New — `src/lib/irrigation/taut.ts`**
The whole pass. A run's *corridor* is its own cells; a candidate leg is
accepted when every point along it, sampled every `cellM/2`, lands in one of
those cells and (when a yard is handed over) in ground `isDiggable` still
agrees may be dug. `pullTaut` walks the run's corner polyline from the source
end and reaches for the farthest corner it can still see — the classic string
pull, deterministic, never longer than what went in. `networkRuns` cuts a
solved network into junction-to-junction runs (tee/cross/dead end, turns
interior), `tautNetworkM` measures a whole network, and `withTautMeters`
records `tautM` on it and notes the saving.

**`types.ts`** — `DripNetwork.tautM?: number`, the honest Euclidean figure.
`tubingM` keeps its meaning (the grid's cell-to-cell count) so both numbers
survive and the saving note has two sides to name.

**`components.ts`** — `Fitting.angleDeg?: number`, set only where the angle is
part of the part number (rigid PVC).

**`bends.ts`** — same policy, generalized off the cell grid:
`sweepTangentM`/`sweepFits` price a sweep by `r·tan(θ/2)` against half the
shorter leg, `classifyTautCorners` answers swept-vs-fitting for a taut
polyline, `snapTurnToFittings` snaps a required turn to 22.5°/45°/90° or the
nearest two-fitting pair, and `snapRigidPolyline` slides the corner (ends
fixed) until the run really turns that far. `applyBendRules` keeps its
signature and its kink-chain rule and simply gained the geometry-aware room
check.

**`materialize.ts`** — the tree walk now follows a run *through* its turns and
stops only at a tee, a cross or a dead end. The run is pulled taut, snapped
(rigid classes only), then laid as one segment per taut leg with a fitting at
every corner that survived. `applyBendRules` still has the last word on which
of those the pipe sweeps.

**`drip-path.ts`** — `dripDrawing` reads `networkRuns` and splines the taut
polyline. `DripRun` gained `taut` alongside `points` (`points` still covers
every cell exactly once, unchanged). New optional `yard` argument so the
drawing samples keep-outs the same way the parts list does.

**`bom.ts`** — pipe meters come off taut segments automatically; fittings group
by kind *and* angle, so PVC lists `elbow 45°` with `turns 45°` in the spec
while a poly elbow lists exactly as before.

**`wfc.ts` / `steiner.ts` / `strips.ts`** — every network these emit is
measured taut at emit time. `installerScore` (via `pricedScore`) prices
`laidM(net) = net.tautM ?? net.tubingM`, and the T-011-02 `TUBING_BOUND`
comparisons use taut meters on both sides — ratio semantics unchanged.

**Svelte** — `PlanView` and `StationMiniPlan` pass the yard to `dripDrawing`.

## How it is tested

`src/lib/irrigation/taut.test.ts` (new, 22 tests) covers the four shapes the
pass has to get right at once:

- **A constructed two-terminal diagonal on open ground** comes out at exactly
  the straight-line distance (well inside 1.05×), buys no fittings, and the
  staircase it replaced is confirmed to have read 41% long.
- **The corridor**: a leg through the run's own cells passes; a leg into a cell
  the run does not have is refused; a no-dig disc smaller than a cell, sitting
  mid-cell, still turns a leg back — so keep-outs are enforced by sampling, not
  by the raster.
- **The fence bed (T-014-03)** is meter-identical: every run's taut polyline
  keeps its corner count and its length, and materialization bills exactly
  `net.tubingM`.
- **The crescent yard** lays strictly less taut than rectilinear, records the
  saving in its notes, keeps every sampled taut meter on diggable ground, and
  draws the bed along the walk as sweeps with no one-cell jog left anywhere.
- **Rigid PVC** snaps 20°→22.5°, 50°→45°, 67.5°→45+22.5, 112°→90+22.5, moves
  the corner so the laid run really turns 45° instead of the 53° the cells
  asked for, and lists `elbow 90°` on the BOM.

Repointed, and only where the honesty change moves them:
`materialize.test.ts` (laid meters are now taut, so the sample-yard assertion
is `taut ≤ laid ≤ rectilinear` rather than exact equality),
`bends.test.ts` and `drip-path.test.ts` (the end-to-end staircase now pulls
taut into one diagonal — the `applyBendRules` kink cases above it are
unchanged and still green), `wfc.test.ts` (the two `TUBING_BOUND` assertions
now read taut on both sides), `steiner.test.ts` (the logged ratio table gained
a taut column so a 1.319 rectilinear ratio no longer reads as a bound
violation next to its real 1.248).

Verification:

- `pnpm vitest --project=server --run` — **48 files, 699 tests, all green**
  (and roughly 3× faster than before the change).
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the
  only `src/` errors are the pre-existing scaffold ones (`hooks.server.ts`,
  `lib/server/*`, `routes/demo/*`, two `.svelte.test.ts` overload complaints).
- `pnpm exec prettier --check` clean (tabs); `eslint` clean on every file this
  ticket touched. No new npm dependencies.

## What still concerns me

1. **"The shortest polyline its corridor allows" is read as the string pull
   over the run's CORNERS, inside the run's OWN cells.** Both halves matter and
   both are deliberate. Pulling over corner vertices rather than every cell
   centre is what lets the fence bed stay meter-identical: its last strip is a
   single square corner between two long straight legs, and there is no
   intermediate vertex to shortcut to, so the corner survives. Pulling inside
   the run's own cells rather than all passable ground is what stops a run
   wandering into a neighbour's corridor. A literal "shortest path through all
   open ground" reading would shave that fence-bed corner by 0.23 m and put the
   two acceptance criteria in direct conflict; this reading satisfies both. It
   is documented at the top of `taut.ts` — flagging it because it is the one
   place where the implementation interprets rather than follows.

2. **`applyBendRules`' kink-chain machinery is now rarely reachable through
   `materialize`** — a staircase is exactly what the taut pass removes, so
   chains mostly stop existing before the bend rules see them. The rule is
   still correct, still exported and still directly covered by its own unit
   tests; it just has less to do. If a future ticket wants it gone, that is a
   deliberate deletion, not dead weight I should have swept up here.

3. **Devices still sit at their cell centres.** A taut leg no longer passes
   through the centre of every cell it covers, so a bubbler or a tape emitter
   can be up to half a cell off the drawn pipe; a point emitter's ¼″ feeder
   stub already absorbs that. Moving devices onto the taut line is a visible
   change to where water lands and was not in this ticket's scope.

4. **A two-fitting PVC turn places both fittings at the same point.** The short
   nipple between them is implied rather than modelled — the BOM buys both,
   which is the number that matters, but the geometry does not show the gap.

5. **`plan.ts`'s `router: … m of dripline` note and `compareRouters`' ratio
   still quote rectilinear meters.** The ticket named `bom.ts`, `installerScore`
   and `TUBING_BOUND`, and those three are taut. Switching the router
   comparison too would move which network some plans ship (the greedy tree
   optimises rectilinear meters, so tautening both sides can reorder them), so
   I left it and added the taut figures beside it instead.

6. **Pre-existing flakiness in `src/lib/planner.svelte.test.ts`** (the browser
   project, not the server project this ticket is verified against). Two tests
   there time out at 15 s when the file runs whole; each passes on its own. I
   reverted every one of my changes and ran the file at `HEAD`: it still fails
   the same way, so this is not something this ticket introduced. Worth a
   ticket of its own.
