# T-025-02 — the hose zone

## What this is

Below buried pipe there is a service tier the planner did not know about. A
hose travels overland — across the concrete, over the lawn — and hangs back on
its hook, so a pocket of dirt no trench will ever reach can still be watered
honestly off a bib within hose reach. T-025-01 refused those pockets; this
ticket answers them, and leaves the refusal exactly where it still belongs.

The load-bearing idea is in one sentence: **the far end of a hose is a tap
standing on the patch.** A hose zone is planned off that virtual tap by the
same orchestration every yard goes through, which is why the water report, the
audit, the stations, the program and the electricals all see a normal system on
normal ground with no new code in any of them.

## Files

**New**

- `src/lib/irrigation/hose.ts` (~570 lines) — the whole tier:
  - `HOSE_LENGTH_M = 7.6` (25 ft), `Yard.hoseLengthM` override, `HOSE_SOLD_LENGTHS_M`
    (25/50/75/100 ft) and `boughtHoseM` — the coil the run buys, not the run.
  - `walkableYard` / `walkableSpace` — the yard as a person carrying a hose end
    sees it: structure plots are the only obstacle, concrete and lawn and beds
    are not, and every meter is priced at par (no edge-follow discount, which is
    a trench's preference and not a hose's). Clearance is the free space's own.
  - `hoseReach`, `walkableNear`, `reachIsland` — reach is the shortest WALKABLE
    path, never a straight line. `reachIsland` lands on a cell of the island
    itself, tries cells in ascending straight-line order and stops when the next
    candidate's straight line already beats the best walk — a walk is never
    shorter than the line it spans, so the answer is exact rather than sampled.
    A bib written down on the wall is stood on walkable ground within 1 m and
    the snap meters are charged to the hose.
  - `patchDemand` / `isSmallPatch` — `HOSE_SMALL_AREA_M2 = 8`,
    `HOSE_SMALL_LITERS_PER_WEEK = 60`, liters taken off the same
    `TARGET_MM_PER_WEEK` the water report grades against.
  - `kitVsTrench` — the sum on the T-022-01/T-024-01 model: hose on grade at
    `SURFACE_COST_PER_M` plus `HOSE_KIT_SETUP` (2), against `TEE_IN_ASSEMBLY`
    (25) plus the diggable meters at `DIG_COST_PER_M` (doubled under
    `MIN_MACHINE_PASS_M`) plus `PASS_SETUP_COST` (4). No diggable route means
    `Infinity`, which is the arithmetic form of "pipe is impossible".
  - `hoseRunFor` / `hoseRuns` — the decision, per island: no tap and inside
    reach, or small **and** the kit actually wins. Everything else returns null
    and stays refused.
  - `hoseZoneFor` — the plan object: `hoseTap` (the hose end, flow capped by the
    timer body), `hoseKitFor` (sized by the patch's plants, or by its area at 2
    outlets/m², rounded up to a box you can buy), `hoseSchedule` (days straight
    off `defaultProgram`, the same soil clock every other zone uses), `hoseBom`
    (three lines: coil, timer, kit — no pipe by the meter and no trench),
    `hoseStationLabel` ("east bib — hose zone, manual hookup").
  - `hoseNote` — both branches carry their arithmetic in plain words.
- `src/lib/irrigation/the-hose-zone.test.ts` — 40 tests.

**Modified**

- `types.ts` — `Yard.hoseLengthM?`, `IslandSystem.hose?: HoseZone`,
  `IrrigationPlan.hoseZones?`. Type-only import of `HoseZone`, same as the six
  type-only imports already there.
- `plan.ts` — `planIslands` asks the hose tier before it asks for a tap. A run
  found means the patch is planned off `hoseTap`, `wired: false`, notes from the
  zone; `assertIslandBound` is re-asked of it exactly as of a piped island.
  `mergeSystems` gathers `hoseZones` onto the plan.
- `linework.ts` — `HOSE_LINEWORK`: warm gray, half the mainline's weight,
  **dotted** (`HOSE_DOT_M`) where buried pipe is dashed, so the two can never
  read as the same kind of thing. `HOSE_LEGEND_WORDS = "hose run — not buried"`,
  `hosePath`.
- `index.ts` — the above re-exported.
- `planner.svelte.ts` — `hoseRuns` derived from the GROUND (islands + reach),
  not from a solved plan, so the hose is drawn the moment a partitioned yard is
  loaded. Empty on an ordinary yard.
- `PlanView.svelte` — a `hose-layer` group under the pipes layer, in the Plan
  view, drawn before every buried run.
