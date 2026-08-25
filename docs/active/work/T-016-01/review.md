# T-016-01 — one-way-in

Supply now crosses onto the ground a zone waters at **one cell per piece of that
ground**, chosen before the run is routed and enforced by the router rather than
checked afterwards. On the sample yard the three front-lawn runs that used to walk
in two, three and four times now walk in once; the Madrona courtyard's four ways in
collapse to one and get **cheaper** doing it (installer score 74.8 → 52.4).

One acceptance criterion did not survive contact with the yards — the claim that a
single portal never costs more than three. See **The one criterion that failed**.

## What changed

**New — `src/lib/irrigation/portals.ts`**

- `zoneAreas(grid, passable, yard, plotIds)` — rasters a zone's plots onto the
  routing grid and cuts the diggable result into 4-connected areas. A lawn split by
  a paved walk is two areas; an L-shaped lawn wrapping a patio is one.
- `planPortals(input, areas)` — per area, the boundary cell minimizing
  **(hops from the valve, walked outside the zone) + (worst hops from that cell to
  anything thirsty inside the area)**, ties to the lowest row-major index. An area
  with nothing to water is sealed; an area no single cell can serve is left open
  with the reason in `notes`.
- `gateAllows(gate, i, j)` — the rule the router reads. Entering an area is allowed
  at its portal and nowhere else. **Leaving is free**: a run that pops off the lawn
  to feed a head standing on its lip has not opened a second way in, and whether
  that head's own cell counts as "on the grass" is a half-meter raster's opinion.
  What the rule forbids is coming back.
- `boundaryCrossings` / `crossingsByArea` / `crossesOnce` — the audit, read off a
  finished network (bands give the direction), which is what the tests walk.
- `withoutGate(input)` — the same input with no rule on it, for every arm that is
  measuring something else.

**Changed**

- `wfc.ts` — `DripInput.portals?: PortalGate`. Routing only; no validator, no hard
  rule and the sampler itself read it.
- `steiner.ts` — `RouteState` takes the gate and refuses gated steps in the greedy
  build and the refinement sweeps alike. `routeSupply` gained the policy: **lay the
  run free first**, and only re-lay it under the gate when the free run crossed onto
  that ground more than once. That is what keeps the rule from costing meters on the
  runs it has nothing to say about. If the gated run cannot be laid at all, the free
  one ships with the reason in its notes. The `wfc` router arm is handed
  `withoutGate` — the sampler cannot obey a portal, and half-obeying (its Steiner
  bound gated, its samples not) would leave it answering neither question.
- `laterals.ts` — `buildLateralInput` attaches the gate; `LateralOptions` gained
  `zones` (which plots the station's zone owns; falls back to the plots its own heads
  stand in) and `portals?: boolean` (test-only off switch).
- `plan.ts` — `PlanOptions.portals?: boolean`, zones passed to `routeLaterals`, and
  drip zones gated. For an in-bed emitter field the three candidate layouts are laid
  free and then held to the rule as a filter — only the deterministic router can be
  *told* where to cross, so where all three walk in twice it lays a fourth candidate
  under the gate.
- `taut.ts` — `selfParallelStretches(net, {yard, withinM, keep})`: where one network
  runs beside itself, measured taut, with the neighbourhood of a junction the two
  runs share excluded (the two sides of one tee are touching by construction).

**Tests**

- New `src/lib/irrigation/one-way-in.test.ts` (29 tests): area cutting, the portal
  choice and its tie-break, the gate's in/out asymmetry, all three yards audited
  network by network, self-parallelism on the back lawn and the fence bed's supply,
  the cost of the rule, the hydraulic audit, determinism.
- Four existing files now take their inputs through `withoutGate` where they measure
  something else — `wfc.test.ts` and `straight-through.test.ts` (sampler vs router,
  turn price vs no turn price), `installer-cost.test.ts` (two price lists), and
  `deterministic-supply.test.ts` (WFC-primary vs deterministic, now compared against
  the same plan with the rule off). A rule that re-routes only the arm that happens
  to break it would have those arms answering different questions.

## Verification

