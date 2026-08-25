# T-016-03 — no-run-too-long

Route, audit, remediate, repeat. A run that fails its hydraulic audit is now
walked up a three-rung ladder inside `buildPlan`, and a zone the ladder cannot
save ships unwatered with a plain-English note instead of shipping red.

## What changed

**New — `src/lib/irrigation/remediate.ts`.** The ladder itself, pure and
framework-free.

- `remediateLateral` — for one sprinkler station: audit as laid; if it fails,
  **re-feed** (rung 1), **upsize the trunk spine** (rung 2), then hand back a
  **valve cut** (rung 3). Re-audits after every rung.
- `remediateDrip` — the same for a drip zone, with two rungs. There is no split
  rung there and the module says why: a drip zone's valves are cut out of one
  network, so splitting them changes *when* the water runs, never how far it
  travels.
- Helpers: `coarserClass`, `upsizeCells`, `hydraulicMidpoint`.
- Before spending a rung it asks whether any rung could work — a head that
  would starve with **no pipe in the way at all** is refused immediately rather
  than cut into pieces that all fail the same way.

**`plan.ts`** — the loop. Each pass cuts the stations, places the valves, routes
the mainline, lays the laterals, then audits and remediates. Rungs 1 and 2 are
settled inside the pass. Rung 3 returns a cut, so the whole yard is laid again
around it; `REMEDIATION_PASSES = 6` caps that. `routeDripZone` now audits and
remediates what it lays, on the cold pass and the shared one alike.

**`stations.ts`** — `buildStations` takes `{ splits }` (`StationSplits`: zone id
→ groups of item ids). Where the ladder has cut a zone's valves, banding does
not re-cut them; numbering stays west-to-east, so program packing (T-003-03),
electrical (T-003-04) and the valve boxes all recompute off the same list.

**`types.ts`** — `DripCell.pipeClass?` (what the pipe through this cell is made
of, when it is not the run's class) and `IrrigationPlan.stations?` /
`.remediations?`. The two plan fields are optional the way `tautM` is: absent on
a hand-built plan, always set by `buildPlan`.

**`materialize.ts`** — a run takes its class from its first cell past the anchor,
so an upsized spine becomes real segments of coarser pipe. The parts list already
sums by `segment.class`, so the BOM follows for free.

**`steiner.ts`** — `bandCeiling(input)`: the hard rail, enforced beside
`maxBands` in the greedy build and the refinement sweeps. **`wfc.ts`** —
`DripInput.lossRail`, and drip inputs carry one. **`laterals.ts`** — lateral
inputs carry one.

**`feed-choice.ts`** — `FeedChoiceOptions.focus` (cells whose device is failing,
weighed `FAILING_PATH_WEIGHT = 4` heavier) and `allowCostlier`. With no `focus`
the pass is byte-for-byte what T-016-02 shipped.

**`planner.svelte.ts`** — the UI reads `plan.stations` where there is one, so a
split zone has as many valves in the program and the wiring as in the ground.

**`index.ts`** — re-exports the new surface.

## How it is tested

`src/lib/irrigation/no-run-too-long.test.ts`, 20 tests, on yards constructed to
fail (none of the real ones does):

- **the rail** — on the input, priced in the run's pipe, a band ceiling; it does
  not bind on a plausible run, and it refuses the run once a path would spend
  the whole budget.
- **rung 1** — a run pinned to the wrong end of its own gate starves, and the
  re-feed rung brings it back green.
- **rung 2** — a 35 × 8 m lawn off the same tap reaches upsize; the coarser class
  is in the materialized segments of exactly the upsized stations and on the
  parts list.
- **rung 3** — a 25 × 4 m lawn is cut into more valves than banding alone gives
  it, both ship green, and the plan's station list is what the laterals were
  routed from.
- **the refusal** — 260 kPa static leaves ~201 kPa, under the 207 kPa a spray
  head needs before a meter of pipe is laid: the station ships unwatered, the
  note names the constraint and the fix, and nothing failing ships.
- **drip** — a line of tree wells off a weak tap is upsized until it holds; the
  coarser pipe is in the cells and in the segments.
- **the real yards** — hilly, madrona and crescent: every shipped station
  audit-green, zero refusals, every run `validateNetwork`-clean.
- **one way in** — every run still crosses onto its zone once; a second way in
  exists only where the ladder cut the valve, and the record says so.
- **determinism** — the same remediated yard twice: same rungs, same station
  ids, same runs.

Full suite: `pnpm vitest --project=server --run` — **763 passed, 52 files**.
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors (the
pre-existing scaffold complaints in `src/lib/server`, `src/routes/demo`,
`CardSlot.svelte.test.ts` and `planner.svelte.test.ts` are unchanged).
`prettier --check src/lib` clean apart from the pre-existing `b28-clay.css`.
`eslint` clean on every file this ticket touched; the two pre-existing unused-var
errors in `wfc.ts` and `steiner.ts` are untouched and were there at T-016-02.
No new npm dependencies.

## What still concerns me

**The rail is weaker than the ticket's wording.** The ticket says "cumulative
worst-case loss at *routing-time flow*". Priced at the station's whole flow that
is a bound on nothing real — only the first meter of a lateral carries the whole
station — and I measured it refusing runs that audit green with 30 kPa of margin,
which is the opposite of "the ladder starts from plausible trees". So the rail is
priced at the **smallest draw on the run**, which makes it a genuine lower bound:
every meter of pipe carries at least what hangs on the end of it, so a path the
rail refuses is a path no honest accounting could have saved. It therefore prunes
fantasies and nothing else, and never binds on the yards here — the tests prove
both halves, including that it *does* bite when the budget is tightened. If the
intent was the stricter pessimistic bound, this is the line to revisit.

**Rung 1 does not fire on naturally routed yards.** I swept 144 constructed
configurations and never saw it ship a run. That is not a bug — T-016-01 chooses
the crossing by approach-plus-worst-path and T-016-02 then moves it for pressure,
both before the audit runs, so by the time the ladder sees a run its feed point is
already the best one going. The rung earns its place as the cheapest thing to try
and as the answer for a run that is end-fed for some other reason; the test
therefore pins the portal to the far corner to produce one. Worth knowing that on
the shipping path the ladder effectively starts at rung 2.

**Rung 3 is a valve cut, not a network cut.** The ladder finds the hydraulic
midpoint of the failing run and partitions that station's heads across it, then
hands the cut to `buildStations` and the yard is laid again. The pipe is not
sliced in place. That is deliberate — slicing would leave a valve box, a mainline
leg and a portal that nothing had planned — but it means the two halves' final
runs are whatever the router lays for them, not the two halves of the old run.

**Six passes is a budget, not a proof.** A pathological yard can exhaust it and
refuse stations that one more cut would have saved. The refusal note now says
which rungs were actually tried, so it never claims a split that never happened.

**`remediations` spans passes.** Station ids are renumbered west-to-east after
every cut, so `z-front-s2` in one pass and the next are different valves. Each
record carries `pass` for that reason; only the last pass describes what shipped.
A UI reading this list needs to know that.

**Not covered:** the drip refusal path (`remediateDrip` running out of rungs) is
implemented and asserted-if-reached, but I did not find a constructed zone that
reaches it — the tape and point-emitter floors are low enough that upsizing
rescues the cases I could build. The drip upsize rung and the "never ships red"
invariant are both covered.
