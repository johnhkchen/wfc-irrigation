---
id: T-003-05
story: S-003
title: station-diagrams
type: task
status: done
priority: medium
phase: done
depends_on: [T-003-02, T-001-03]
---

## Context

Stations (T-003-02) deserve a surface a person can hold: one card per
station with a mini plan, its numbers in plain words, and a print layout for
carrying into the yard — plus the parts list from T-001-03. UI ticket:
Svelte 5 runes throughout — **use the svelte MCP tools** (list/get docs
sections) to confirm runes, snippets, and event APIs before writing
component code. Read `src/lib/planner.svelte.ts` (Planner state, zone
colors), `src/lib/components/PlanView.svelte` (SVG conventions, y-down),
`ZoneCard.svelte` (card idiom, icon+word status), and `src/lib/b28-clay.css`
first. Chrome is b28-clay only — no invented palettes; zone colors come from
`planner.zoneColor`.

## Acceptance Criteria

- New components in `src/lib/components/`:
  - `StationMiniPlan.svelte` — small SVG (viewBox = yard size) drawing plots
    muted (reuse PlanView's ground colors), the station's own heads/pipes at
    full strength in the zone color, and every other head/pipe ghosted at
    ~0.15 opacity. PlanView itself stays untouched.
  - `StationCard.svelte` — a `clay-surface` card: mini plan, plain-voice
    title and summary (exact register: "Station 2 — front lawn, west half.
    Draws 24 Lpm for 15 minutes."), and valve + wire callouts ("Valve 2 ·
    about 14 m of wire from the tap").
  - `StationsView.svelte` — all station cards, grouped by zone in zone
    order.
  - `BomTable.svelte` — the T-001-03 parts list (`BomLine[]`), grouped by
    category with per-category subtotals, plus a `clay-button` "Copy as
    text" that writes a tab-separated plain-text table via
    `navigator.clipboard.writeText` and confirms with an icon + word chip
    ("✓ copied"), never color alone.
- Mounted from `src/routes/+page.svelte` as a "Stations" section (heading +
  cards + parts table) below the existing plan; `Planner` grows a
  `$derived` `stations` from `buildStations(sprinklers, dripNets, yard.supplyLpm, seed)`.
- Card numbers, computed in the component (stated here so this ticket stands
  alone; if `program.ts` / `electrical.ts` from T-003-03/T-003-04 have
  already landed, read from them instead of recomputing):
  - Runtime minutes = `round(zone regimen minutes × station flow / zone flow)`, min 1.
  - Wire meters = `ceil(distance(yard.poc, valve) + 2)`; valve = drip
    network's source cell center, or the station's head nearest the POC.
  - Locator phrase ("west half" style) only when a zone has 2+ stations:
    from the station centroid's cell in a 3×3 split of the yard box —
    "north-west corner / north side / north-east corner / west half /
    middle / east half / south-west corner / south side / south-east
    corner" (y-down: north = top of screen).
- Copy voice is kitchen-table throughout: "parts list", "tap", "wire",
  "valve", "station" — never "BOM", "POC", "hydrozone", "solenoid count" in
  any UI string.
- Print stylesheet (`@media print` in the components): one station card per
  page (`break-after: page`), ink on white — clay shadows and background
  tints off, black text on white, 1px borders; the parts table prints after
  the cards. Verify in the browser print preview (or a Playwright
  `emulateMedia({ media: 'print' })` screenshot) that each card starts a new
  page, and say in review.md how it was checked.
- `pnpm check` and `pnpm build` green apart from the pre-existing
  `worker-configuration.d.ts` scaffold complaint (see CLAUDE.md);
  `pnpm vitest --project=server --run` still fully green; prettier-formatted
  (tabs).
- No new npm dependencies.
