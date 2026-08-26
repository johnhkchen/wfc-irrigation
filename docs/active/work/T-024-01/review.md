# T-024-01 — count the passes

## What changed

**New: `src/lib/irrigation/passes.ts`** (pure, framework-free, no `Math.random`).

- `PASS_BEARING_TOLERANCE_DEG = 10`, `PASS_SETUP_COST = 4`,
  `MIN_MACHINE_PASS_M = 2`, `SHORT_PASS_FACTOR = 2` — each with the installer's
  justification in its doc comment.
- `splitPasses(line, toleranceDeg?)` — the shape rule alone, on raw geometry: a
  pass extends while every stretch stays within ±10° of the pass's **chord**
  (chord, not the previous stretch, so a long shallow curve cannot creep round
  a corner ten degrees at a time). Linear, by tracking the running min/max
  bearing rather than re-walking.
- `digChains(net)` — junction-to-junction runs (`taut.ts networkRuns`) stitched
  back into chains: at each junction the outgoing run that turns least
  continues the chain, the rest start their own. That is "a spine runs THROUGH
  a tee".
- `networkPasses(id, net, cls, yard, opts?)` — chains cut into `dig`/`sleeve`
  stretches (surface meters are dripline on the mulch: no machine, no setup),
  each stretch split into passes.
- `digPasses(plan)` — the whole plan, in the trench ledger's order (mainline,
  then each lateral, then the drip zones). Meters an earlier network already
  opened are dropped, so a shared meter rides in one pass and not two
  (T-011-03) — claimed only between networks on the same raster, exactly the
  rule `trenches.ts` states.
- `passCostM`, `passMetersM`, `passesByNetwork`, `digDayNote`.

**`wfc.ts`** — `PriceList` gains `passSetup` and `shortPass`;
`INSTALLER_PRICES` carries 4 and 2, `SURVEYOR_PRICES` carries 0 and 1. A new
`passPrice` term in `pricedScore` charges `PASS_SETUP_COST` per pass plus
`(SHORT_PASS_FACTOR − 1) ×` the trenched cost of every pass under
`MIN_MACHINE_PASS_M`. Zero without a `yard` — the same gate `tubingCostM` has,
and for the same reason: with no ground to read there is no telling a trenched
meter from a meter unrolled on a bed. `passes.ts` is re-exported from `wfc.ts`.

**`bom.ts`** — a new `DIG_DAY_ITEM` (`'dig day'`) line, quantity = passes, unit
`each`, profiled as the span `the dig day`. Sample yard reads:

> dig day: 201.0 m in 64 trench runs, longest 12.0 m, 18 of them too short to
> machine — dig them by hand. The same trenched meters the line above lays, cut
> the way they are dug. Per run: the mainline 12 trench runs, 43.0 m; z-front-s1
> 8 trench runs, 29.5 m; … z-trees 13 trench runs, 50.2 m

**`audit.ts`** — the same line joins blast radius and findability in the
report's "## The whole yard" section.

**Repointed pins (no shape moved):**

- `grain.test.ts` — sample and hilly digests. `strips.ts bestLadder` is the one
  selector in this planner that scores **with a yard in hand**, so both arms of
  its open-versus-looped duel now pick up the same setups. Verified by diffing
  the full plan JSON before and after: **eight note lines and nothing else** —
  the same open ladder wins every bed, and madrona/crescent print no such note
  and so do not move at all. That is why no network carries a "pass pricing
  changed my shape" note: no network's shape changed.
- `laying.test.ts` — the T-022-01 `installerScore`-with-a-yard pin now adds one
  `PASS_SETUP_COST` on the lawn and open-dirt arms (one straight machinable
  cut) and none on the bed arm (surface, no machine).

## How it is tested

`src/lib/irrigation/count-the-passes.test.ts`, 17 tests:

