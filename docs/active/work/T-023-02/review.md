# T-023-02 — when a tree falls

Repairs are now costs and reports rather than hopes: the ground round a trunk is
priced, junctions have room to be dug out, every run says how findable it is, and
the plan says what one break takes down.

## What changed

### New modules

- **`src/lib/irrigation/risk.ts`** — the tree-risk price.
  `TREE_RISK_RADIUS_FACTOR = 2`, `RISK_COST_FACTOR = 1.6`, `treeRiskDisks(yard)`
  (a `tree-well` plot's own ring radius, doubled), `riskCellMask` for the cell
  router, `riskFor(yard, grid, factor)` (a per-run `RunRisk`, cached),
  `networkRiskM`, `riskNote`, and `withoutRisk` — the control helper, a sibling
  of `withoutGate` in portals.ts. `paysRisk(cls)` is the one place the drip
  exemption is decided, off `pressureDomain`; the module comment explains at
  length why surface-laid dripline pays nothing.
- **`src/lib/irrigation/repair.ts`** — room to work, findability, blast radius.
  `MIN_JUNCTION_SPACING_M = 0.6`, `junctionsOf`, `junctionSpacingProblems`,
  `validateJunctionSpacing`, `validatePlanJunctionSpacing` (validator-family:
  a list of plain sentences, empty when clean), `spaceJunctions` (the
  enforcement), `findability` / `planFindability` / `findabilityNote`, and
  `blastRadius(plan)` / `blastRadiusLine`.

### Wired in

- **`laying.ts`** — `layingCostPerM` multiplies a pressurized meter whose middle
  falls inside a risk disk by `RISK_COST_FACTOR`. Drip is untouched.
- **`freespace.ts`** — `FreeSpaceOptions.riskFactor` (default 1, i.e. exactly the
  space that shipped before). Legs are quoted with the meters of them inside a
  disk charged at the multiplier; the cache key carries the factor. A cheap
  segment-to-trunk rejection keeps the graph build's cost where it was.
- **`steiner.ts`** — the cell router charges `riskStepCost(input)` (an integer,
  `round(OPEN_COST × (factor − 1))` = 6) per step into a risk cell; `stateScore`
  carries the matching term so a refinement sweep cannot undo a detour the
  greedy build paid for; the open-vs-grid choice is judged on risk-weighted
  meters; and every pressurized run writes one `tree risk:` note, measured
  against a risk-blind control route laid only where a tree is near enough for
  the answer to differ.
- **`wfc.ts` / `open-tree.ts`** — `DripInput.risk` carries it to both routers.
- **`manifold.ts` / `laterals.ts` / `tap-in.ts` / `plan.ts`** — `riskFactor`
  option, default `RISK_COST_FACTOR`, threaded so a test can stand up the
  pre-risk control with `buildPlan(yard, zones, { riskFactor: 1 })`.
- **`materialize.ts`** — returns `spaceJunctions(...)`, so the fittings that
  actually get bought have room around them.
- **`audit.ts`** — `renderAuditReport(findings, stationIds, plan?)` gains an
  optional third argument; with a plan it opens with a `## The whole yard`
  section carrying the blast-radius line and the mainline's findability note.
  Called the old way it renders exactly what it rendered.

## What it does to the yards

Measured shipped against the pre-risk control (`riskFactor: 1`, same seed):

| yard | pressurized m inside a risk disk | install cost (m-equivalent) |
|---|---|---|
| sample | 0.00 → 0.00 | 1352.9 → 1352.9 (0.00%) |
| madrona | 11.30 → 7.80 | 1081.9 → 1054.9 (**−2.50%**) |
| crescent | 0.00 → 0.00 | 367.7 → 367.7 (0.00%) |

Madrona's `z-courtyard-s1` and `z-back-lawn-s1` come out from under the fig and
the plum entirely; `z-front-lawn-s2` takes 2.0 m out from under the madrona for
0.5 m more trench and says so; `z-back-lawn-s2` pays 4.0 m knowingly, because
the plum has heads on the far side of it. Pragmatism stayed cheap: the yard got
*cheaper*, well inside the 8% the ticket allows.

Junction spacing: before this ticket the fixtures carried six stacked pairs
(sample `z-bed`, `z-trees`, `z-front-s3`; madrona `z-west-bed`; crescent
`z-wall-trees` ×3), the closest 0.40 m apart. `validatePlanJunctionSpacing` is
now green on sample, madrona and crescent.

Findability: the crescent mainline follows the house wall for 99.6% of its run
(the ticket asks ≥ 60%).

## How it is tested

`src/lib/irrigation/when-a-tree-falls.test.ts`, 23 tests:

- the constants and the disk geometry; `paysRisk` per pipe class; the ×1.6 on
  `layingCostPerM` for pressurized pipe and the absence of it for drip; the cell
  mask agreeing with the disks point for point; `withoutRisk` not mutating.
- sample and madrona against the pre-risk control: risk meters never increase,
  install cost within 8%, one `tree risk:` note per pressurized run, at least
  one run out from under a disk it used to cross (with the delta in its note),
  and at least one run that pays knowingly and says so.
- the spacing check's own teeth (0.40 m apart complains and names both, 0.60 m
  does not), then all three fixtures re-solving clean.
