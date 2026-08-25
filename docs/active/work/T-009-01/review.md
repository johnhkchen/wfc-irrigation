# T-009-01 — lateral routing

Sprinkler heads now have pipe running to them. Each valve station is routed by
the **same** banded-WFC solver that lays drip — no fork, no copy. The whole of
the new module is the translation between a sprinkler station and the words the
solver already speaks:

| solver | sprinkler station |
| --- | --- |
| source (band 0) | the valve — for now, the diggable cell nearest the tap |
| must-reach cell ("emitter") | the cell a head stands in |
| passable | `isDiggable` (keep-out.ts) |
| band ceiling | a 90 m lateral run at 0.5 m cells = 180 bands |

## What changed

**New — `src/lib/irrigation/laterals.ts`**

- `lateralStations(stations, sprinklers)` — resolves `Station.headIds` into the
  heads themselves and drops the drip stations. `LateralStation` is what the two
  entry points take, so neither has to carry a layout list around to look ids up
  in.
- `buildLateralInput(station, yard, opts?) → DripInput` — 0.5 m grid over the
  yard, passable from `diggableMask`, source at the valve, one must-reach cell
  per head cell carrying what the heads in it draw (Lph), `maxBands` from the
  90 m cap. The network default `emitterLph` is **0** on purpose: nothing should
  ever fall back to it, because every must-reach cell here names its own flow.
- `routeLaterals(stations, yard, opts?) → LateralNetwork[]` — one `solveDrip`
  per station. A station that will not solve keeps its place in the list with
  `net: null` and a plain-voice note; it is never dropped.
- `materializeLaterals(lateral, yard) → DripSystem` — the run as parts.

**Changed**

- `components.ts` — new pipe class `lateral-19mm` (¾″ poly, ID 19.3 mm, C = 140,
  Hunter chart cap 2950 Lph ≈ 49 Lpm / 13 GPM, 90 m run) and new device kind
  `sprinkler-head` (the riser a head goes on; non-compensating √P curve anchored
  at the fixed-spray class, 750 Lph at its 207 kPa nominal — a shape, not a spec
  sheet, since what any one head really draws rides on the placed device).
- `bends.ts` — `lateral-19mm` is `sweepable`: ten diameters is ≈ 0.19 m, well
  inside a 0.5 m cell, so a lone turn is swept and a staircase still buys elbows.
- `linework.ts` — 19 mm nominal OD, drawn as round-capped ink, **dashed**
  (a sprinkler lateral is trenched in, unlike the drip lateral on the surface).
- `materialize.ts` — a 5th optional `MaterializeOptions` argument: `runClass`
  (default unchanged, `lateral-13mm`) and `deviceAt` (a caller that already knows
  what sits at a must-reach cell says so, instead of the plot kinds deciding).
  Drip callers are untouched.
- `types.ts` / `plan.ts` — `IrrigationPlan.laterals`. `buildPlan` cuts the
  stations (at `effectiveSupplyLpm(yard)`) and routes them.
- `index.ts`, `planner.svelte.ts` — exports, and the planner holds `laterals`
  alongside `sprinklers` / `dripNets`.
- Test/plan literals given the new `laterals` field: `bom.test.ts`,
  `audit.test.ts`, `bends.test.ts`, `headworks.test.ts`. Counts updated where a
  new class/kind changed them: `components.test.ts` (4→5 pipe classes, 6→7
  device kinds, plus the new caps pinned), `linework.test.ts` (two buried
  classes now, legend rows re-indexed).

## How it is tested

`src/lib/irrigation/laterals.test.ts`, 19 tests. `pnpm vitest --project=server
--run` is green (35 files, 449 tests); the full `pnpm vitest --run` including the
browser project is green (41 files, 474 tests). `pnpm exec svelte-kit sync &&
pnpm exec tsc --noEmit` reports nothing under `src/` beyond the pre-existing
scaffold complaints (`hooks.server.ts`, `src/lib/server/*`, `src/routes/demo/*`).
Prettier-clean (tabs); the only files prettier still flags are `b28-clay.css` and
generated `.svelte-kit` output, both untouched here. No new dependencies.

What the tests pin, against the acceptance criteria:

- **All 6 sprinkler stations route, fast.** `routeLaterals` on the sample yard
  solves every station in well under the 10 s budget (~0.1 s in practice; the
  test asserts `< 10_000` ms under a 60 s timeout) and `validateNetwork` returns
  `[]` for every one — called **with the yard**, so keep-out is re-asked of every
  pipe cell rather than trusted from the mask.
- **Heads as must-reach cells, 1:1.** The set of emitter cells in each solved
  network equals the set of cells its heads are fed from, exactly.
- **Keep-out.** A ring dropped over the front walk and the ground either side:
  all six still route and validate, no pipe cell is anywhere `isDiggable` says
  no, the routes differ from the un-fenced ones, and the heads caught inside the
  ring are fed from beside it and said so in a note.
- **Null solves speak.** A 2 m run cap makes every station unroutable; each keeps
  its place with `net: null` and a note naming the cap. A valve with no heads
  gets its own note.
- **Materialization.** Every segment is `lateral-19mm`, one `sprinkler-head`
  device per fed cell, the devices' flow sums to exactly what the valve draws,
  and turns come out swept rather than fitted.
- **Analysis untouched.** Each sprinkler zone's `flowLpm` in the report is still
  precisely the sum of its own heads — the laterals add no water anywhere.
- Plus input shape (cell size, band cap, passability sampled against `isDiggable`
  cell by cell, valve at the nearest diggable cell to the tap) and determinism
  (same seed, byte-identical routes).

## What still concerns me

1. **One manifold at the tap, shared by every station.** The ticket scopes valve
   placement to T-009-02 and this is the placeholder it asks for, but it means a
   front-lawn valve and a back-lawn valve currently open off the same cell and
   each run its own way around the house. Total trench is longer than a real
   install would be. `valveCell` in laterals.ts is the one function that changes.
2. **The control-zone kit on a lateral system is a drip kit.** `materialize`
   picks between the tape kit and the point-emitter kit; a sprinkler station has
   neither — it wants no filter and no 170 kPa regulator. `materializeLaterals`
   therefore hands back a system whose `kit` field is wrong for what it is.
   Nothing reads it yet (laterals are not fed to `billOfMaterials` or
   `planHeadworks`), but it is a trap for whoever wires them in; a third
   `DripZoneStyle` — or moving the kit off `DripSystem` — is the honest fix, and
   it belongs with the manifold work.
3. **`sprinkler-head` in the BOM would double-count.** `bom.ts` already lists
   heads from `plan.sprinklers` by model/nozzle/arc. If lateral systems are ever
   passed to `billOfMaterials`, the device line for `sprinkler-head` will name
   the same heads a second time. Laterals are deliberately not wired into the BOM
   in this ticket.
4. **Snapping is nearest-cell, which is a full grid scan.** `nearestDiggable`
   is O(cells) per snapped head and per station's valve. At 2400 cells and a
   handful of stations that is free; on a much larger property it is the first
   thing that would want a BFS instead.
5. **The `emitterLph: 0` default.** Legal (`validateNetwork` only rejects a
   *cell* that names a non-positive flow, and every cell here names its own), and
   documented, but it does lean on the drip vocabulary meaning something slightly
   different for laterals. If a future change makes a lateral network reach a
   consumer that reads `net.emitterLph` directly, that consumer will read a zero.
