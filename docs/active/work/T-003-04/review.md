# T-003-04 electrical — review

## What changed

Two new files, both pure framework-free TS under `src/lib/irrigation/`:

- **`electrical.ts`** — sizes the timer, places one valve per station, measures
  the wire, and turns the result into parts lines.
  - `CONTROLLER_SIZES = [4, 7, 10, 13, 16]` (4-station base + 3-station modules,
    Hunter Pro-C pattern) and named constants for the numbers behind the rules:
    `SOLENOID_INRUSH_A` 0.37, `SOLENOID_HOLDING_A` 0.21, `TRANSFORMER_AMPS` 1.0,
    `MAX_CONCURRENT_STATIONS` 2, `MAX_18_AWG_M` 240, `WIRE_SLACK_M` 2.
  - `WireRun`, `ElectricalPlan`, `planElectrical(...)`, `wireGauge(...)`,
    `electricalBom(...)` exactly as the acceptance criteria name them.
  - Valve placement: drip station → its network's band-0 source cell center
    (`origin + (col+0.5, row+0.5) · cellM`); sprinkler station → the head of that
    station nearest `yard.poc`, ties to the lower id. Wire length is the straight
    POC→valve distance plus 2 m slack, matching the prototype's straight mainline.
  - Transformer: `transformerOk` iff concurrency ≤ 2 **and**
    `0.37 + 0.21×(concurrency−1) ≤ 1.0`. A failing budget pushes a plain-voice
    note; so does any run past 240 m, and so does a station count above 16.
  - JSDoc cites `docs/knowledge/irrigation-numbers.md` §"Stations & electrical"
    for every constant.
- **`electrical.test.ts`** — vitest server project. Stations are built at runtime
  from `buildPlan(sampleYard, sampleZones, {seed: 1})` +
  `buildStations(..., 30)`; nothing about the station count is hardcoded.

Nothing else was touched. `BomLine` is imported from `bom.ts`, never redeclared.

## How it is tested

`pnpm vitest --project=server --run` — **18 files, 172 tests, all passing.**

Covered: the controller is a `CONTROLLER_SIZES` member, ≥ the station count, and
the smallest such member (checked by proving every smaller size is too small, not
by asserting a literal); one wire run per station with the run ids matching the
station ids; every `lengthM` > 0 and ≤ 240 with gauge '18 AWG'; `solenoids` equals
the station count; a drip station's valve sits on its source cell center;
`wireGauge(240)` = '18 AWG' and `wireGauge(241)` = '16 AWG'; `transformerOk` true
at concurrency 1 and 2, false at 3; and the BOM's one timer line (qty 1, size in
the name), one solenoid line at qty = station count, and one wire line per gauge
used with `unit: 'm'` and quantity = summed run meters rounded up.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports **zero errors under
`src/lib/irrigation/`**. The remaining `tsc` output is the pre-existing scaffold
noise CLAUDE.md documents (`.svelte-kit/output/**`, `worker-configuration.d.ts`,
better-auth/drizzle demo files) — unchanged by this ticket. Prettier-formatted
with the repo config (tabs). No new npm dependencies, no `Math.random`, no DOM or
Svelte imports.

## Concerns

1. **`BomLine` has no electrical category.** Its `category` union is
   `head | pipe | fitting | device | control-zone`, and the ticket forbids
   forking the shape, so the timer, the solenoids, and the wire all land under
   `device` — with the wire carrying `unit: 'm'`, which is the first `device`
   line in the codebase that is not `each`. It reads fine in a merged list, but
   if a later ticket wants electricals grouped on their own, that is a
   deliberate `BomLine` extension, not something to patch here.
2. **Wire length is optimistic by design.** The ticket specifies a straight
   POC→valve line plus 2 m. A real trench turns corners, so these meters are a
   floor, not a buy quantity. Worth revisiting whenever the mainline gets a real
   route.
3. **`electricalBom` is not wired into `billOfMaterials`.** The ticket asks for
   the function, not the merge, so the two lists are still assembled separately.
   Combining them (and settling concern 1) is follow-up work.
