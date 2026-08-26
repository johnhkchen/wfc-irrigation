# T-025-01 — many taps

## What changed

**New module — `src/lib/irrigation/islands.ts`.** Connected components (4-neighbor)
of `diggableMask`, plus which tap stands on which component and which piece of which
zone falls on which. `islands(grid, yard)` finds the pockets; `cutZones` splits a zone
that spans two into one plan-level zone per patch, named the way you would say it out
loud ("Herb bed — west patch"); `islandsOf` is the one call `buildPlan` makes.
`noWaterNote` writes the refusal a patch with planting and no tap earns.
`offIsland`/`assertIslandBound` re-ask the guarantee of a finished plan.

**`types.ts`.** New `Tap { at, kind: 'main-tap' | 'hose-bib', flowLpm, pressureKPa }`
and `Yard.taps?: Tap[]`. Optional on purpose: a yard that names no taps is a yard with
the one it always had, and `yardTaps` synthesizes it from `poc` + `supplyLpm`/`supply`
+ the assumed static pressure. No fixture changed a byte. Also new `IslandSystem` and
`IrrigationPlan.systems?`.

**`supply.ts`.** `yardTaps(yard)` (the back-compat accessor) and `yardAtTap(yard, tap)`
— the yard as one bib sees it, ground untouched. `effectiveSupplyLpm` and
`tapPressureKPa` now prefer `taps[0]` where a yard names one, and fall through to
exactly what they did before where it does not.

**`plan.ts`.** `buildPlan` asks the islands first. Where every zone and the main tap
stand on one island — which is every yard that shipped before this — it drains
`planSteps` and nothing else, unchanged. Where a slab cuts the ground, each island is
planned as its own whole system off `yardAtTap`, and the results are carried side by
side on `plan.systems` with a merged whole-yard view above them.

**`components.ts`.** `HOSE_END_TIMER` — a real battery timer with real limits
(1 outlet, 2×AA, 69–690 kPa, 57 Lpm, ¾″ GHT, ~12 months on a set of cells; Orbit
62061 / Melnor class), plus `HOSE_END_TIMER_ITEM` and `hoseEndTimerSpecLine`.

**`electrical.ts`.** `planElectrical(..., { wired: false })` substitutes battery timers
for the wall controller — no wire, no transformer, no solenoids — with the note that
says why. `electricalByIsland(plan)` is the per-controller entry point.
`electricalBom` buys the timers.

**`program.ts`.** `programsByIsland(plan, window)` packs each controller's stations into
the whole window. Two timers both watering 4–9 is not a conflict, and packing them
together would have invented one.

**`repair.ts` / `audit.ts`.** `blastRadiusByIsland` and `blastRadiusLines`. Asked of a
two-island yard whole, `criticalM` is zero — not because the plumbing is resilient but
because no one pipe was ever going to stop both bibs. Asked per island it says the true
thing. The walk-through report now prints one line per island.

**`many-taps.test.ts`** — 30 tests, described below.

## How it is tested

`pnpm vitest --project=server --run`: **1263 passed, 75 files, 0 failed** (1233 before
this ticket, +30 new). `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: no new
errors — the only `src/` errors are the pre-existing scaffold complaints
(`hooks.server.ts`, `$app/env/private`, `#lib/server/*`, two `.svelte.test.ts` DOM
typings). `pnpm exec eslint src/lib/irrigation/`: **zero errors in any file this ticket
touches**; the 11 that remain are pre-existing in `wfc.ts`, `plan.ts` (a dead `rectRing`
import that predates this work) and others. Prettier-formatted, tabs.

The new tests, against a constructed two-island lot — 20 m × 12 m with a 2 m concrete
path fence to fence, a bed and a tap on each side:

- **Taps.** A yard naming none reads back as the single main tap it always had; a named
  list reads back as written; `yardAtTap` moves the tap and nothing else (`plots`,
  `keepOuts`, `size` asserted identical by reference).
- **Islands.** Two components, one per side; every diggable cell claimed exactly once
  and every undiggable cell claimed by none; each tap on the island it stands on; a
  checkerboard proves 4-neighbor never joins across a corner.
- **Cutting zones.** A zone on one island comes through by *identity*. A straddling zone
  becomes `z-herbs--island-1` / `z-herbs--island-2`, "Herb bed — west patch" / "— east
  patch", method and regimen carried across.
- **Two whole systems.** Two systems off two taps; every drip cell re-validated against
  a freshly built input (`validateNetwork` → `[]`); pressure domains clean and stepped
  down exactly once at each island's own kit; **one kit per drip valve per island**
  (T-016-04 per island); no `over-capacity` finding and no `auditDrip` violation on
  either island alone, walked from its own bib's pressure.
- **Nothing crosses.** Every laid drip cell re-checked with `offIsland`, and the two
  station-id sets asserted disjoint.
- **Blast radius per island**, with each report's stations proven to be that island's.
- **Program per controller**: every entry belongs to its own island, every run inside
  the window, `fits` true on both.
- **Battery timer**: `island-2` gets `controllerStations: 0`, no solenoids, no wire,
  `hoseEndTimers` = its valve count, the "wire can't cross the slab" note on both the
  electrical plan and the system, and a parts-list row carrying the battery and thread.
- **No tap**: the orphan island refuses with the exact sentence
  `No water on this patch — nearest tap is N m away across the slab.`, its bed shows
  0 L/week and verdict `under` with the note on the zone's stats, its blast radius is
  null, and the patch that *does* have a tap is still planned whole.
- **Regression gate**: sample / madrona / crescent all name no taps, all report
  `isPartitioned === false`, and the sample yard plans with `systems` undefined — the
  proof that the other 1233 tests never see an island.

Determinism is held by a same-seed replan asserting identical tubing and station ids.

## What still concerns me

1. **Zone splitting is plot-granular, not ring-granular.** `cutZones` assigns each
   *plot* to the island holding most of its diggable cells. A bed cut cleanly in two by
   a path is two plots on any drawing anybody would draw, and that case is exact. A
   single plot whose *ring* the slab runs through is handed whole to the island holding
   more of it, and the minority ground goes unwatered without a note naming it.
   `plotIslandSpread` is exported so a later ticket can say so out loud or clip the ring;
   I did not clip, because inventing a ring nobody drew is a bigger claim than the
   ticket asked for. Worth a look if T-025-02/03 need it.

2. **`IrrigationPlan.manifold` on a partitioned lot is the main tap's only.** A plan
   carries one manifold and a cut lot has several. The others are on their systems,
   which is where a reader has to look anyway since they are fed by a different bib —
   but a caller that reads `plan.manifold` blind on a partitioned yard sees one island's
   headworks and not the yard's. Documented on the field; not enforceable in the type.

3. **Cost.** `islands()` runs a full connected-components pass on the trench raster for
   every `buildPlan`, and `distanceToIsland`/`islandAt`'s fallback are linear scans over
   it. On the sample yard that is a 0.5 m raster of a few thousand cells and it did not
   move the suite's runtime measurably, but it is not free and it is on the hot path.

4. **`plan.ts` carries a pre-existing unused `rectRing` import** that eslint flags. It
   predates this ticket (confirmed against `HEAD~1`), and I left it rather than fold an
   unrelated fix into ticket-owned commits.
