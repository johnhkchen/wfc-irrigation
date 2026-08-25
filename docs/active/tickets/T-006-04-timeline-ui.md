---
id: T-006-04
story: S-006
title: timeline-ui
type: task
status: done
priority: low
phase: done
depends_on: [T-006-01]
---

## Context

UI ticket: the soil clock (T-006-01) becomes something you can watch. A time
scrubber under the heatmap plays the fortnight frame by frame — the yard
visibly wets on watering mornings and dries down between them — and a
per-zone sparkline shows each zone's mean moisture against its refill line.

Read first: `src/lib/planner.svelte.ts` (Svelte 5 runes store; note the
two-speed recompute pattern and the seeded-determinism rule),
`src/lib/heatmap.ts` (raster → PNG data URL; `DEPTH_STOPS` steel-blue ramp),
`src/routes/+page.svelte` and `src/lib/components/` (existing chrome),
`src/lib/b28-clay.css` (use the kit's tokens/primitives — don't invent
palette), and `src/lib/irrigation/soilclock.ts` (`MoistureSeries`: frames are
mm of stored PAW; `capacityMm` gives 100%). Use the svelte MCP tools while
implementing (docs lookup + component review) — Svelte 5 runes syntax only.

## Acceptance Criteria

- `src/lib/heatmap.ts` gains a `'moisture'` mode: renders one
  `MoistureSeries` frame as % of PAW (frame / capacity, clamped 0–100%+)
  through the existing sequential steel-blue ramp (`DEPTH_STOPS` — light =
  dry, dark = full), NaN cells transparent, pure function, no reactivity.
- New component `src/lib/components/Timeline.svelte` under the heatmap:
  - a scrubber (range input or equivalent) over all 56 frames, plus
    play/pause and single-step buttons styled with b28-clay primitives
    (`.clay-button` etc.); what looks pressable is pressable.
  - a current-moment label in plain kitchen-table voice: day name + time of
    day, e.g. "Thursday, before dawn" / "Monday, midafternoon" — never
    "frame 23" or "t+138h" in the UI.
  - day tick labels along the scrubber (Mon … Sun × 2).
  - per-zone sparklines of zone-mean % PAW across the series, each in its
    zone color (`ZONE_PALETTE` via `planner.zoneColor` — never repainted),
    with the 50% PAW refill line drawn and labeled in plain words (e.g.
    "time to water" — not "MAD"). Status/legend chips are icon + word, never
    color alone.
- Wiring in `planner.svelte.ts`: the `MoistureSeries` is computed once per
  structural/regimen change (same cadence as the slow `buildPlan` pass or a
  `$derived` off the report — NOT per scrub), and the 56 frame images are
  precomputed or memoized so scrubbing re-solves and re-simulates nothing.
  Scrubbing all 56 frames stays smooth — moving the thumb only swaps an
  already-rendered image and moves the sparkline cursor.
- The water layer toggle: moisture mode joins the existing heatmap mode
  switch (depth / vs target / moisture) with plain-voice labels (e.g. "what
  lands", "next to its goal", "soil moisture").
- Any pure helpers added to `src/lib/heatmap.ts` get vitest coverage in the
  server project where they are framework-free (e.g. the day/time label
  formatter: frame index → "Thursday, before dawn").
- `pnpm vitest --project=server --run` fully green; `pnpm check` and
  `pnpm build` pass with no NEW complaints (the pre-existing
  `worker-configuration.d.ts` scaffold complaint is not yours — see
  CLAUDE.md); prettier-formatted (tabs).
- No new npm dependencies.
