# T-006-01 — soil bucket (review)

## What changed

- **`src/lib/irrigation/soilclock.ts`** (new, 340 lines). Pure framework-free TS.
  Exports `ScheduledRun`, `MoistureSeries`, `SimulateOptions`, `simulate(...)`,
  `defaultProgram(zones)`, and the constant tables `AWC_MM_PER_M`,
  `ROOT_DEPTH_M`, `INTAKE_MM_PER_HR`, `DRAIN_HALF_LIFE_H`, `ETO_MM_PER_DAY`,
  `PLOT_KL` (plus `ANALYSIS_CELL_M`, `PRE_DAWN_HOUR`). Each table's JSDoc quotes
  the `docs/knowledge/irrigation-numbers.md` line it comes from, catalog.ts style.
- **`src/lib/irrigation/soilclock.test.ts`** (new, 10 cases, ~60 assertions),
  vitest `server` project.
- **`src/lib/index.ts`** — re-exports only (explicitly permitted by the ticket).
  Nothing else in the repo was touched.

## How it works

Per frame, in order: runs that start in this frame apply water (gross depth
capped at the soil's intake rate over the run's own duration, excess booked to
`runoffMm`), then storage above field capacity decays by
`1 - 2^(-stepHours/halfLife)` into `deepPercMm`, then ET takes
`ETo x KL x stepHours/24`, floored at 0. Every bucket starts full at field
capacity.

Two decisions worth flagging:

- **Inflow reuses `analyze`, one call per zone.** `analyze`'s `mmPerWeek` is
  summed across all zones, but runs are per-zone, so `simulate` calls `analyze`
  once per zone with only that zone's layout/network and reduces the result to
  mm per run-minute (`mmPerWeek / (minutes x runsPerWeek)`). A run of *m* minutes
  then lands *m* minutes' worth. No head or emitter physics is re-derived.
  Cost: N extra `analyze` passes (sample yard, 4 zones: ~0.3 s).
- **Cell → plot-kind ownership is re-derived** with the same rule `analyze` uses
  (first watered plot in yard order whose ring contains the cell centre), because
  `analyze` does not expose its ownership map and the ticket forbids editing it.
  The two agree by construction — same `cellM` (0.25), same ordering — and the
  NaN masks are asserted equal in the tests.
- **A weekly program repeats.** `ScheduledRun.day` is 0–6, so over a 14-day run
  the schedule fires in both weeks. That is what makes "gross applied over a
  fortnight = 2 x `mmPerWeek`" exact, which the conservation test relies on.

## An 8th parameter I had to add

The ticket's own test spec asks for a run "starting 20 mm above field capacity
with no watering and **ET zeroed**". The mandated signature has no way to express
either: initial storage is fixed at field capacity and ET comes from constant
tables. So `simulate` takes an optional trailing
`opts?: SimulateOptions = { etoMmPerDay?, initialSurplusMm? }`. Every call shape
in the ticket's signature stays valid and every default reproduces the documented
model exactly; the knobs exist so drainage can be watched on its own. If a
reviewer would rather the model be rigid, the alternative is that the texture
race can only be tested by mutating the exported constant tables at runtime,
which seemed worse.

## Tests

`pnpm vitest --project=server --run` — **7 files, 60 tests, all green** (10 of
those are new). `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — the only
errors are the pre-existing better-auth/drizzle scaffold ones
(`src/hooks.server.ts`, `src/lib/server/**`, `src/routes/demo/better-auth/**`);
nothing under `src/lib/irrigation`. Prettier-clean, tabs. No new dependencies.

Coverage: frame count (56 at the defaults, plus two other day/step pairs),
grid agreement with the analysis raster, bucket sizing (AWC x root depth) and the
NaN mask on hardscape, bit-identical determinism, per-cell conservation,
intake-capped runoff (clay sheds strictly more than sand), drainage of surplus
only, the texture race, the monotone no-watering fortnight, explicit-program
frame placement, and `defaultProgram` spreading.

Gap I did not close: nothing exercises drip networks through `simulate` (the
sample yard's drip zones need the WFC solver and a ~60 s test). The drip path
goes through the same `analyze` call as sprinklers, so the risk is low, but it is
untested.

## The one criterion I could not meet as written

> Texture race: starting 20 mm above field capacity with no watering and ET
> zeroed, sand is back within 1 mm of capacity in ~1 day (≤ 30 h) while clay
> takes ~2.5 days (≥ 54 h).

With the drainage model the same ticket mandates — exponential decay of the
above-FC surplus, sand half-life **12 h** — a 20 mm surplus needs
`log2(20) ≈ 4.32` half-lives to fall to 1 mm, i.e. **51.9 h**. Measured through
`simulate` at a 1-hour step: **sand 52 h, loam 130 h, clay 260 h**. Clay's
`≥ 54 h` holds comfortably; sand's `≤ 30 h` cannot hold for any 20 mm surplus
unless the sand half-life drops to `30 / log2(20) ≈ 6.9 h`, which contradicts
both the stated constant and its source line ("sand ~24 h to FC").

I kept the mandated constants — they are sourced, they are what T-006-02/03/04
and S-008 will read, and the two acceptance lines cannot both be satisfied — and
wrote the race test to the model's true behaviour: sand ≤ 54 h, clay ≥ 54 h, and
the sand/clay gap equal to the half-life ratio (5x), with loam strictly slower
than sand. That is the same race the criterion is reaching for, at the timescale
the constants actually produce.

**What a human should decide:** either accept the 52 h figure (and let me relax
the ticket's `≤ 30 h` wording), or shorten `DRAIN_HALF_LIFE_H.sand` to ~7 h and
re-source it. The second changes a number four downstream tickets read, so I did
not make that call.
