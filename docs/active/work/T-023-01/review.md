# T-023-01 — the last eighteen inches

## What this is

A sprinkler head is never plumbed rigidly onto its lateral. Between the tee on
the pipe and the riser under the head goes a short length of flexible swing
pipe, and every installation guide says the same thing about how much: twelve
to eighteen inches, on every head. This ticket grows `FEEDER_STUB_M`'s idea into
the model.

The consequence is that a head no longer fixes a POINT the trunk has to bend to.
It fixes a DISK of radius `SWING_PIPE_MAX_M = 0.45` that the trunk has to pass
through, and the flexible tail closes whatever gap is left. A row of heads a
hand's width either side of a line is then a row of disks with one straight pull
running through all of them — which is the run an installer would actually lay.

## What changed

### The vocabulary (`components.ts`, `wfc.ts`)

- `SWING_PIPE_MAX_M = 0.45` with the 12–18″ rule of thumb and its sources in the
  comment; `SWING_ASSEMBLY` (what you buy, and `lossKPa: 0` with the reason);
  `SwingConnection` (head id, take-off point, head, meters).
- `DripSystem.swings?` — deliberately NOT `segments`, so a swing can never reach
  the meters-by-class lines, the trench ledger, or `installerScore`.
- `DripInput.emitters[]` gains `at` (where the device really stands) and
  `reachM` (how far short of it the pipe may stop). Absent = the old contract,
  exactly.
- `validateNetwork` reads the relaxation: `reachM` is PERMISSION, not
  obligation. A router that plumbed straight to the cell is checked the strict
  old way; a run that stopped short has to show its own laid polyline passes
  within `reachM` of the device, and that the cell serving it carries the flag.

### The routing (`open-tree.ts`, `taut.ts`)

The open planner is where the relaxation lives — it chooses topology in
continuous space, so a disk is something it can hold a straight run through. The
grid router pins every terminal to its cell whatever `reachM` says; that is the
conservative answer and the fallback, and it is why nothing else in the yard
had to change.

- growth: a head the standing tree already passes within reach of gets no leg at
  all; one that does not gets a leg trimmed `reachM` short of it.
- `bestAttach` now prices the BEND at an attachment (`TWIST_COST`) for relaxed
  builds only — and only the part of the bend the flexible tail cannot take out
  again (`asin(reachM / legM)`). Without this the relaxation makes chaining head
  to head look cheap and a yard comes out as a snake: a little less pipe, a
  great deal more bending.
- `pullThroughDisks`: coordinate descent, fixed sweeps and a fixed candidate
  ring, sliding every relaxed point inside its own disk to the place that costs
  the installer least — meters plus `TWIST_COST` per degree. A move may spend
  only what the corner it removes is worth.
- `snapJunctionsToCells` runs BEFORE the settling, so the swing pipe is measured
  against the geometry that ships rather than against a plan that then has its
  junctions moved underneath it.
- `collapseRelaxedPassThrough` folds a head the run simply passes into the run,
  so a trunk serving a row is one leg rather than one leg per head.
- `taut.ts` gains `servingCell` and `nearestOnLines`: ONE rule for "which cell
  serves a point standing off the pipe", shared by the router, the validator and
  the parts list so they cannot disagree.

### The station (`laterals.ts`, `materialize.ts`)

- `LateralOptions.swing` (default true; false is the pre-ticket control).
- `LateralNetwork.swings` — measured after routing, on the polyline that ships,
  from the point of it that passes closest to the head.
- `LateralHead.col/row` is now the cell the network says serves the head, which
  is what `remediate.ts` and the pressure walk read.
- `MaterializeOptions.deviceAt` may return `at`, so a head glyph is drawn where
  the head stands rather than in the middle of a raster cell.

### The parts list and the check (`bom.ts`, `hydraulic-audit.ts`)

- One `swing joint kit` line, category `device`, counted off the swings
  themselves — one per head that could actually be reached.
- `auditLateral` gains a `swing-reach` violation: a head standing further from
  the pipe than a swing joint reaches. It moves no pressure number; the loss is
  inside the head's own regulated-body allowance and `SWING_ASSEMBLY.lossKPa`
  says so.

### The drawing (`drip-path.ts`, `PlanView.svelte`)

`swingPath` — one quadratic bowed a quarter off the chord, the same one-curve
grammar a swept corner uses. Drawn in Detail only, thin and solid, distinct from
the 19 mm lateral. It REPLACES the old straight riser stub, which was drawn at
all zoom levels; see "concerns" below.

## How it is tested

New: `src/lib/irrigation/the-last-eighteen-inches.test.ts` (28 tests).

- Six heads alternating ±0.3 m about a line ship a lateral with **zero** corners
  and six swing joints, none over 0.45 m; the same row with `swing: false` turns
  through **565°** across four-plus corners and lays more pipe.
