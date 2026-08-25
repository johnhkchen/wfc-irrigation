# T-020-02 — the wandering line

One continuous 13 mm line from the valve, walked plant to plant, with a button
dripper punched in at each stop. No tees, no elbows, no cuts — the coil just
curves. It is now a fourth candidate in the bed selector, and on both planted
fixtures it wins by a wide margin.

## What changed

**New**

- `src/lib/irrigation/wandering.ts` — the router. `routeWanderingLine(input)`
  builds a deterministic tour of a zone's plants from its portal: nearest
  neighbour, then 2-opt to convergence (`TWO_OPT_MAX_PASSES = 12`, exported),
  every leg measured with `freeLength` on the T-019-01 free-space Euclidean
  metric. Each visit is checked against the 13 mm minimum bend radius with
  `sweepFits`; a hairpin the coil cannot turn through comes off the line and is
  reached by a short `feeder-6mm` spur, counted in `DripNetwork.wanderingLine`.
  Legs are traced back onto the routing grid with `traceLegWidening`
  (open-tree.ts), and the cells are what `validateNetwork` checks.
  Also exported: `wanderingInputFor` (the one place a zone is judged
  plant-mode), `inputBehind` (which input a shipped network was routed from),
  `drippersFor`, `isWanderingLine`, `wanderingTour`, `WANDERING_LEGEND_WORDS`.
- `src/lib/irrigation/wandering.test.ts` — 28 tests.

**Changed**

- `types.ts` — `DripNetwork.wanderingLine?` : visits, drippers, spurs,
  branches, earnedTees. The discriminator the parts list, the drawing and the
  ladder all read; absent on every other network.
- `catalog.ts` — `DRIPPER_LPH` (a second name for `EMITTER_LPH`, said in the
  words this layout uses) and `MAX_DRIPPERS_PER_PLANT = 2`.
- `materialize.ts` — a wandering line's emitter cell becomes button drippers
  (`emitter-pc`), one device per dripper, punched straight into the coil with
  no ¼″ stub. So the BOM lists drippers, not tape outlets.
- `plan.ts` — `routeEmitterField` gains a fourth candidate for plant-mode beds,
  judged by the same `scoreFor` as the other three; `routeDripZone` hands the
  remediation ladder the wandering input so a re-feed cannot silently re-lay the
  zone as something else.
- `index.ts`, `planner.svelte.ts`, `Legend.svelte` — the 13 mm legend row reads
  "drip line, drippers at plants" on a plan that has one.
- Four existing tests that validated a shipped net against `buildDripInput`
  now go through `inputBehind`, because a wandering line is routed off a
  different demand (drippers at plants, not a lattice over the mulch). The two
  fixture smoke tests that used an emitter count as a proxy for "the drip
  reaches the bed" now assert one dripper per plant for the planted beds.

## Numbers

| bed | wandering | header-and-strips | banded WFC |
| --- | --- | --- | --- |
| crescent bed (14 plants) | **60.3** | 186.6 | 266.6 |
| madrona side bed (16 plants) | **34.7** | 191.9 | — |

`installerScore` terms, lower is better. Both ship as one line: 0 tees,
0 crosses, 0 spurs, 100% of plants fully watered, hydraulic audit clean.

## How it is tested

`pnpm vitest --project=server --run` — **979 passed, 0 failed** (65 files).
`pnpm vitest --project=client --run` — 80 passed.
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the only
`src/` complaints are the pre-existing better-auth/hooks scaffold ones.
Prettier-clean on every file this ticket owns (`wfc.ts` is flagged, and it is
another ticket's in-flight file — untouched here).

Covered by `wandering.test.ts`:

- **Drippers** — 1× or 2× by `flowLph` against the catalog dripper; the input's
  emitters are the plants' own cells; the parts list buys `emitter-pc` and no
  `inline-tape`, one device per dripper at one dripper's flow.
- **The tour** — 2-opt takes the crossing out of a unit square; same tour twice;
  the pass cap is a real integer.
- **Zero tees** — a constructed 20-plant bed ships as one line with 0 tees and
  0 crosses, validates clean, repeats bit for bit, and stays inside the 60 m a
  ½″ lateral may run.
- **The earned tee** — a constructed 70 m single-rank border cannot hold on one
  coil, is mid-fed, and buys **exactly one** tee; the notes say why.
- **Refusals** — an unplanted bed, a tree-well zone, and a planting tighter than
  one routing cell (vegetables at 0.4 m on a 0.5 m clay cell) are all handed
  back, so those beds keep the layout they always had.
- **Selection** — the wandering line beats both strips and WFC on the crescent
  bed and on the madrona side bed; the raised vegetable bed is the control and
  keeps its strips.
- **Water and pressure** — `analyze` reports every plant fully watered on both
  shipped fixtures; `auditDrip` returns no violations; `validateNetwork` is
  empty; the network publishes exactly one route, `networkPolylines` returns it
  unchanged, and `tautNetworkM` agrees with `tautM` — so the drawing and the
  parts list read the planned curve, not the raster staircase under it.

## What still concerns me

1. **The ladder has two rungs, not many.** `MAX_WANDERING_BRANCHES = 2`. The
   only cut that makes a wandering line *shorter* is feeding the middle; three
   contiguous chunks off one trunk are the same walk with two more fittings in
   it. So a tour too long even mid-fed is handed back to the other routers
   rather than cut a third time. That is deliberate and documented at the
   constant, but it does mean a very long planted border gets strips rather
   than three coils. If a real bed turns up that wants three, the shape to add
   is a second mid-feed, not a third contiguous chunk.
2. **A tour that has to cross itself is refused, not fitted.** Legs are traced
   over ground no earlier leg has taken, so the only degree-3 cells in a
   finished network are the tees the ladder paid for — an invariant the router
   asserts on itself before returning. The cost is that a bed whose tour must
   physically cross its own line comes back null. On the surface two lines can
   simply lie over each other, which the 4-connected raster cannot express; if
   that starts refusing real beds, that is where to look.
3. **Spurs are implemented but unexercised.** No fixture in the drawer has a
   visit tight enough to fail `sweepFits` at the 0.14 m bend radius — 13 mm
   poly turns through better than 150° on a meter-long leg — so the
   `feeder-6mm` spur path has no fixture of its own. It is straight-line code
   with a length cap and a refusal, but it has not been proven in anger.
4. **The dripper sits at the cell center, not at the plant.** Up to half a
   diagonal from the shrub. That is where every other layer in this planner
   puts an emitter — the parts list, the drawing and the heatmap all agree
   there — and `analyze` already moves the water to the plant it reaches, so
   nothing is mis-watered. It is still a small lie in the drawing, and the
   honest fix (position the device at the route's own end point) is a
   materialize.ts change worth doing on its own.
5. **The plant-mode test is strict.** `wanderingInputFor` refuses a zone unless
   *every* watered plot in it is a planted bed. A zone holding a planted border
   and a tree well keeps the old layout entirely. That is the conservative
   reading and I think the right one — a well is one plant with a bubbler in a
   basin — but it is a choice, not a law.