- **Shapes** — straight = 1, L = 2, three-tooth trident = 4 (four chains out of
  seven runs, the spine's cut 9 m long through three tees), six-bend snake = 7,
  the ±10° tolerance in both directions including the creeping-curve case.
- **Trenched only** — a bed laid over the middle of a straight run turns one
  pass into two, and the counted meters equal `networkLaying`'s dig + sleeve.
- **Prices** — the four constants, their ordering against `DIG_COST_PER_M` and
  `TEE_COST`, the surveyor's control charging nothing, and the hand-dig premium
  firing on a 1 m stub and not on an 8 m cut.
- **The tooth** — four staggered take-offs served two ways. Snake: 27 m, seven
  swept bends, eight passes. Trident: 28 m, three tees, four passes. The
  arithmetic is written out in the test:

  |            | meters ×3 | fittings | depth | setups | total  |
  | ---------- | --------- | -------- | ----- | ------ | ------ |
  | trident    | 84.00     | 24.00    | 0.80  | 16.00  | 124.80 |
  | snake      | 81.00     | 17.50    | 1.35  | 32.00  | 131.85 |

  Without the setups the snake wins by 8.95 — it lays a meter less pipe and
  swept bends are cheap. With them the trident wins by 7.05. The test asserts
  both directions and that `installerScore` reproduces each total to 1e-6.
- **The fixtures** — sample, Madrona and crescent each re-solve: `validateNetwork`
  green on every drip net against `dripInputFor`'s real input,
  `validatePlanJunctionSpacing` clean, the audit report renders with its dig-day
  line, every net inside the `TUBING_BOUND` figure its own note quotes, and the
  BOM line's per-network counts present and plain.
- **Reconciliation** — asked about one network on its own, `passMetersM` equals
  `networkLaying`'s `dig + sleeve` to 1e-9, exactly. On the plan it may count
  fewer and only fewer; the gap is the shared ground.

Verification run:

- `pnpm vitest --project=server --run` — **1197 passed, 73 files** (full green
  run recorded before the last two cosmetic edits; those files re-run green
  after: `count-the-passes`, `bom`, `laying`, `audit` — 83 passed).
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors in
  `src/lib/irrigation`. The pre-existing scaffold complaints
  (`hooks.server.ts`, `better-auth`, `.svelte-kit` build output) are unchanged.
- `pnpm exec prettier --check` on every touched file — clean, tabs.
- No new npm dependencies.

## What still concerns me

1. **The pass price only bites in one place today.** `installerScore` charges
   setups only when handed a `yard`, and `strips.ts bestLadder` is the sole
   selector that does. Every other router (`solveDrip`'s best-of-samples,
   `improveSteiner`, `routeSupply`) scores without one, so it prices exactly
   what it did before. That is faithful to the ticket ("integrated into
   `installerScore` for trenched geometry only") and to how T-022-01 left the
   laying prices, but it means the tooth is proved on a constructed fixture
   rather than by a shipped yard changing shape. A follow-up that hands the
   yard to the drip and supply routers is what would make the price move plans.

2. **The sample yard cuts 18 passes under two meters out of 64.** That is the
   grid raster showing through: 0.4 m and 0.5 m cells make short jogs that read
   as stubs. The number is honest — those really are hand-dug bits — but it is
   also a standing invitation for a later ticket to spend the new price and
   straighten them.

3. **Passes read the taut runs WITHOUT a yard**, which is the reading
   `networkLaying` and `tautNetworkM` take. Handing the yard to `runPolyline`
   re-checks each sample against `isDiggable` and can leave a leg less pulled
   than the one the score priced — measured on Madrona's `z-west-bed`, that was
   a half-meter disagreement. The choice is documented on `digChains`; it is the
   right one for reconciliation, but it does mean a pass is measured on the
   corridor-only taut line rather than the keep-out-checked one.

4. **`profile-run.test.ts` is flaky under full-suite load**, not because of this
   work. It failed at 2578 ms against a 2400 ms budget in one full run and
   passed in another. Measured directly, three runs each: **before** 1048 / 849 /
   863 ms, **after** 1049 / 844 / 852 ms — identical. The failures are
   contention from 73 test files running in parallel, and the same file passes
   on its own every time.
