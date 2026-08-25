---
id: T-003-03
story: S-003
title: program-packer
type: task
status: done
priority: high
phase: done
depends_on: [T-003-02]
---

## Context

Stations (T-003-02) take turns — sequential operation is the norm, one
station at a time (`docs/knowledge/irrigation-numbers.md` §"Stations &
electrical"). They must all fit a pre-dawn watering window, and a station
whose heads rain faster than the soil drinks must cycle-and-soak: short
cycles, waits between — waits a smart packer fills with OTHER stations'
cycles (Hunter controller docs, §"Scheduling & audit"). This ticket packs
one morning's timeline; spreading a zone's runs across weekdays stays out of
scope (the window's `days` is carried as display metadata only). Read
`stations.ts`, `types.ts` (Regimen, Hydrozone, SprinklerLayout), and
`catalog.ts` (`headModel().precipMmPerHr`: spray 40, rotor 13 mm/hr) first.

## Acceptance Criteria

- New file `src/lib/irrigation/program.ts`, pure framework-free TS, exporting:
  - `WateringWindow`: `{ startMin: number; endMin: number; days: number[] }`
    (minutes from midnight; days 0–6, 0 = Sunday, metadata only) and
    `DEFAULT_WINDOW` = `{ startMin: 240, endMin: 540, days: [1, 3, 5] }`
    (4:00–9:00 — inside the extension pre-dawn-to-mid-morning guidance,
    per irrigation-numbers.md §"Stations & electrical").
  - `SOIL_INTAKE_MM_PER_HR`: `{ sand: 16, loam: 8, clay: 4 }` — midpoints of
    the basic-intake ranges in irrigation-numbers.md §"Soil buckets"
    (loam 6–10 mm/hr; sand 12.7–19.1; clay 2.5–5.1).
  - `StationRun`: `{ stationId: string; minutes: number; precipMmPerHr: number; intakeMmPerHr: number }`.
  - `Program`: `{ entries: { stationId: string; startMin: number; minutes: number; cycle: number }[]; fits: boolean; remedies: string[] }`.
  - `packWindow(runs: StationRun[], window: WateringWindow, concurrency?: number): Program`
    (concurrency default 1).
  - `programForPlan(stations: Station[], zones: Hydrozone[], sprinklers: SprinklerLayout[], dripNets: DripNetwork[], soil: SoilTexture, window: WateringWindow, concurrency?: number): Program`
    — station minutes = `round(zone regimen minutes × stationFlow / zoneFlow)`,
    min 1 (matched precipitation makes flow share = area share; the regimen's
    minutes are the zone's total valve-open budget, split across its
    stations); precip from the layout's head model, drip stations precip 0.
- Cycle-and-soak rule (state it in JSDoc): precip ≤ intake (or 0) → one
  cycle, no soak. Else `n = ceil(precip / intake)` cycles, minutes split as
  evenly as whole minutes allow (earlier cycles get the extra minute), and a
  station's next cycle may not start sooner than
  `ceil(cycleMinutes × (precip − intake) / intake)` minutes after the
  previous one ends — so its average rate, soak included, never beats the
  soil.
- Packing rule (deterministic, no rng): time starts at `window.startMin`; at
  most `concurrency` stations run at once and a station never overlaps
  itself; when a slot frees, run the ready station with the fewest completed
  cycles, ties by input order; when cycles remain but none is ready, advance
  to the earliest ready time — idle soak, which is the ONLY way soak counts
  against the window. `entries` sorted by `startMin`, ties by input order.
  `fits` = every entry ends ≤ `endMin`; when false, still emit the full
  overflowing timeline and push a plain-voice remedy naming the shortfall,
  e.g. "needs 40 more minutes: add a second morning, or split across two
  days" — kitchen-table words, no "makespan"/"scheduling horizon".
- `program.test.ts` (vitest server project):
  - Interleave, exact timeline: runs A, B, C each
    `{ minutes: 20, precipMmPerHr: 16, intakeMmPerHr: 8 }` (→ 2 cycles of
    10 min, soak ≥ 10), window `{ startMin: 240, endMin: 360 }` → entries
    exactly A@240, B@250, C@260, A@270, B@280, C@290 (each 10 min, cycles
    0,0,0,1,1,1), `fits: true`, `remedies: []`.
  - Idle soak: A alone, same window → A@240 and A@260 (the 250–260 soak sits
    idle), `fits: true`.
  - Overflow: A, B, C with `endMin: 290` → `fits: false`, ≥ 1 remedy whose
    text contains "10 more minutes".
  - Concurrency: A, B, C with concurrency 2 → last entry ends strictly
    earlier than with concurrency 1.
  - Integration: `programForPlan` on the sample yard (stations from
    T-003-02 at 30 Lpm, `DEFAULT_WINDOW`) → every station appears in
    `entries` at least once, and each station's summed entry minutes equal
    its computed runtime.
- No `Math.random`; no DOM/Svelte imports.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies.
