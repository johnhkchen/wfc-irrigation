# T-022-01 — what a meter costs

## What changed

Four commits, all on the irrigation library:

| commit | file | what |
| --- | --- | --- |
| `866d017` | `src/lib/irrigation/laying.ts` (new, 285 lines) | the module that decides what a meter costs |
| `ea6d35a` | `src/lib/irrigation/wfc.ts`, `strips.ts`, `grain.test.ts` | the score prices each taut meter by the ground under it |
| `3dad3ef` | `src/lib/irrigation/bom.ts`, `bom.test.ts` | the parts list says dig, sleeve and lay on grade |
| `53488af` | `src/lib/irrigation/laying.test.ts` (new, 362 lines) | the pins |

### `laying.ts` — the one place that decides

Four exported constants, each with the installer's reason in the comment:
`DIG_COST_PER_M = 3` (open, bed, backfill, tread down), `SLEEVE_COST_PER_M = 6`
(that trench plus conduit cut, fed, pulled and made off), `SURFACE_COST_PER_M = 0.3`
(uncoil, staple, rake the mulch back), `TEE_IN_ASSEMBLY = 25` (shut down, cut the
charged main, tee, valve box, kit, prove it does not weep — a lump, and nothing
spends it yet; T-022-02 is the ticket that will).

`layingContext(segment, yard)` answers it for one straight run, in this order:
pressurized class → always `dig` (geometry never gets a say); inside a `structure`
or `paving` plot, or within `LAYING_CELL_M` of its edge → `sleeve`; inside a `lawn`
→ `sleeve`; inside a `bed` or `tree-well` → `surface`; anything else → `dig`, which
is exactly what the score charged everywhere before this ticket.

Around it: `layingMeters` / `polylineLaying` cut a run into ≤0.5 m pieces and price
each at its own midpoint, so a leg that leaves a bed and crosses a path is billed as
the bed meters and the path meters it really is. `LAYING_CELL_M = 0.5` is the same
raster the trenches and the grain use, and a test pins the three together.

### The score

`pricedScore` takes an optional `yard`. Without one, `tubingCostM` is exactly
`laidM` and every caller with no ground in hand gets the number it always got.
With one, the taut polylines are walked through `laying.ts` and each meter charged
by its context. The T-011-03 shared-trench credit follows: `sharedCreditM` refunds
an already-opened cell at what *this* run would have paid for it, so a shared meter
is free and can never be credited more than it was charged.

`closureCost` (the looped ladder's return header) prices its own meters the same
way. `strips.ts` passes `input.yard` into both sides of the open-versus-looped duel.

### The parts list

`layingAccount(plan, systems, supply)` returns a per-network breakdown and a plan
total, and `billOfMaterials` prints one `pipe` line reading
`dig 34.0 m, sleeve 6.0 m, lay 28.0 m on grade — the same meters the classes above
buy. Per run: z-bed lay 12.0 m on grade; …`. It reads exactly the meters the
existing pipe lines are quoted from — each drip system's segments, each station's
19 mm lateral filtered on the same `LATERAL_PIPE_CLASS` test `stationPipeMeters`
uses, and the mainline — so the two columns are one number.

## How it is tested

`laying.test.ts`, 21 tests in four groups: the prices and their relations; every
branch of `layingContext` including the cell-wide band around a slab edge and the
midpoint rule; `layingMeters` splitting one run across the grounds it crosses and
partitioning whatever it is handed; the score with and without a yard; and the parts
list summed both ways.

The reconciliation criterion is the test at `laying.test.ts:302`: it builds the
sample plan, then checks `layingTotalM(account.total)` against the materialized
segment meters plus `mainlineM`, and separately checks the drip rows against
`tautNetworkM` of the same networks. `bom.test.ts` pins the new line's exact
position, quantity and unit in the hand-built plan's list.

Full run: **`pnpm vitest --project=server --run` — 69 files, 1066 tests, all
passing** (~120 s). `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports
**zero errors under `src/lib/irrigation`**; what it does report is the pre-existing
scaffold noise CLAUDE.md names (`hooks.server.ts`, `src/lib/server/**`,
`src/routes/demo/**`, `.svelte-kit/output/**`), unchanged by this ticket. Prettier
clean on every touched file. No new npm dependencies.

## Layouts

Not one network's shipped shape moved. Three plan hashes in `grain.test.ts` were
repointed and the note above them names the cause: the open-versus-looped duel in
`strips.ts` now quotes its meters at their real laying cost, so a ladder lying in a
bed reads at about a third of what it used to say. The diff behind those hashes is
eight note lines and nothing else — the open ladder still wins every bed on every
fixture, and `crescent` never prints one of those notes, which is why it did not
move. Every fixture stays validator- and audit-green.

## What still concerns me

1. **The router does not read the new pricing yet.** `scoreFor` — what `plan.ts`,
   `steiner.ts` and the WFC sampler actually select by — deliberately does not pass
   `input.yard`, for the reason `DripInput.yard`'s doc comment gives: the
   deterministic refinement pass judges candidate trees from their *cells*
   (`stateScore` in `steiner.ts`), where there is no polyline to read the ground
   under, and half a pass on one price list and half on another is worse than a pass
   that prices every meter plainly throughout. That is the same call T-021-02 made
   for the grain, and it is what makes this ticket inert. It is also the thing
   T-022-02 will have to confront head-on: "tube overland versus manifold in the
   trench" is a routing decision, and today only `strips.ts` sees the prices that
   would settle it.

2. **A boundary is resolved to about a quarter meter.** Each 0.5 m piece is priced
   at its midpoint, so a run crossing a bed edge is billed to ±0.25 m. That is
   deliberate and matches the raster everything else in the yard is laid on, but it
   means the laying totals are not exact at plot boundaries the way the class meters
   are exact.

3. **Station laterals are not in the both-ways reconciliation test.** The sample
   fixture that test uses has no sprinkler stations, so the 19 mm lateral path
   through `layingAccount` is covered only by construction (it filters on the same
   `LATERAL_PIPE_CLASS` predicate `stationPipeMeters` does) and by the mainline
   assertion beside it. A fixture with stations would close that.

4. **`TEE_IN_ASSEMBLY` is dead weight until T-022-02.** It is exported, documented
   and pinned against `DIG_COST_PER_M` — 25 m-equivalent is roughly eight meters of
   trench — but nothing spends it. That is what the ticket asked for; it is worth
   naming so a reviewer does not go looking for its call site.

Nothing here needs human attention before this ticket completes.
