# T-009-02 — mainline and trench truth

## What changed

**New: `src/lib/irrigation/manifold.ts`** (+ `manifold.test.ts`). The module that
owns "how far is it, along the ground, from the tap to this valve?".

- **Valve boxes.** At most two (`MAX_VALVE_BOXES`), four solenoids each
  (`VALVES_PER_BOX`). Candidate cells are diggable, reachable by a trench from
  the tap (`reach.ts`), and between `MANIFOLD_MIN_TAP_M` (1 m — room for the
  backflow assembly) and `MANIFOLD_NEAR_TAP_M` (6 m) of it. The pair chosen
  minimises a straight-line estimate of the whole dig: mainline out, plus each
  station's run home from the box it lands in. Stations are then assigned to the
  nearer box, strongest preference first, respecting box capacity.
- **Mainline.** Class `mainline` (25.4 mm inside, buried), routed by `solveDrip`
  one leg at a time with exactly one must-reach cell: tap → `box-1`, then
  `box-1` → `box-2`. The backflow preventer sits at the tap end of the first leg.
- **Trench raster.** `trenchGrid` / `cellCenter` / `nearestDiggableCell` moved
  here from `laterals.ts`, so mainline and laterals lay on the same cells and
  "shared trench" means something. `LATERAL_CELL_M` now reads `TRENCH_CELL_M`.
- **`sharedTrenchM(grid, nets)`** reduces runs to cell-to-cell edges and counts
  the set — a meter two runs both follow is dug once. Networks on a different
  raster (drip nets have their own grid; dripline in a bed is not trench) are
  skipped rather than guessed at.

**`laterals.ts`** — a station's run now opens at the valve box its own solenoid
sits in (`LateralOptions.manifold`). Without a manifold it falls back to the old
"diggable cell nearest the tap", so a caller holding only a station list can
still route.

**`electrical.ts`** — wire is `trenchPathM(manifold, stationId) + WIRE_SLACK_M`,
never `|poc − valve|`. `WireRun` gained `trenchM`; `valveAt` is now the box, not
the nearest head / drip source cell. `planElectrical` takes `opts.manifold` and
places one itself if a caller has not got one, so nobody gets crow-flies wire
back by forgetting an argument. The 18 AWG limit check is untouched.

**`hydraulic-audit.ts`** — new `auditLateral(system, yard, valveKPa)` walks a
materialized lateral from the valve out, Hazen-Williams (C = 140 off
`lateral-19mm`) plus 9.8 kPa/m elevation, on the flow `hydraulic-flow.ts`
accumulated per segment. Violations: `flow-cap` when a segment carries more than
its class is rated for, `end-of-run` when the worst (hydraulically farthest)
head sits under the new `SPRAY_MIN_KPA = 207`. `auditDrip`'s tree walk was
extracted into a shared `walkFromKit` — same numbers, one implementation.

**`bom.ts`** — `billOfMaterials(plan, systems, supply?)`. `SupplyParts` carries
the materialized laterals and the manifold; `stationPipeMeters` breaks 19 mm
lateral and mainline out per station and those figures ride in the `spec` of
their lines. New `trench` line (category `pipe`, unit `m`) quoting shared meters
once with the note "pipe and wire share the trench". Lateral fittings and swept
bends are counted; lateral *devices* deliberately are not — they are the heads,
already bought off the layouts.

**`plan.ts` / `types.ts`** — `IrrigationPlan` gained a required `manifold`. The
manifold is placed BEFORE the laterals are routed, because a lateral has nowhere
to start until its box exists.

**`planner.svelte.ts` / `index.ts`** — the store holds the manifold, passes it to
`planElectrical`, materializes `lateralSystems`, and feeds both to the BOM.

**Touched only to add the new required field:** `audit.test.ts`,
`bends.test.ts`, `headworks.test.ts` (and the hand-built plan in `bom.test.ts`)
now carry `manifold: emptyManifold(yard)` in their `IrrigationPlan` literals.

## How it is tested

