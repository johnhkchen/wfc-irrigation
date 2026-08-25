# T-016-02 — feed the middle

## What changed

**New — `src/lib/irrigation/feed-point.ts`** (pure, beside the audit)
The physics of a solved `DripNetwork`, one step earlier than `hydraulic-audit.ts`
can ask it: a network is a tree rooted at its source, so the flow in the pipe
feeding a cell is exactly what hangs below that cell, and the loss down to it is
its parent's loss plus Hazen-Williams for one cell-step at that flow.

- `walkPipe` / `pipePressure` — the rollup and the per-cell loss. `walkPipe`
  takes an arbitrary root, which is what lets a candidate feed point be priced
  without re-routing anything.
- `worstPathLossKPa(net, flows)` — **the ticket's export**: friction from the
  source to the hydraulically worst device, at each segment's real carried flow.
- `pressureSpreadKPa(net, flows)` — worst device loss less best device loss.
  Every device hangs off one inlet, so this is the spread in what they *see*.
- `bandExcessKPa(net, flows, inletKPa)` — the kPa past
  `ZONE_VARIATION_FRACTION × device average`, and 0 inside the band.
- `trunkSpine(net, flows)` — the cells the water crosses to reach the worst
  device, source first.

**New — `src/lib/irrigation/feed-choice.ts`**
The pass itself. `chooseFeedPoint(input, baseline, opts)` screens every cell of
the run's interior (a superset of the trunk spine) by re-rooting the interior
pipe there plus the approach from the valve at full flow — no routing, so every
cell can be asked — then actually re-routes the best `FEED_CANDIDATES = 3` under
a gate pinned to that cell and prices them with the real `installerScore`. A
candidate ships only if it **both** lowers `worstPathLossKPa` and does not cost
the installer more than the run already in hand. `pinPortal` is exported for the
control side of a test.

**`wfc.ts`** — `PRESSURE_PENALTY = 1.5` and a fourth, optional argument to
`installerScore(net, parallelPenalty, openGround, pressure)`: `PRESSURE_PENALTY ×
bandExcessKPa`, zero without a `PressureContext` and zero for every layout
already inside the band.

**`steiner.ts`** — `SupplyRouteOptions.forceGate`, so a caller that has *chosen*
the crossing on purpose is not overruled by `routeSupply`'s free-first shortcut.

**`laterals.ts`** — `LateralOptions.inletKPa` and `LateralOptions.feedPoint`
(default on); `routeOne` runs the pass after the run is laid and copies its notes
onto the station.

**`plan.ts`** — `PlanOptions.feedPoint`, passed through to the laterals, so a test
can stand up the pre-T-016-02 control.

**`supply.ts` / `tap.ts`** — `ASSUMED_STATIC_KPA` and `tapPressureKPa` moved down
into `supply.ts` (which already owns `deriveCapacity`) and re-exported from
`tap.ts`. `tap.ts` imports `laterals.ts`, so the laterals could not have imported
`tap.ts` back for the inlet pressure they now need. No caller changed.

## How it is tested

`pnpm vitest --project=server --run` — **51 files, 743 tests, all green** (728
before; 15 added, none repointed — no existing feed moved).

- `feed-point.test.ts` (8) — the arithmetic on hand-built straight runs where the
  answer is closed form: the rollup, the loss to the far end, the collapse when
  the same run is fed in the middle, the spine, the empty case; then the term —
  silent at 483 kPa, exactly `PRESSURE_PENALTY × excess` at 200 kPa, worth more
  than `TEE_COST` on an uneven run, and a stub tee on an even run still losing.
- `feed-the-middle.test.ts` (7) — the constructed fixture (eight heads, 4 m
  apart, in a one-cell-deep strip of lawn, valve on the edge) against the control
  the ticket names, "same geometry, feed forced to the end", built with
  `pinPortal` + `forceGate`:
  - worst path **28.3 kPa against the control's 110.8** (0.26×, the criterion
    asks ≤ 0.5×), **tee count exactly one higher**, spread 5.2 against 36.4;
  - `validateNetwork` green, same cells twice from one seed;
  - `chooseFeedPoint` handed the forced-end control **moves** the feed, notes
    `tee added at mid-run: spread 36 kPa → 5 kPa`, and prices cheaper with the
    pressure term in hand;
  - and the end-valve case (below) buying no tee at all.
  - Sample yard: every station's spread inside `ZONE_VARIATION_FRACTION × avg`
    read off `auditLateral`, no `zone-variation` violation anywhere, every
    station's `installerScore` (pressure term included) ≤ the `feedPoint: false`
    control's, and the same plan twice from seed 1.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the only