- findability: report shape, the crescent ≥ 60% assertion, the note wording.
- blast radius: every non-mainline segment kills at most one zone; the critical
  meters are real, are the *first* trunk meters, and are shorter than the whole
  main; the one-line summary, and its appearance in the walk-through only when
  a plan is passed.
- determinism: two builds agree on risk meters, blast radius and findability.

Whole suite: **`pnpm vitest --project=server --run` — 72 files, 1180 tests, all
green**, 122 s against a 106 s baseline. `pnpm exec svelte-kit sync && pnpm exec
tsc --noEmit` reports nothing new (the ~4.5 k errors are the pre-existing
`.svelte-kit` scaffold noise CLAUDE.md documents; `src/lib/irrigation` is clean).
`prettier --check src/lib/irrigation` clean; `eslint` reports only the five
pre-existing unused-symbol errors already on `main`.

## What I changed in other tickets' tests, and why

Four existing tests moved. None of them lost a tooth, but a reviewer should look
at them:

1. **`grain.test.ts`** — the four byte-for-byte plan hashes are repointed, with a
   comment saying what moved: a `tree risk:` note on every pressurized run (which
   moves all four yards whether or not their pipe moved), the pipe that really
   did move on sample and madrona, and the junction nudge's centimeters.
2. **`straight-through.test.ts`, `installer-cost.test.ts`, `wfc.test.ts`** — these
   three route ONE input under two price lists (turn cost vs none, installer vs
   surveyor, parallel-run penalty vs none). A second price in the same fan-out
   moves both arms and leaves neither answering the file's question — exactly the
   reason those files already strip the portal gate with `withoutGate`. They now
   strip the tree-risk price the same way, with `withoutRisk`. Without that,
   `straight-through` loses its per-run "no run gains a bend" tooth on
   `z-front-s1` and the other two land on ties.
3. **`materialize.test.ts` and `laying.test.ts`** — these assert that the
   materialized meters equal the raster's taut meters exactly.
   `spaceJunctions` moves a fitting a few centimeters along its own pipe, so
   that equality is now an equality *to within the nudge*. Both are bounded by
   `MIN_JUNCTION_SPACING_M × junctions`, and `materialize.test` additionally
   pins that a system with nothing to space is still exactly equal. The observed
   divergence is 0.0011 m on one drip net and 0.048 m over the sample yard's
   whole parts list.

## Concerns

- **The AC says "mainline"; the evidence is on the 19 mm laterals.** On neither
  the sample yard nor madrona does the *mainline* cross a tree risk disk — not
  before this ticket and not after. On both, the trees stand out in the lawns
  and the main runs from the tap to the boxes beside it. The runs that actually
  had the choice to make are the other pressurized pipe on the plan, the
  sprinkler laterals: same class of decision, same trench, same multiplier, same
  notes. That is what the "routes a pressurized run around a disk it used to
  cross" test asserts, and it is recorded as a note on this ticket.
- **1.6 needs the cell router to bite.** With the multiplier priced only in the
  free-space router, no fixture detoured at all: the runs that cross disks are
  laid by the grid router, and the knee where a free-space-only price starts
  buying detours is somewhere between ×3 and ×5. Pricing the risk cell in the
  Dijkstra fan-out (and in `stateScore`, so a sweep cannot undo it) is what makes
  1.6 a live number. Worth knowing if anyone tunes either price later.
- **`spaceJunctions` is a nudge, not a re-solve.** It slides the deeper junction
  of a stacked pair along its own pipe. It refuses to land on ground nobody may
  dig, refuses to swallow a run, and stops after `JUNCTION_SPACING_ROUNDS`;
  whatever it cannot fix, `validateJunctionSpacing` says out loud rather than
  hiding. Nothing survives on the current fixtures, but a yard whose raster
  stacks junctions against a keep-out could in principle come back with a
  complaint the enforcement could not clear. The proper fix for such a yard is a
  router that will not put two junctions in adjacent cells, which is a bigger
  change than this ticket.
- **Planted trees project no risk disk.** A `tree` in a bed's `plants` list is a
  point with no ring; the only radius available is half its *nursery spacing*,
  and reading that as a canopy projects a 9 m disk off a sapling. I built it that
  way first and it swamped madrona — the mainline ran 100% inside one disk and no
  detour existed. `treeRiskDisks` therefore reads `tree-well` plots only, and its
  comment says so and says why. A yard that wants a planted tree's risk read
  draws it a well.
- **Findability is measured against the offset corridor.** "Within one trench
  width of a feature edge (the T-019-01 offset corridors)" is read as: within
  `TRENCH_WIDTH_M` of a plot's `offsetCurve`. The distance the note quotes is the
  mean offset from the boundary itself, because "at 0.2 m off the front walk" is
  what somebody paces out.
- **Cost.** The suite went from 106 s to 122 s (+15%). Most of that is one extra
  free space per yard (the risk-aware one) and the risk-blind control route the
  notes quote. The control is laid only where a tree is near the run's bounding
  box, and the leg-risk measurement rejects on segment-to-trunk distance before
  sampling; without those two the sample yard blew its 2400 ms profile budget at
  2936 ms. It now passes.