- `Legend.svelte` — the hose row, shown only when the plan is drawing one.

## Tests

`pnpm vitest --project=server --run` — **76 files, 1294 tests, all green**
(1254 before; the 40 new ones are all in `the-hose-zone.test.ts`).

Covering, in the ticket's own order:

- Reach: 25 ft by default, per-yard override, coil rounding, a straight walk
  across the full width of the concrete path, `walkableYard` keeping nothing but
  structures, a run going round a shed rather than through it — **sampled at 40
  points per segment along the whole polyline**, none inside the ring — and the
  nearest landing being a cell of the island it was asked about.
- Constructed island with no tap, inside reach: a whole hose zone, planned off a
  hose-bib tap standing at the landing, drip nets laid, no over-capacity
  findings, the three BOM lines and no others, the schedule
  (`water Sundays and Wednesdays, 25 minutes on the kit`), **water on the
  heatmap** (`litersPerWeek > 0`, `avgMm > 0`), the station label, a battery
  timer with no wire runs, and `plan.hoseZones` gathering it.
- The same island past 7.6 m: the T-025-01 refusal note, matched against the
  same regex the T-025-01 suite matches it with, `hose` undefined and
  `hoseZones` absent.
- Smallness: a 3 m² bed wanting 45 L/week with its own bib picks the kit,
  `kitWins`, the kit cost re-derived independently in the assertion, and the
  note carrying both sides of the sum. The same island grown to 30 m² is not
  small and gets no run.
- Linework: dotted not dashed, half the mainline's width, the legend words
  distinct from every pipe row, and `hosePath` drawing the walk corner for
  corner.
- Regression gate: the sample, madrona and crescent yards put nothing on a hose,
  and the sample yard plans with `systems` and `hoseZones` both absent — the
  other 1254 tests stand on that.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — 11 errors in `src/`, all
of them the pre-existing scaffold complaints (`hooks.server.ts`,
`lib/server/**`, `demo/better-auth/**`, two `.svelte.test.ts` files). None in
any file this ticket touched. `svelte-check` likewise. Prettier clean (tabs),
eslint clean, no new npm dependencies.

## What still concerns me

1. **The hose tier only fires on a partitioned lot.** `buildPlan` short-circuits
   a one-island yard to the pre-island path, which is what keeps every shipped
   fixture byte-for-byte — so a tiny SINGLE-island yard never sees the smallness
   rule even where a kit would plainly beat trenching. Deliberate, and I would
   not have traded the regression gate for it, but it is a real gap and probably
   its own ticket.

2. **The patch's own header is still planned as pipe.** Off the virtual tap the
   ordinary orchestration runs, so the manifold may place a short valve box and
   a few meters of run inside the patch. That is honest for a large no-tap
   island; on a 3 m² kit patch it is more plumbing than a boxed kit contains.
   The three hose BOM lines are clean of it, but that island's own parts list is
   not. Worth a look before this ships to a customer.

3. **`hoseBom` is not folded into `billOfMaterials`.** It hangs on the
   `HoseZone`; a caller assembling one whole-property list has to concatenate
   `plan.hoseZones.flatMap((z) => z.bom)`. Left that way because
   `billOfMaterials` takes a plan and materialized systems and a hose zone is
   neither, but it is a seam somebody will trip on.

4. **The drawing is ahead of the app.** `PlanView` and the legend draw hose runs
   correctly, but the app's solve path (`planSteps` via `solve.ts`) is still
   single-system as of T-025-01 — islands never reach the UI's parts list or
   station cards. So `planner.hoseRuns` is derived from the ground on purpose,
   and the hose LINES appear on a partitioned yard while the hose zone's parts
   and schedule do not yet. That is T-025-01's gap widened by one more thing
   waiting on it, not a new one.

5. **Three constants are reasoned rather than sourced.** `HOSE_KIT_SETUP = 2`,
   `HOSE_KIT_DRIPPERS_PER_M2 = 2` and `HOSE_KIT_PLANT_SIZES` are argued at
   length in their doc comments against the numbers already on the shelf
   (`PASS_SETUP_COST`, header spacing, shelf kit sizes), but nothing was added to
   `docs/knowledge/irrigation-numbers.md` — that file is not owned by this
   ticket. `HOSE_LENGTH_M` and `HOSE_SOLD_LENGTHS_M` are the plain retail
   figures and are cited as such.

6. **`reachIsland` is O(cells × visibility) in the worst case.** The
   straight-line prune makes it cheap in practice (it stops at the first few
   candidates), but an island whose nearest cells are all walled off would walk
   the whole component. No yard in the suite does; a pathological one could.
