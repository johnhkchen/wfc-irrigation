---
id: T-003-04
story: S-003
title: electrical
type: task
status: done
priority: medium
phase: done
depends_on: [T-003-02, T-001-03]
---

## Context

Stations (T-003-02) make the electricals countable: a controller sized to
the station count, one solenoid valve per station, and wire laid in the pipe
trench from the POC out to each valve. All constants come from
`docs/knowledge/irrigation-numbers.md` §"Stations & electrical". Output
feeds the bill of materials from T-001-03 — import the `BomLine` type that
ticket landed (look in `src/lib/irrigation/`, likely `bom.ts` or
`components.ts`); never redeclare the shape. Read `stations.ts` and
`types.ts` (`Yard.poc`, `DripNetwork.source`, `GridSpec`) first.

## Acceptance Criteria

- New file `src/lib/irrigation/electrical.ts`, pure framework-free TS,
  exporting:
  - `CONTROLLER_SIZES` = `[4, 7, 10, 13, 16]` — 4-station base plus
    3-station modules, Hunter Pro-C pattern per irrigation-numbers.md.
  - `WireRun`: `{ stationId: string; valveAt: Vec2; lengthM: number; gauge: '18 AWG' | '16 AWG' }`.
  - `ElectricalPlan`: `{ controllerStations: number; solenoids: number; wireRuns: WireRun[]; transformerOk: boolean; notes: string[] }`.
  - `planElectrical(stations: Station[], sprinklers: SprinklerLayout[], dripNets: DripNetwork[], yard: Yard, opts?: { concurrency?: number }): ElectricalPlan`.
  - `wireGauge(lengthM: number): '18 AWG' | '16 AWG'` — 18 AWG default up to
    the **240 m (800 ft)** one-way limit; beyond it 16 AWG plus a plain-voice
    upgrade note on the plan ("that run is past 240 m — use thicker wire").
  - `electricalBom(plan: ElectricalPlan): BomLine[]`.
- Rules (JSDoc-cite sources as in `catalog.ts`):
  - Controller: smallest size in `CONTROLLER_SIZES` ≥ station count; more
    than 16 stations → keep 16 and push a note suggesting a second
    controller.
  - Solenoids: exactly one per station (Hunter 606800 class: **370 mA
    inrush / 210 mA holding**).
  - Valve position per station: drip station → its network's source cell
    center (`grid.origin + (col+0.5, row+0.5) · cellM`); sprinkler station →
    its head nearest `yard.poc` (ties by id). Wire follows the mainline
    trench, which this prototype routes straight:
    `lengthM = |poc − valveAt| + 2` (2 m slack, wire in the pipe trench per
    irrigation-numbers.md).
  - Transformer budget (matters only when `concurrency > 1`): 24 VAC
    **1.0 A**; `transformerOk` iff concurrency ≤ 2 (max master valve + 2
    solenoids energized) AND `0.37 + 0.21 × (concurrency − 1) ≤ 1.0`.
- `electrical.test.ts` (vitest server project), stations built at runtime
  from the sample yard (`buildPlan` seed 1, `buildStations(..., 30)`):
  - Controller: `controllerStations` is a member of `CONTROLLER_SIZES`, is
    ≥ the station count, and is the smallest such member (compute the
    station count from T-003-02's output — do not hardcode it).
  - Every station has exactly one wire run; every `lengthM` > 0 and ≤ 240;
    every gauge '18 AWG'; `solenoids` equals the station count.
  - `wireGauge(240)` = '18 AWG'; `wireGauge(241)` = '16 AWG'.
  - `transformerOk` true at concurrency 1 and 2, false at 3.
  - BOM: `electricalBom` yields one controller line (qty 1, plain-voice
    name naming its size), one solenoid line with qty = station count, and
    ≥ 1 wire line per gauge used with total meters > 0 (summed run lengths,
    rounded up to whole meters).
- No `Math.random`; no DOM/Svelte imports.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies.
