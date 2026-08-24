# T-001-02 — materialize-network

## What changed

- **New `src/lib/irrigation/materialize.ts`** — pure, framework-free TS. Exports
  `materialize(net, zone, yard, source?): DripSystem`, plus the constants the
  pass is specified by (`KIT_NODE_ID`, `FEEDER_STUB_M`, `FACING_TOLERANCE_DEG`,
  `FACING_NOTE`). No DOM, no Svelte, no `Math.random`.
- **`src/lib/irrigation/components.ts`** — type additions only, at the end of the
  file: `PipeSegment`, `Fitting`, `PlacedDevice`, `DripPartKind`, `DripPartRef`,
  `DripEdge`, `DripSystem`. Nothing existing was touched.
- **New `src/lib/irrigation/materialize.test.ts`** — the hand-built 10-cell
  network from the ticket, plus the sample-yard integration test.
- **`src/lib/index.ts`** — re-exports `materialize` and its constants (the
  component types ride along on the existing `export * from './irrigation/components'`).

## How it works

One breadth-first walk of the network's tree from the band-0 source:

- the source cell hosts the control-zone kit;
- a non-source cell with four connections is a `cross`, three a `tee`, two that
  are not opposite a `elbow`; anything else is interior to a run or a leaf end;
- between two of those, a maximal straight run collapses to one `lateral-13mm`
  segment whose `lengthM` is `steps * cellM` (not `dist(from,to)`) — that is what
  makes the per-system lateral sum land on `net.tubingM` exactly;
- every emitter cell hangs a device off whichever part covers it (its fitting or
  kit if it is an anchor cell, otherwise the run passing through), so emitters
  mid-run work as well as emitters at dead ends.

Device kind comes from the `PlotKind` of the first plot in `zone.plotIds` whose
ring contains the cell center (`pointInRing`): `tree-well` → `bubbler`,
`bed` → `inline-tape` at `(cellM / 0.3) * 2.2`, everything else → `emitter-pc` at
`net.emitterLph` on a 0.3 m `feeder-6mm` stub. Flow figures are read out of
`DEVICE_CATALOG` at the relevant regulator pressure rather than re-typed, so the
2.2 Lph and 30 Lph numbers stay in one place.

Facing is a note, never an edit: with a `SourceSpec`, any segment leaving the
source cell more than 90° off `facingDeg` appends `FACING_NOTE` and the geometry
is returned untouched. No `SourceSpec` → no check.

## Testing

`pnpm vitest --project=server --run` — 8 files, 63 tests, all green (3 of them new).

The hand-built network asserts exactly what the ticket names: 5 `lateral-13mm`
segments + 1 `feeder-6mm` stub, 1 tee, 2 elbows, 1 bubbler at 30 Lph, 1
`emitter-pc`, one kit; laterals summing to `tubingM` within 1e-6; every device
walking `edges` back to the kit; `facingDeg: 0` clean, `facingDeg: 180` noted with
byte-identical geometry (compared as a whole object, not field by field).

The integration test runs `buildPlan(sampleYard, sampleZones, { seed: 1 })` and
materializes both drip nets — the fence bed (tape devices) and the tree wells
(bubblers), so both device branches are exercised on real solver output.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no errors in either
touched file. The remaining errors are the pre-existing scaffold ones CLAUDE.md
calls out (`hooks.server.ts`, `src/lib/server/auth.ts`, the better-auth demo
routes) — untouched by this ticket. `eslint` clean on both new files;
`prettier --check` clean (tabs) on all four.

## Concerns and limits

- **Mixed-device zones set the kit by tape.** A zone with even one `inline-tape`
  device gets the 55 kPa tape kit. That is deliberate — tape cannot survive the
  170 kPa point-emitter regulator — but it means point emitters in a mixed zone
  run below their 100 kPa window. If T-001-04's flow checks care, the honest fix
  is splitting the zone, not raising the regulator.
- **Non-emitter dead ends get no fitting.** NRCS CPS 441 wants a flush end on
  every lateral, and `flush-end` already exists in `FITTING_KINDS`. I left it out
  because the ticket enumerates the fitting rules exhaustively (turn/3/4) and the
  hand test asserts exact fitting counts. Worth a follow-up before the BOM ships.
- **Stub direction is a convention, not a placement.** A point emitter's 0.3 m
  feeder continues straight past the cell where that side is free, else the first
  free side in N,E,S,W order. Deterministic and never overlaps pipe, but it is not
  aimed at anything — no plant geometry is consulted.
- **`zoneId` comes from `zone.id`, not `net.zoneId`.** Callers passing a
  mismatched pair get the zone's id silently. `buildPlan` never does.
- **Nearest-point flow lookup.** `catalogFlowLph` picks the nearest listed
  pressure rather than interpolating. Exact for every pressure used here (55 kPa
  is a tape curve point; the bubbler is flat), but it would be wrong if a caller
  ever asked for an off-curve pressure on a non-compensating device.
