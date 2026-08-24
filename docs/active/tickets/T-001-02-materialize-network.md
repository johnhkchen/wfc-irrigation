---
id: T-001-02
story: S-001
title: materialize-network
type: task
status: done
priority: high
phase: done
depends_on: [T-001-01]
---

## Context

The WFC solver produces `DripNetwork` — bare grid cells with connection masks
and bands. The trade buys parts. This ticket adds the materialization pass that
turns a solved network into the typed component graph (`DripSystem`) that the
bill of materials (T-001-03) and flow checks (T-001-04) both read. Read
`src/lib/irrigation/types.ts` (units: meters, y-down, degrees clockwise-on-screen
from +x; cell `(c,r)` covers `origin + [c,r]*cellM .. +cellM`, so its center is
`origin + [(c+0.5), (r+0.5)]*cellM`), then `src/lib/irrigation/components.ts`
from T-001-01 (`PipeClass`, `FittingKind`, `DeviceKind`, `SourceSpec`,
`ControlZoneKit`), then skim `wfc.ts` — note `tubingM` is (cell-to-cell edges)
× `cellM`, and every non-source cell has exactly one parent at band−1.

## Acceptance Criteria

- New file `src/lib/irrigation/materialize.ts`, pure framework-free TS (no DOM,
  no Svelte, no `Math.random`), exporting
  `materialize(net: DripNetwork, zone: Hydrozone, yard: Yard, source?: SourceSpec): DripSystem`.
- `DripSystem` and its part shapes are defined deliberately in
  `src/lib/irrigation/components.ts` (extend it — do not fork shapes locally):
  `{ zoneId, kit: ControlZoneKit, segments, fittings, devices, edges, notes }`
  where a segment is `{ id, class: PipeClass, from: Vec2, to: Vec2, lengthM }`
  (meters, cell-center endpoints), a fitting is `{ id, kind: FittingKind, at: Vec2 }`,
  a device is `{ id, kind: DeviceKind, at: Vec2, flowLph }`, and `edges` records
  the tree as child-node → parent-node references so a caller can walk from any
  device back to the kit.
- Collapsing: maximal straight runs of cells become one `lateral-13mm` segment;
  a cell where the pipe turns becomes an `elbow` fitting; a cell with three
  connections a `tee`, four a `cross`; the band-0 source cell connects to a
  `ControlZoneKit` (defaults from components.ts: 150-mesh filter; 55 kPa
  regulator when the zone's devices are tape, 170 kPa otherwise — per
  docs/knowledge/irrigation-numbers.md POC assembly order backflow → valve →
  filter → regulator → header).
- Devices at emitter cells, by the `PlotKind` of the plot whose ring contains
  the cell center (use `pointInRing` from geometry.ts; only plots in
  `zone.plotIds`): `tree-well` → `bubbler` (30 Lph), `bed` → `inline-tape`
  (flowLph = `(net.grid.cellM / 0.3) * 2.2` — 2.2 Lph per emitter at 0.3 m
  spacing, per irrigation-numbers.md), anything else (or no containing plot) →
  `emitter-pc` at `net.emitterLph` on a `feeder-6mm` stub segment of fixed
  0.3 m from the lateral to the device.
- Source facing: when a `SourceSpec` is given, the direction of the first
  segment leaving the source cell must lie within ±90° of `facingDeg`
  (angular distance on the circle, degrees clockwise-on-screen from +x). A
  violating layout is NOT altered — append a plain note to `system.notes`
  (e.g. "supply line leaves the tap against its facing") instead. No
  `SourceSpec` → no facing check.
- `materialize.test.ts` (vitest server project) builds this 10-cell network by
  hand (`cellM: 0.5`, source `(0,0)`, `tubingM: 4.5` = 9 edges × 0.5):
  `(0,0)` b0 `E` · `(1,0)` b1 `W|E` · `(2,0)` b2 `W|E|S` · `(3,0)` b3 `W|E` ·
  `(4,0)` b4 `W|S` · `(4,1)` b5 `N|S` · `(4,2)` b6 `N` emitter ·
  `(2,1)` b3 `N|S` · `(2,2)` b4 `N|E` · `(3,2)` b5 `W` emitter —
  with a yard whose only plot is a `tree-well` ring around cell `(4,2)`'s
  center, and asserts exactly: 5 `lateral-13mm` segments + 1 `feeder-6mm` stub,
  1 `tee`, 2 `elbow`s, 1 `bubbler` (30 Lph) + 1 `emitter-pc`, one kit; sum of
  `lateral-13mm` `lengthM` equals `net.tubingM` within 1e-6; every device
  reaches the kit walking `edges`; `facingDeg: 0` (east) → no facing note,
  `facingDeg: 180` → facing note present, geometry identical.
- One integration test: `buildPlan(sampleYard, sampleZones, { seed: 1 })`, then
  `materialize` each drip net → no throw, every system's lateral lengths sum to
  its net's `tubingM` within 1e-6, all devices reachable.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: the new module + test,
  `components.ts` (type additions only), and (optionally) re-exports from
  `src/lib/index.ts`.