`pnpm vitest --project=server --run` — **36 files, 483 tests, all green.** The
full run (browser project included) is **42 files, 509 tests, green**.
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports nothing in
`src/lib/irrigation`, `src/lib/planner.svelte.ts` or `src/lib/index.ts`;
`svelte-check`'s only `src/` complaints are the pre-existing better-auth / db /
demo scaffolding CLAUDE.md says to leave. Prettier-clean (tabs). No new deps.

New coverage:

- `manifold.test.ts` (20 tests) — box count rule, boxes diggable and inside the
  standoff band, every station placed exactly once, both mainline legs pass
  `validateNetwork` against the yard (not the mask) and lay no pipe on
  un-diggable ground, one must-reach cell and 25 mm pipe, backflow at the tap
  end, determinism, `trenchPathM` never shorter than the crow and additive
  across legs, `sharedTrenchM` under the summed pipe and exact for a single run,
  laterals opening at their own boxes, an all-paving yard and a yard with no
  valves both saying so in words, and the **sample yard end to end**: every
  station audited with any violation named (station id, part, plain sentence),
  billed pipe within 10% of the pipe the solver laid (two independent paths —
  materialized segment lengths vs `net.tubingM`), and the trench quoted once.
- `electrical.test.ts` — asserts `wire == trenchPathM + slack` for every run, that
  the trench is never shorter than the crow and is strictly longer for at least
  one run, that a drip valve is in a box and NOT at its network source cell, and
  that the no-manifold call still measures along a trench.
- `hydraulic-audit.test.ts` — the walk starts at the valve, the worst head is a
  real head at more pipe than the straight line to it, comfortable at 400 kPa and
  flagged at 207, a hand-built over-capacity run flagged `flow-cap`, terrain
  moves the answer, and an empty system copes.
- `bom.test.ts` — per-station lateral meters, only 19 mm counted, the list
  unchanged when no supply is handed in, and heads not bought twice.
- `laterals.test.ts` — the run opens at the box with a manifold, at the nearest
  diggable cell without one.

Sample-yard figures for reference: two boxes at 1.1 m and 5.7 m from the tap,
mainline legs 1.5 m and 4.5 m, wire runs 3.5 m and 8 m, 362.5 m of 19 mm lateral
laid in 225.5 m of shared trench, all six sprinkler stations passing at 300 kPa
with worst-head pressures 275–297 kPa.

## What still concerns me

1. **`src/lib/planner.svelte.ts` was contested.** Another thread (T-009-03, lateral
   rendering) had uncommitted edits to it in the working tree — a new
   `layers.pipes` toggle — and `lisa commit-ticket` commits whole paths, so that
   hunk rode along in my commit. My change to the file was mandatory (the new
   required `IrrigationPlan.manifold` field), so leaving it out would have left
   `HEAD` failing typecheck. Worth a reviewer's eye, and it is a missing
   dependency edge between T-009-02 and T-009-03.
2. **A drip valve's supply line is not routed.** Its solenoid now sits in a box
   near the tap, as the ticket asks, but the pipe from that box out to the drip
   network's source cell (where the control-zone kit stands) is not modelled —
   so the drip zones' own supply run is still missing from the pipe meters. The
   ticket scopes the audit to sprinkler laterals, so nothing reads it yet, but a
   parts list that ships to a customer will want it.
3. **Box placement is scored on straight lines, not routed ones.** Scoring every
   candidate pair by actually solving would be thousands of solves to place two
   boxes. Documented in the module; the estimate has not moved the choice on the
   yards I looked at, but a yard with a wall between the tap and the open ground
   could in principle place a box the routed cost would reject.
4. **`auditSprinklers` is still there.** It is the straight-line approximation
   over a bare `SprinklerLayout`, which is the only thing available when a zone's
   heads are placed but not yet routed. Nothing in the app calls it; if that stays
   true it is a candidate for deletion in a later ticket.
5. **`SPRINKLER_LATERAL_CLASS` still says `mainline`** inside `auditSprinklers`,
   which now reads a little oddly next to a real mainline class. Left alone
   rather than changing numbers that ticket did not ask about.
