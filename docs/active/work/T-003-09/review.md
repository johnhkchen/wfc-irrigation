# T-003-09 — movable-tap

## What this does

The tap is now a thing you can pick up and put down, and the plan tells you
what that cost. Press **Move the tap** (on the plan's toolbar, or on the tap
glyph itself), every wall in the yard lights up, click where the bib should go,
and the whole plan re-solves through the existing busy path. A dismissible card
then compares the new plan against the old one — pipe, wire, tubing, fittings
and the worst head's pressure headroom, signed, in one plain sentence.

## What changed

### New

- **`src/lib/irrigation/tap.ts`** — the pure half, framework-free.
  - `structureWalls` / `nearestWall` / `nearestOnRing` / `snapTap`: where a tap
    may go. A click within `TAP_SNAP_M` (1.2 m) of a building edge — or
    anywhere *inside* a building, since there are no taps in a living room —
    lands on that edge. Anywhere else stands where it was put and carries
    `SUPPLY_STUB_NOTE`. Spots are clamped to the property line.
  - `tallyPlan`: what a plan costs, in the five figures a move changes. Counted
    off the same materialized parts `billOfMaterials` counts off
    (`stationPipeMeters`, `mainlineM`, the drip and lateral systems' segments
    and fittings, `electrical.wireRuns`) but in **laid** meters rather than the
    5 m rolls the shopping list rounds up to — a card whose numbers only move
    in fives cannot show a two-meter improvement that is really there.
  - `worstHeadMargin` / `tapPressureKPa`: the worst-off sprinkler head, from
    `auditSprinklers` (which runs every head's supply from `yard.poc`, so it is
    exactly the number a tap move moves), against the `SPRAY_MIN_KPA` floor
    `auditLateral` already holds a lateral to. `ASSUMED_STATIC_KPA = 483`
    (70 psi, the Hunter worked example in irrigation-numbers.md) when the yard
    carries no measured supply; the derived working pressure when it does.
  - `describeTapMove`: the signed rows and the one plain sentence —
    "Moving the tap here saves 18 m of pipe and 12 m of wire; the farthest head
    on the front lawn loses 15 kPa of headroom."
- **`src/lib/irrigation/tap.test.ts`** — 18 tests over all of the above.

### Changed

- **`src/lib/irrigation/wfc.ts`** — new `dripTrouble(input)`. `solveDrip`
  returns a bare `null`, which is right for a solver and useless to a person
  looking at a bed with no pipe in it. This names the same pre-checks the
  solver refuses on — `nothing-to-water`, `source-blocked`, `unreachable`,
  `too-far` (with the run and the budget in meters) — off the same BFS from the
  same source, so the two can never disagree. Purely additive; the solver is
  untouched.
- **`src/lib/planner.svelte.ts`** — `tool` gains `'move-tap'`; `moveTap`,
  `dismissTapDelta`, `zoneTroubles`, the `tally` and `tapDelta` deriveds, the
  `tapBefore` / `tapNote` state, and the module-level `dripTroubleNote`.
  `moveTap` snapshots the old plan's tally while the old hardware is still
  standing, then goes down the ordinary `#editYard` → `requestRebuild` path.
  `tapDelta` is *derived*, not stamped at the moment of the move, because the
  new plan does not exist yet when the tap lands — the solve is a frame behind.
  `setYard` clears both.
- **`src/lib/components/PlanView.svelte`** — the "Move the tap" toolbar chip
  and its hint; the tap glyph as a button (`aria-pressed`, Enter/Space); the
  walls drawn dashed in the primary while the tool is in hand; plots and open
  ground answering clicks and Enter as tap positions with their own aria
  labels; the delta card. The right-hand cards (delta, "No pipe can get there")
  now share one flex column instead of pinning to opposite corners — on a short
  board they overlapped, and the top one swallowed clicks meant for the bottom.