- `pnpm vitest --project=server --run` — **49 files, 728 tests, all green**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the eleven
  that remain are the pre-existing scaffold ones (auth/db/`$app/env/private`, two
  svelte component tests), identical before and after this change.
- `prettier --check src/lib/irrigation` clean; `eslint` adds no new findings (three
  pre-existing unused-symbol errors in `steiner.ts`/`wfc.ts` are untouched).
- No new dependencies, no `Math.random`, `validateNetwork` unweakened and asserted
  green on every routed network of all three yards.

## The one criterion that failed

> Tubing, fitting count, and `installerScore` for every reworked network come out ≤
> the pre-change control (same seeds, control in test) — one portal should never cost
> more than three.

It is not true on these yards, and the evidence is pinned in
`src/lib/irrigation/one-way-in.test.ts` (`what one way in costs…`). Measured per run,
gate off vs gate on, same seed:

| run | ways in, before | score before → after |
| --- | --- | --- |
| Madrona `z-courtyard-s1` | 4 | 74.8 → **52.4** |
| sample `z-front-s1` | 3 | 92.9 → 106.7 |
| sample `z-front-s2` | 2 | 80.5 → 92.0 |
| sample `z-front-s3` | 4 | 118.8 → 150.8 |
| crescent `z-kidney-lawn-s1` | 3 | 69.5 → 72.0 |
| crescent `z-kidney-lawn-s2` | 3 | 75.2 → 79.9 |
| everything else (17 runs) | 1 | unchanged, to the meter and the fitting |

The second entry into the sample yard's front lawn is not a redundant approach: the
control runs a header *outside* the grass along its south edge and stubs two trunks
up into it, which is both a real install pattern and a cheaper tree. Bringing one
pipe in and combing off it costs about three more tees. `installerScore` prices a tee
at 8 and has **no term at all for cutting into a lawn twice**, so on that score the
rule can only ever look like a loss on the runs it changes. Adding such a term is a
scoring change of the kind T-016-02 is already opening the objective for; it is not
in this ticket's scope and I did not smuggle it in.

What I did instead is bound the damage: a run is laid free first and only re-laid
under the gate when it genuinely walked in twice, so every already-obedient run ships
byte-identical to the control (asserted), and the moved runs are held to a ceiling of
1.5x the free run's score (worst observed: `z-front-s3` at 1.44x on the bare input,
1.27x in the plan where trench sharing helps).

Exhaustively sweeping every candidate portal by installer score, rather than by the
criterion's own metric, does not rescue it either: the best possible single entry for
`z-front-s1` scores 91.5 against the control's 87.8. The cost is the rule's, not the
metric's.

## Other things a reviewer should know

- **"Exactly 1 per zone" is enforced as one per contiguous AREA of the zone, per
  supply network.** Per network because the ticket's own context says so ("this is
  about ONE network being disciplined with itself") and because a zone with three
  valves needs three pipes. Per area because a zone with four tree wells or a lawn
  cut in two by a paved walk cannot be entered once in any physical sense; each
  extra way in is one per separate piece of ground and is named in the network's
  notes ("z-trees waters 4 separate areas, and its supply crosses into each of them
  at exactly one cell"), which is the explicit justification the criterion's escape
  hatch asks for. No hydraulic second portal exists yet — that stays T-016-03's.
- **The self-parallel criterion passes and passed before.** No lateral network on any
  of the three yards lays two of its own runs within a cell of each other for more
  than 3 m — the shipped ones and the control both measure 0.00 m. The near-parallel
  runs visible in the render are *between* a zone's stations, not within one network,
  and the criterion is written "within one network". The new measure is not vacuous:
  it finds 17.1 m of parallel run inside the fence bed's own serpentine lattice,
  which is why the fence-bed assertion is scoped to the pipe outside the bed (its
  supply), exactly as the criterion words it.
- **The gate rides on `DripInput`.** Any caller that builds a station input and routes
  it now ships the same run the plan ships. That is deliberate, and it is why the
  four comparison test files had to say out loud that they want the free run.
- Routing a non-compliant run costs a second `routeSupply` (which includes a full WFC
  comparison solve). Six runs across three yards pay it; the server suite went from
  ~18 s to ~19 s wall clock with the new file's 30 s on top.
