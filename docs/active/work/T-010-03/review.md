# T-010-03 — showcase-yard

## What changed

Two commits, five files.

**New — `src/lib/irrigation/fixtures/madrona-yard.ts`**
The Madrona house: 36 × 24 m, `id: 'madrona-yard'`, clay soil, 36 Lpm, tap on
the house's east side wall at `[26.5, 8]`. Fourteen plots, every ring
hand-authored in meters, y down:

- **House** — L-shaped, six vertices: a block across the front (x 8–26,
  y 3.6–11) with a wing running back on the east (x 20–26, y 11–16.5).
- **Deck** — `kind: 'paving'` with `keepOut: true`, wrapping the house's west
  and south walls in one six-vertex L. The flag is the point: `types.ts` says a
  slab might be sleeved one day and a deck never can, so the deck says so out
  loud rather than leaning on its kind.
- **Studio** — detached, back-east corner (x 29.5–35, y 19–23).
- **Flagstone path** — `kind: 'paving'`, derived from an eight-point curved
  centerline by a local `pathRing()` helper: offset half a width to each side
  along the chord normal, left side out and right side back. It walks from the
  deck steps down past the courtyard and sweeps east across the back garden,
  cutting it in two.
- **Three lawns** — front strip, back lawn, and a **courtyard lawn shut in on
  three sides**: deck to the north, the house's back wing to the east, the path
  to the west, open only under the wing to the south.
- **Two beds** — west bed (raised 40 cm) and side bed.
- **Five tree wells** — madrona and plum standing *inside* lawn rings, plus fig,
  olive and pear.
- **Terrain** — `makeTerrain` over a 0.5 m raster, 1.8 m of fall toward the back
  on a smoothstep so it eases flat at the street and flat at the fence. Steepest
  stretch is ~6.4°, under the 8° `CONTOUR_GRADE` the solver treats as a bank.

`madronaZones` ships six starting zones: three spray (front, courtyard, back)
and three drip (west bed, side bed, trees).

**New — `src/lib/irrigation/fixtures/madrona-yard.test.ts`** — 12 tests, all
green in ~1 s.

**Modified** — `src/lib/index.ts` (export the fixture), `src/lib/planner.svelte.ts`
(`DEMO_YARDS`, `DemoYard`, `useDemoYard`, and `setYard` gaining an optional
starting-zones argument), `src/routes/+page.svelte` (the picker in the header).

## The yard picker

The header now reads `The yard: Sample · Madrona`, two `clay-chip` buttons
carrying `aria-pressed`, pressed-in exactly the way `PlanView`'s tool chips are.
Clicking one calls `planner.useDemoYard(id)`, which goes through the existing
`setYard` — the same door an imported plan comes through. `setYard` grew a third
argument, `zones: Hydrozone[] = []`: an import still lands with an empty board
(unchanged behavior, `ImportPanel` untouched), while a demo yard brings its own
zones, structured-cloned, each taking the next palette slot the way a new zone
would. Provenance widened to `string | null` so a built-in yard says nothing
about where it came from.

## How it is tested

`src/lib/irrigation/fixtures/madrona-yard.test.ts`:

- **Rings are real** — every plot has ≥3 vertices, `ringArea > 0`, and no edge
  crossing a non-adjacent edge (a real O(n²) segment-intersection sweep, since
  `ringArea` is unsigned and would not catch a figure-eight on its own). Every
  vertex is inside the 36 × 24 bounds.
- **The listing is true** — three lawns, two beds (one at `raisedCm: 40`), five
  wells, a six-vertex house, a studio clear of it in the back corner.
- **The deck is flagged, not merely paved** — `keepOut === true`,
  `plotIsKeepOut` agrees, and `isDiggable` says no on both hugged walls.
- **The path blocks and the courtyard is shut in** — `isDiggable` probed on all
  three enclosing sides and on the one way in under the wing.
- **Two trees stand in grass** — every vertex of the madrona's and the plum's
  rings inside a lawn ring.
- **Terrain** — 1.8 m of fall front to back, and `slopeAt` under 7° at every
  half meter down the lot.
- **Solves out of the box**, `timeout: 120_000`: `buildPlan` gives three
  sprinkler layouts and three drip networks; every drip network re-validates
  from a freshly built `buildDripInput` with the yard passed, so keep-out is
  re-asked of every pipe cell rather than trusted from the mask; every sprinkler
  station routes and its lateral validates the same way against
  `buildLateralInput` with the plan's own manifold. Then, directly: no pipe cell
  of any network — drip or lateral — sits on ground `isDiggable` refuses, the
  west bed and side bed each carry >50 emitters, all five wells carry emitters,
  lateral pipe actually reaches inside the courtyard ring, and every zone's
  report line is finite and positive.
- **Determinism** — same seed, same plan, JSON for JSON.

Verification run on the finished tree:

- `pnpm vitest --project=server --run` — 38 files, **519 tests, all passing**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no error names any file
  I touched (filtered on `madrona|planner|routes/+page|lib/index`: nothing). What
  remains is the pre-existing scaffold noise CLAUDE.md documents —
  `worker-configuration.d.ts`, better-auth/drizzle, generated `.svelte-kit`
  output. `pnpm check` is the same story, also clean on my files.
- `pnpm build` succeeds, so the header change compiles.
- `pnpm exec prettier --check` clean on all five files (tabs).
- No new npm dependencies.

## What still concerns me

1. **The drip run budget is the real constraint on this fixture, and it bites.**
   My first cut put both beds on one `z-beds` valve and `solveDrip` returned
   null: the west bed's far end is ~85 cells of BFS from the tap before the
   serpentine even starts, and one network has to hold both. Splitting into
   `z-west-bed` and `z-side-bed` fixed it, and reads better anyway — a raised bed
   drains faster and wants its own valve. Worth knowing if anyone regroups these
   zones in the UI: **merging the two bed zones will not solve.** The planner
   handles that honestly (an unsolved zone waters nothing and `dripTroubleNote`
   now says why), but it is a live edge of this property.

2. **Client and storybook test projects were not run.** They need Playwright
   browsers and the ticket's standard verification names only the server
   project. My one UI change is a header nav in `+page.svelte`; nothing under
   test targets that file, and `pnpm build` compiles it.

3. **A concurrent thread (T-003-09, movable tap) is editing the same branch**,
   including `planner.svelte.ts`, `wfc.ts` and `PlanView.svelte`. My edits to
   `planner.svelte.ts` were deliberately surgical — an import, a typed
   `DEMO_YARDS`/`DemoYard`, a `useDemoYard` method, and three lines inside
   `setYard` — and everything was committed through `lisa commit-ticket` with
   exact paths. Nothing of mine is left staged, modified, or untracked. Still,
   the two tickets touching one file is a missing dependency edge in the DAG
   rather than something the isolated index can promise away. Worth a look at
   the merged `setYard` when both land.

4. **The courtyard's west gap is ~0.45 m**, narrower than the 0.5 m trench cell,
   so in practice the pipes go in under the wing. That is deliberate — it is what
   makes the courtyard a real test — but it means small edits to the path
   centerline or the courtyard ring could change whether that gap is passable and
   quietly change the routing. The tests pin the enclosure by probing
   `isDiggable`, not by pinning the gap width.