`src/` errors are the pre-existing scaffold ones (`hooks.server.ts`,
`lib/server/**`, `routes/demo/**`, two `.svelte.test.ts` files), none touched
here. Prettier-formatted, tabs. ESLint clean on every file changed (the two
`no-unused-vars` errors in `wfc.ts` are on lines this ticket never touched).
No new npm dependencies.

## What still concerns me

### 1. Criterion 4's fixture contradicts criterion 2's objective — a dispute

The teeth criterion says *"a straight 8-head lateral, **source beside one end** —
the chosen layout tees into the run's interior, worst path loss ≤ 0.5× the
end-fed control's."* With the source beside one **end**, that outcome is not
reachable by any layout, and in particular not by the rule criterion 2 asks for
("choose the one minimizing `worstPathLossKPa`"). The arithmetic:

Let one head draw `q`, the segments be `s` long, and `f(Q) = c·Q^1.852`.
Feeding the line at its end, the worst path is
`s·Σ_{k=1..8} f(k·q) = s·c·q^1.852 · 156.4`.
Feeding it at the middle instead, the trunk still has to *get* to the middle,
and it carries all eight heads the whole way there:
`4s·f(8q) + s·Σ_{k=1..4} f(k·q) = s·c·q^1.852 · (188.2 + 25.3) = ·213.5`.

**1.36× worse, not 0.5× better** — and monotonically worse as the feed slides
further in. Teeing into the middle helps when the source is beside the run's
*interior*; from an end, the trunk to the middle costs exactly what the lateral
it replaces would have cost, minus the heads it no longer drops on the way.

What the ticket's own Context paragraph describes ("each side carries ~half the
heads over ~half the length") is the case where the feed *arrives* at the middle
— which is a valve beside the middle, not beside an end.

So the teeth test is written both ways, and both ways pass:

- **valve beside the run's middle** — every number criterion 4 asks for:
  interior tee, 0.26× the end-forced control's worst path, exactly one more tee.
- **valve beside the run's end** — the pass buys **no tee**, and the test pins
  that (`cuts no tee at all when the valve stands at the run's own end`). This is
  the correct answer, not a shortfall: an end-fed straight run is already the
  minimum-loss layout, and a tee there would be exactly the "gratuitous tee" the
  same criterion list says must lose.

Evidence: `src/lib/irrigation/feed-the-middle.test.ts`.

### 2. The pass is a no-op on the sample yard, and that is honest

None of the six sample-yard stations moved its feed: the free route already
enters where the pressure says, and the spreads (0.8–4.1 kPa against bands of
85–96 kPa) are nowhere near the band. So the sample-yard criteria hold trivially
— every station inside the band, every `installerScore` equal to the control's,
no `notes` trade to record. The trade note is exercised by the constructed
fixture instead, which is where the ticket asked for teeth.

The general reason is worth writing down: minimising pipe and minimising
worst-path loss agree far more often than the ticket's framing suggests, because
both want the water in the ground it waters as soon as possible. The pass earns
its keep on the runs where they *disagree* — a gated re-entry, a shared trench
pulling the entry sideways — and it is cheap when they do not (the screen is
sorted, so a run with nothing to gain stops after one comparison; the suite ran
in the same 45 s it did before).

### 3. Scope: stations, not drip zones

The pass is wired into `routeLaterals` (the zone→portal/valve attachment the
criteria measure, "every **station**'s pressure spread"). `chooseFeedPoint` is
written against a bare `DripInput` + baseline and would drop into
`plan.ts`'s `routeDripZone` unchanged, but a drip spine is 13 mm pipe at emitter
flows where the term almost never fires, and wiring it there would move layouts
that nothing in this ticket measures. Left for a follow-up if wanted.

### 4. Two smaller simplifications, both documented in the source

- Friction is priced over the raster's own cell-steps (`grid.cellM` per hop), not
  over `tautM`. Taut meters are a per-run measurement with no per-cell length to
  read off; every comparison here is between layouts on the same raster, and the
  number that reaches a person still comes from the audit walking real parts.
- Only the area holding the worst device is re-fed. Moving a portal that feeds
  nothing under strain spends routes to change nothing.
