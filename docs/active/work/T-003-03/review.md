# T-003-03 — program-packer

## What changed

Two new files, both committed through `lisa commit-ticket` (d4ffcb8):

- `src/lib/irrigation/program.ts` — pure, framework-free TS. Exports
  `WateringWindow`, `DEFAULT_WINDOW` (4:00–9:00, Mon/Wed/Fri),
  `SOIL_INTAKE_MM_PER_HR` (sand 16 / loam 8 / clay 4 mm/hr, midpoints of the
  basic-intake ranges in irrigation-numbers.md §"Soil buckets"), `StationRun`,
  `Program`, `packWindow(runs, window, concurrency = 1)` and
  `programForPlan(stations, zones, sprinklers, dripNets, soil, window, concurrency = 1)`.
- `src/lib/irrigation/program.test.ts` — 9 tests in the vitest `server` project.

Nothing else was touched. No new dependencies, no `Math.random`, no DOM or
Svelte imports.

### How it works

`planCycles` turns one `StationRun` into cycles and soaks. Precip at or below
intake (or 0, which is drip) is one straight cycle and no soak. Above it,
`n = ceil(precip / intake)` cycles, minutes split as evenly as whole minutes
allow with the earlier cycles taking the extra minute, and each cycle owes
`ceil(cycleMinutes × (precip − intake) / intake)` minutes of rest before the
next may start — the wait it takes the soil to swallow that cycle's surplus.
The rule is stated in the function's JSDoc.

`packWindow` is an event loop over the clock, no rng: start at `window.startMin`,
keep at most `concurrency` valves open, never overlap a station with itself,
and when a slot frees give it to the ready station with the fewest completed
cycles (ties by input order). When cycles remain but nobody is ready the clock
jumps to the earliest ready minute — idle soak, the only way soaking costs the
window anything. Entries come back sorted by `startMin`, ties by input order.
`fits` is false when any entry ends past `endMin`; the full overflowing timeline
is still returned, plus one remedy naming the shortfall in plain words
("needs 40 more minutes: add a second morning, or split across two days").

`programForPlan` gives each station `round(zone regimen minutes × station flow /
zone flow)`, floored at 1. Matched precipitation means flow share is area share,
so splitting the zone's valve-open budget by flow leaves every part of the zone
equally watered. Precip comes from the layout's head model; drip stations get 0.

## How it is tested

`pnpm vitest --project=server --run` — 17 files, 163 tests, all green.

Covering the ticket's list:

- **Interleave, exact timeline** — A/B/C at 20 min, 16 mm/hr on 8 mm/hr intake,
  window 240–360: entries are exactly A@240, B@250, C@260, A@270, B@280, C@290,
  10 minutes each, cycles 0,0,0,1,1,1, `fits: true`, `remedies: []`.
- **Idle soak** — A alone: A@240 and A@260, `fits: true`.
- **Overflow** — same three with `endMin: 290`: `fits: false`, all six entries
  still emitted, a remedy containing "10 more minutes".
- **Concurrency** — 2 slots finish strictly earlier than 1 (280 vs 300).
- **Integration** — `programForPlan` on the sample yard (T-003-02 stations at
  30 Lpm, `DEFAULT_WINDOW`): every station appears at least once, and each
  station's summed entry minutes equal `round(zone minutes × flow share)`.

Three beyond the list: a drip-style station (precip 0) runs straight through; an
uneven split (21 min, 40 mm/hr on 8) gives cycles 5,4,4,4,4 with each cycle's
own gap ≥ its owed soak and each cycle-plus-soak averaging at or under intake;
and the sample yard's spray stations cycle `ceil(40 / 8) = 5` times while the
drip station stays on one.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no error in either
new file — the remaining output is the pre-existing scaffold noise CLAUDE.md
records (`worker-configuration.d.ts`, better-auth/drizzle demo, `.svelte-kit`
build output). `pnpm exec eslint` on both files is clean, and both are
prettier-formatted with tabs.

## What still concerns you

- **`WateringWindow.days` is optional, not required.** The ticket writes the
  shape as `{ startMin; endMin; days: number[] }`, but its own test cases pass
  windows literally written as `{ startMin: 240, endMin: 360 }`, which will not
  typecheck against a required field. I made `days` optional so both read true;
  `DEFAULT_WINDOW` carries `[1, 3, 5]`. If required is what was meant, it is a
  one-word change plus `days: []` in four test literals.
- **Cycle count is clamped to whole minutes.** A station wanting 3 minutes at
  40 mm/hr on clay would ask for 10 cycles; it gets 3 cycles of 1 minute instead
  of ten zero-minute entries. Documented in the code, not in the ticket.
- **Nothing enforces the window on the caller.** `packWindow` will happily pack
  a timeline that runs hours past `endMin` — that is the ticket's design (emit
  the overflow, flag it), but a UI consuming this must read `fits` rather than
  assume the entries land inside the window.
- **Days are carried, never scheduled.** Spreading a zone's weekly runs across
  `days` is explicitly out of scope here; anything that needs a week rather than
  a morning has to build on top.
- `src/lib/irrigation/types.ts` was already modified in the working tree when
  this attempt started. It is not owned by this ticket and I left it alone.
