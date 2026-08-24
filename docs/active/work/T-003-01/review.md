# T-003-01 — design capacity

## What changed

- **`src/lib/irrigation/types.ts`** (modified) — added `SupplyMeasurement`
  (`staticKPa`, `meterSizeMm: 15 | 20 | 25`, `serviceLine {diameterMm, material, lengthM}`)
  and `DesignCapacity` (`maxFlowLpm`, `workingKPa`, `notes`). `Yard` gained an
  **optional** `supply?: SupplyMeasurement`; `supplyLpm` is untouched and still
  the fallback, so no fixture or existing test changed.
- **`src/lib/irrigation/supply.ts`** (new) — pure, framework-free. Exports
  `METER_SAFE_FLOW_LPM` (`{15: 75, 20: 113, 25: 170}`), `deriveCapacity`,
  `effectiveSupplyLpm`, and `frictionLossKPa` (Hazen-Williams, exported so the
  hydraulic audit ticket can reuse it rather than fork the formula). Every rule
  carries a JSDoc source citation in the style of `catalog.ts`.
- **`src/lib/irrigation/supply.test.ts`** (new) — 8 tests, vitest `server` project.

## How it works

`maxFlowLpm` = min(75% of meter safe flow, flow at 1.5 m/s through the service
line). `workingKPa` = static − 10% meter reserve − Hazen-Williams friction down
the service line at that flow (C = 150 PVC / 140 poly) − a 10%-of-static design
cushion. `notes` are plain voice and name what bound it ("The meter is the
bottleneck…", "The service line is the bottleneck…").

## Evidence

`pnpm vitest --project=server --run` → **14 files, 131 tests, all green.**

Hunter worked example (483 kPa, 15 mm meter, 25.4 mm poly × 30 m) derives
**45.60 Lpm / 353.44 kPa** against the reference 49.2 Lpm / 345 kPa — inside the
ticket's ±10% windows [44.3, 54.1] and [310.5, 379.5].

Beyond the five criteria tests, the suite also covers: monotonicity (longer run
loses more pressure, PVC keeps more than poly at equal bore and flow), the notes
naming the meter reserve and cushion, and determinism (same input, deep-equal
output). No `Math.random` anywhere in the module — it needs no rng at all.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces **no new
errors**: the 9 reported are all pre-existing better-auth / drizzle scaffold
complaints (`src/hooks.server.ts`, `src/lib/server/**`, `src/routes/demo/**`),
which CLAUDE.md documents as unused generator scaffolding. Nothing under
`src/lib/irrigation/` errors. Files are prettier-formatted (tabs). No new npm
dependencies.

## Concerns

1. **The Hunter example is a lookup, not a derivation.** Our 45.6 Lpm lands
   ~7% under the handbook's 13 GPM because the handbook's chart bakes in its own
   assumptions; the ticket's ±10% window accommodates exactly this. If a later
   ticket tightens the tolerance, the velocity ceiling (1.5 m/s, the quiet end of
   the 1.5–2.3 m/s service band) is the knob that moves it.
2. **`diameterMm` is treated as true inside bore.** Nominal pipe sizes are not
   their bore (1″ poly is ~1.06″ ID), so a caller passing a nominal label will
   get slightly pessimistic friction. Worth a note in the ingest UI (T-002-04)
   or a nominal→ID table if it matters later.
3. **No elevation term.** `workingKPa` ignores the 9.8 kPa/m elevation head that
   irrigation-numbers.md lists — deliberately, since T-004-01/02 own the
   heightmap and the hydraulic audit. Flagging it so those tickets know
   `workingKPa` is a flat-ground number today.
4. **Nothing calls `effectiveSupplyLpm` yet.** It is wired for T-003-02 (zoning
   to capacity); until that lands, `supply` is a type nobody populates and the
   planner still reads `supplyLpm`. That is the intended dependency order, not
   an oversight.
