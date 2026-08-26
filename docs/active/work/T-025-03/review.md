# T-025-03 — the greenhouse lots

## What changed

**New fixture — `src/lib/irrigation/fixtures/greenhouse-lots.ts`**
`greenhouseLots(): Yard` / `greenhouseZones(): Hydrozone[]`, a 32 × 20 m converted
glasshouse lot. Two housing pads (`structure`) and the old concrete floor
(`paving`, no-dig by kind) cut the dirt into exactly five pockets:

| pocket | plot(s) | area | tap | service |
| --- | --- | --- | --- | --- |
| A | `a-lawn` + `a-veg` (veg rows) | 63 m² | main tap on it | spray + piped drip, wired, own kit/stations/audit |
| B | `b-veg` (veg rows) | 25 m² | own bib | piped drip only, battery timer (wire can't cross) |
| C | `c-herbs` | 6 m² | none | hose zone, 2.5 m walk from the east bib |
| D | `d-planter` | 3 m² | own bib | hose kit by the smallness rule, 4 vs 29 m-equivalent |
| E | `e-fig` (one fig) | 10 m² | none, 8.7 m off | refused, note names the nearest bib and the gap |

The slab is not drawn by hand: `slabPieces()` is a band decomposition of the
complement of the pockets and the pads, so the three of them tile the lot
exactly and no stray meter of dirt can quietly join two pockets. The smoke test
asserts that tiling by area and by overlap.

**Per-island reporting**

- `passes.ts`: `digPassesByIsland(plan)` and `digDayLines(plan)` — the work
  session (T-024-01) asked island by island, mirroring `blastRadiusByIsland` /
  `blastRadiusLines` (T-023-02) exactly, including the one-system fallback.
- `hose.ts`: `zonesByBib(plan)` / `zonesByBibLine(plan)` — the zone list grouped
  by the tap somebody turns: `west bib — hose zone · west tap — 2 zones · east
  bib — 1 zone, hose zone · no bib — 1 zone refused`. A hose zone is listed
  under the bib the hose screws onto, not the hose end it was planned off; the
  patches with no water are their own trailing group so no zone is lost.

**Registration** — `src/lib/index.ts` re-export and a fourth entry in
`DEMO_YARDS` (`src/lib/planner.svelte.ts`) labelled **The greenhouse lots**.

**Tests**

- `fixtures/greenhouse-lots.test.ts` (30 tests, server project): the ground and
  the tiling; five islands at the exact measured areas; then one `describe` per
  pocket asserting its tier by name; then every shipped island alone —
  `validateNetwork` from a freshly built input, `auditPlan` with no findings at
  all, `auditDrip` with no violations against its own bib's pressure, zero pipe
  or wire off its own island (`offIsland` on every laid cell and every valve
  box), wire only on the main tap's pocket; then the whole-lot reads — the
  bib grouping, five dig days (every pass on its own island, none longer than
  the lot), five blast-radius lines, the picker entry, and seed determinism.
- `components/PlanView.svelte.test.ts` (client/browser project): a new
  `describe` renders the board on this lot and asserts all six planted plots are
  on it and no two plot-name chips overlap — the S-012 criterion at this
  density.

## How it is tested

- `pnpm vitest --project=server --run` — **77 files, 1327 tests, all green.**
- `pnpm vitest --project=client --run src/lib/components/PlanView.svelte.test.ts`
  — 21 tests green (the label criterion lives here; the browser project is the
  only place a rendered chip has a bounding box).
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the
  remaining output is the pre-existing scaffold complaint (`hooks.server.ts`,
  `src/lib/server/**`, `$app/env/private`, generated `.svelte-kit` nodes).
- Prettier-formatted (tabs). No new npm dependencies. No `Math.random`.

## What still concerns me

1. **Pocket B ships a wandering line, not a trident or strips.** The criterion
   reads "with a trident or strips layout, whichever the score picks". Because
   B's veg rows name their plants, `routeEmitterField` puts a fourth candidate
   on the shortlist and the score is not close: wandering line 27.24 against
   banded WFC/refined Steiner 389.05 (header-and-strips returns null on this
   bed). I checked the alternative — leaving B's plants unnamed — and the score
   then picks banded WFC, still neither trident nor strips, and the zone reads
   'over' on the water report. So I kept the plants (the criterion also asks for
   veg rows in B) and wrote the test to assert what the criterion's own clause
   asks: the layout that ships is the cheapest candidate that ran, and the note
   records the contest. Someone who wants strips on that bed should change the
   scorer or the bed, not the fixture.
2. **Pocket D's hose run measures 0 m.** Its bib stands on the patch, so the
   nearest landing cell is the bib's own cell and the note reads "0 m of hose
   from the west bib". The kit-vs-trench arithmetic it turns on is real (4 vs
   29 m-equivalent, and the trench meters are a real diggable path, not
   `Infinity`), which is why the bib is on the dirt rather than on the slab
   beside it — a bib on concrete prices the trench at `Infinity` and the note
   would print that word. It reads oddly for a showcase; it is honest.
3. **Hose-tier pockets still report a small dig day.** C and D come back with
   ~7 m and ~1 m "in trench runs", because T-025-02 plans a hose patch off a
   virtual tap at the hose end through the ordinary orchestration, and the short
   lateral it lays is priced as trenched. That is existing behaviour, not
   something this ticket introduced, and the five dig days are still five and
   small. Worth a look if the hose tier is ever meant to cost no ditch at all.
4. **The concrete is many plots all named "Concrete".** The complement comes out
   as ~20 rectangles; only the big ones are wide enough to earn a name chip, so
   the board stays calm, but a reader clicking around the slab will see the same
   name repeatedly.