- Same run twice: cells, routes and swings all deeply equal.
- `validateNetwork` refuses a network told to serve a head 1.2 m off its pipe.
- Every yard we keep (sample, hilly, Madrona, crescent): one swing per head and
  no more, none over the ceiling, no `swing-reach` finding, one kit per head on
  the parts list, and `auditLateral` returns byte-identical `worstPath` and
  `nodePressures` with the swings stripped out.
- Drip inputs carry no `reachM` and no `at` — a dripper sits on the line.
- The kidney lawn turns strictly less than the same run plumbed to every head,
  measured the way T-021-02 measures it (turning less the grain's own turning).

Whole-suite: `pnpm vitest --project=server --run` 1157/1157; client +
storybook 88/88. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports
only the pre-existing scaffold errors (hooks.server, better-auth demo, drizzle
db, two `CardSlot`/`planner` test-type complaints). Prettier-formatted, tabs, no
new dependencies.

### Existing tests I had to change, and why

Every one of these is an assertion the ticket genuinely invalidates. None is a
weakened check hiding a regression.

- `grain.test.ts` — four golden plan digests. The plans changed.
- `deterministic-supply.test.ts` — the set of places a run may end now includes
  the swing take-off; a relaxed lateral stops there rather than in the middle of
  a head's cell.
- `feed-the-middle.test.ts` — the "buys nothing" control is now the same run
  with `feedPoint: false` rather than a run pinned to cross at the first head's
  cell. A lateral held straight past its heads no longer has to come to that
  cell at all, so the pin was measuring a different run.
- `one-way-in.test.ts` — the per-station cost wall moved from 1.34× to 1.45×.
  The FREE run got cheaper, so the same absolute price of crossing once reads as
  a bigger share of a smaller number. Worst on the sample yard is z-front-s3 at
  ≈1.41.
- `no-run-too-long.test.ts` — the upsize block's yard drops from 400 kPa static
  to 350. At 400 the shorter runs now climb the ladder and come back down again
  with no upsize surviving into the shipped plan, which left that test nothing
  to weigh.
- `laterals.test.ts` — one `LateralNetwork` literal gains `swings: []`.

## What still concerns me

1. **The kidney lawn is a net win, not a clean one.** Total turning over its two
   stations drops (≈286° against ≈298°) and both runs lay less pipe (20.7 m vs
   21.2, 23.4 vs 30.0). But it is s2 that improves enormously (223° → 41°) while
   s1 gets bendier (75° → 245°) for 0.6 m less pipe. The open planner still
   chooses topology on meters with only the attachment bend priced; a fully
   twist-priced build is a bigger change than this ticket, and I stopped short of
   it deliberately. If a reviewer wants s1 straighter, that is the next lever.

2. **Determinism was genuinely at risk and is now pinned by a lattice.** The
   disk search invents thousands of near-duplicate points, and `freespace.ts`
   remembers paths under coordinates rounded to four decimals — so two points a
   hair apart shared one memo entry and a second plan of the same yard in one
   process read answers the first left behind. `POINT_LATTICE_M = 1e-4` snaps
   every point this pass invents onto that same lattice, which makes "same key"
   mean "same point" again. Five consecutive `buildPlan` calls on sample,
   Madrona and crescent now agree byte for byte. **The underlying aliasing in
   `freespace.ts` is still there** for any future pass that invents points off
   the lattice; it may be worth keying that memo at full precision instead.

3. **The riser stub is gone from the calm plan.** The ticket asks for Detail
   only, per S-012, and that is what shipped — but the old straight riser was
   drawn at every zoom, and its comment said it existed so a head half a cell
   off the pipe would not read as floating. At the calm level a head near its
   lateral now has no drawn connection. I think the ticket's call is right (the
   swing is hardware, and hardware lives in Detail) but it is a real change to
   what the plan says at a glance.

4. **The grid router does not read the relaxation.** `reachM` is honoured by the
   open planner only. Where the open plan cannot be honoured — a head on
   un-diggable ground, a leg no chain of passable cells can follow — the run
   falls back to the grid router and every head is plumbed to its own cell, as
   before. That is safe and validates, but it means the win is not uniform
   across a yard, and a reader comparing two stations may find one straight and
   one combed for reasons that are not visible on the drawing.

5. **Out of ticket, uncommitted: `vite.config.ts`.** Mid-run I was asked to cap
   the headless-Chromium CPU draw, so the `client` and `storybook` projects now
   carry `maxWorkers: 2`. It is not a T-023-01-owned file and I did not commit
   it through `lisa commit-ticket`; it is sitting modified in the working tree
   for a human to keep or drop.