- **`src/lib/components/ZoneCard.svelte`** — a "No pipe can get there" block
  per zone, from `planner.zoneTroubles`, icon + word (never color alone).
- **`src/lib/irrigation/ingest/geojson.ts`** — a Point now marks the tap on
  `properties.kind === 'poc'` **or** a plain `properties.poc` flag (the
  spelling the ticket names), tolerant of `true` / `"yes"` / `1` like the other
  flags.
- **`src/lib/index.ts`** — exports for both new modules.

## How it is tested

- `pnpm vitest --project=server --run` — **521 passed**, 38 files. New: 18 in
  `tap.test.ts`, 6 in `wfc.test.ts` for `dripTrouble`, 1 in `geojson.test.ts`
  (`properties.poc`), 1 in `svg.test.ts` (a moved `data-poc` is followed on
  re-import).
- `pnpm vitest --project=client --run` — **30 passed**. New: 12 in
  `planner.svelte.test.ts` (snapping, open ground with its note, the yard
  swapped not edited, the no-op move, the delta once the pipe is laid, a move
  that cannot be routed surfacing on the zone it hurt, `dripTroubleNote`), 4 in
  `PlanView.svelte.test.ts` (the affordance, a wall placement priced end to
  end, the open-ground note, Escape).
- `pnpm check` — 11 errors in `src/`, all pre-existing, all in the unused
  drizzle/better-auth scaffolding (`hooks.server.ts`, `lib/server/**`,
  `routes/demo/**`). None in `src/lib/irrigation`, `src/lib/components` or the
  planner. The rest of the count is `.svelte-kit` build output, as CLAUDE.md
  notes.
- `pnpm build` — clean.
- Prettier: every touched file formatted (tabs). `eslint` on the touched files
  reports one pre-existing unused variable in `wfc.ts` (`nonEmitter`, line 739)
  that predates this ticket and sits outside the added code.
- No new npm dependencies. No `Math.random`.

## What still concerns you

1. **Two commits of this ticket's planner work landed under another ticket's
   message.** `T-010-03` was running on the same branch and its
   `T-010-03: a yard picker in the header` commit (`43700e6`) swept in my
   in-flight edits to `src/lib/planner.svelte.ts` and `src/lib/index.ts` — they
   are on the branch and correct, but attributed to the wrong ticket. That is a
   missing `depends_on` edge in the DAG: T-003-09 and T-010-03 both own
   `planner.svelte.ts` and `index.ts`. Worth an edge before the next pair of
   tickets touches that file together. Nothing here needs fixing in the code.
2. **Drip zones are left out of the pressure figure on purpose.** A dripper
   sits downstream of its own regulator, so what it sees is set by the kit, not
   by where the tap is; putting it in the delta would be a number that does not
   move for a reason nobody could see. Sprinkler heads carry the whole
   pressure story on the card, which is what the ticket asks for
   ("worst-head").
3. **`auditSprinklers` runs every head's supply as a straight line from the
   tap**, not down the routed lateral — that simplification is documented in
   `hydraulic-audit.ts` and predates this ticket. It is pessimistic for heads
   near the tap and honest for the far ones, which are the ones the card names,
   and it is monotone in tap distance, so the sign of the delta is right even
   where the magnitude is conservative.
4. **"Round-trips" is read as the import direction.** All three readers already
   carry a tap (`data-poc`, `properties.kind === 'poc'`, canonical `water`);
   this ticket adds the `properties.poc` spelling the ticket names and a test
   per format that an explicitly-placed tap is honored. There is no export path
   anywhere in the app to write a yard back out, so building one would have
   been new scope; a yard whose tap has been moved is re-imported correctly as
   soon as the marker in the source says where it is.
5. **The tap-move card is held back while `busy` is true.** Until the solve
   lands it would be comparing the old plan with itself; a card that says
   "nothing changed" and then changes its mind reads worse than a card that
   waits half a second.
