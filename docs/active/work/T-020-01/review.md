# T-020-01 — plants on the plan

Beds can now say where their plants are, and everything downstream that had
been reasoning about square meters reasons about those points instead. A plot
that names no plants is untouched, which is the whole compatibility story.

## What changed

**`src/lib/irrigation/types.ts`** — the contract. `PlantKind`
(`shrub | tree | perennial | vegetable | groundcover`), `Plant`
(`{ at; kind; flowLph }`), `Plot.plants?: Plant[]`, and the reporting side:
`PlantWater` (one plant: wanted, got, share, watered) and `PlantTally` (the
zone's plants added up), hung off `ZoneStats.plantWater?`. All optional, all
documented in the same voice as the rest of the file.

**`src/lib/irrigation/catalog.ts`** — `PLANT_FLOW_LPH` (a shrub is one 4 Lph
dripper, a tree a ring of two, everything smaller the 2.2 Lph tape outlet it
already got) and `PLANT_SPACING_M` (nursery spacing, tree 4.5 m down to
groundcover 0.35 m).

**`src/lib/irrigation/plants.ts`** (new) — the three jobs:

- `plantWantL` / `plotWantL` / `plantsOf` / `isPlantMode`: the one place
  liters-a-week is derived from a plant and a regimen.
- `suggestPlants(plot, class, seed, opts?)`: fills a bed at the planting
  layer's own spacing for a chosen `PlantingClass` — a quincunx, jittered up to
  `PLANT_JITTER` of the spacing from a seeded `makeRng`, clipped to the ring,
  row-major. Deterministic per seed; refuses anything that is not a bed.
  `CLASS_PLANT` maps the biome layer's seven classes onto plant kinds.
- `snapRowToPlants(points, plants, spacingM)`: slides a row's evenly spaced
  outlets onto plants within half the spacing, one outlet per plant, order and
  count preserved; an unplanted row comes straight back.

**`src/lib/irrigation/analysis.ts`** — the demand model. An emitter standing in
a planted plot within a wetted radius of a plant is an emitter FOR that plant:
its liters are credited to the plant and its cone is drawn at the plant rather
than at the cell the router happened to pick. Liters are conserved exactly —
nothing is created or moved out of the zone — and an emitter with no plant near
it stays where it is, so water in open mulch still reads as water in open
mulch. Each zone then gets a `plantWater` tally and a note,
`"14 of 15 plants fully watered"` (full drink = within `TARGET_TOLERANCE` of
what the plant asked for, the same tolerance the depth verdict uses).

**`src/lib/irrigation/tape.ts`** — rows meet plants. A row's outlets are still
laid at `TAPE_SPEC.emitterSpacingM`; where one lands within half that of a
plant it slides onto it, through `snapRowToPlants`. The rows themselves never
move. A planted bed says so in its notes.

**Fixtures** — the crescent bed gets 15 plants in two ranks following its own
curve (shrubs at the back, perennials in front, ~1.3 m apart by arc length,
derived from the bed's radii so they cannot drift outside it). The madrona
**side bed** gets 16 hand-placed plants: an anchor tree, two ranks of shrubs,
a front rank of flowers.

**`src/lib/index.ts`** — `#lib` re-exports the new types (via
`export * from './irrigation/types'`) and every `plants.ts` export.

**`src/lib/components/ZoneCard.svelte`** — one more tile, only where the zone
has plants: **"3 of 4 · plants get a full drink"**. Kitchen-table, no jargon.

## How it is tested

`src/lib/irrigation/plants.test.ts`, 21 tests:

- the contract: what a plant asks for, what a plot asks for, the catalog's
  ordering (tree thirstiest, groundcover tightest);
- `suggestPlants`: right class, inside the ring, no two plants within half a
  spacing, same seed same planting, different seed different planting, veg beds
  denser than shrub beds, refuses a lawn;
- `snapRowToPlants` on a constructed row: the near plant claims an outlet, the
  far one moves nothing, two outlets never share a plant, an unplanted row is
  handed back unchanged; and the same through `layoutTape` on a constructed
  row-with-plants bed — same rows, same outlet count, outlets exactly at the
  plants, nothing moved further than half a spacing;
- the demand model: 4 plants, one out of reach → `3 of 4 plants fully watered`,
  per-plant liters, `gotLPerWeek` equal to the zone's `litersPerWeek` (nothing
  invented), the tolerance boundary, and the cone genuinely moving from the
  cell to the plant;
- regression: sample and hilly fixtures name no plants, no `plantWater` on an
  unplanted yard, and `plants: []` produces a byte-identical report and raster
  to no `plants` field at all;
- the shipped beds: crescent and madrona plants inside their rings, west bed
  still bare, and the crescent border scoring 15 of 15 fully watered against a
  real `routeHeaderStrips` network.

Verification run:

- `pnpm vitest --project=server --run` — 908 passed. Two failures, both in
  `src/lib/irrigation/zz2.test.ts` and `src/lib/irrigation/zz-probe.test.ts`:
  untracked scratch probes belonging to the T-019-02 thread running
  concurrently on this branch (they call `routeCurvedRows`, which does not
  exist yet). Nothing of this ticket's is in them, and every suite that touches
  what I changed — madrona, crescent, tape, strips, analysis, wfc, bom — is
  green **unmodified**.
- `pnpm vitest --project=client --run` — 80 passed (the ZoneCard change).
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; only
  the pre-existing scaffold complaints (`.svelte-kit/output`, `hooks.server`,
  `#lib/server/*`, the two browser-test `expect` overloads).
- Prettier-formatted, tabs. No new npm dependencies. No `Math.random`.

## What still concerns me

**"Rows meet plants" landed in `tape.ts`, not `strips.ts`.** `strips.ts` routes
on the grid, and that grid's cell size *is* `EMITTER_SPACING_M` — so every
emitter cell is already the nearest cell to any plant within half a spacing,
and "snapping" there is a no-op by construction. The layer where a row's
outlets exist as real coordinates is `tape.ts`, so that is where the snap runs,
with the rule itself factored into `snapRowToPlants` so the contour rows
T-019-02 is building can call the same function on arc-length positions. The
contour mode does not exist in the tree yet, so its half of the criterion is
wired but not exercised; whoever lands T-019-02 or T-020-03 should call
`snapRowToPlants` from the contour row builder and pin it.

**The madrona west bed is deliberately unplanted.** It is the raised vegetable
bed, replanted every spring, and T-020-02 wants a veg-style dense bed as the
control that keeps strips. The side bed is the ornamental one and is planted.
If "madrona's ornamental beds" was meant to include the west bed, that is a
one-list change to the fixture.

**Routing is unchanged, on purpose.** `buildDripInput` still lays a bed's whole
lattice; nothing yet routes *to* plants — that is T-020-02's wandering line.
So today's satisfaction numbers are flattering (a lattice at emitter spacing
reaches everything), and the metric will start earning its keep when a router
tours plants instead of filling beds.

**Concurrency.** T-019-02 is in flight on the same branch and is editing
`strips.ts`, `wfc.ts`, `bends.ts`, `open-tree.ts` and `contours.ts`. This
ticket touched none of those, so the two should not collide — but the two
`zz*` probe files it has left in the tree will fail `--project=server` for
anyone who runs it before that thread cleans up.
