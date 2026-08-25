# T-006-04 — timeline-ui

The soil clock is now something you can watch: a moisture layer on the yard, a
scrubber under it that plays the fortnight, and one sparkline per zone against
the refill line.

Commit: `6d6eb68` — "T-006-04: watch the fortnight — a moisture layer, a
scrubber and per-zone sparklines".

## What changed

**`src/lib/heatmap.ts`** (modified)

- `HeatmapMode` is now `'depth' | 'vsTarget' | 'moisture'`; the two layers drawn
  off the weekly report keep their own narrower type, `WaterHeatmapMode`, which
  is what `renderHeatmap` takes — so the moisture layer cannot be handed to the
  wrong renderer.
- `moisturePct(storedMm, capacityMm)` — stored PAW as a percentage of a full
  bucket. NaN off watered ground, above 100 while a cell is still draining.
- `renderMoistureFrame(series, frame)` — one `MoistureSeries` frame as a PNG
  data URL through the existing `DEPTH_STOPS` steel-blue ramp (light dry, dark
  full; over-capacity clamps to the dark end), NaN cells transparent. Pure, no
  reactivity, same shape as `renderHeatmap`.
- `momentLabel(frame, stepHours)` — "Thursday, before dawn". The second week
  says "next Thursday" so the two halves of the fortnight never read the same.
  No frame numbers or hour counts reach the UI.
- `dayTicks(frameCount, stepHours)` — one tick per day, Mon…Sun twice over.

**`src/lib/heatmap.test.ts`** (new) — vitest, server project. Covers all three
pure helpers: percentages including the over-full and no-bucket cases, the
labels at every time-of-day boundary and across the week line, non-default step
sizes, a sweep asserting no frame ever labels itself with a digit or "frame",
tick labels/positions, and the empty series.

**`src/lib/planner.svelte.ts`** (modified) — the wiring:

- `series` is a `$derived` over yard/zones/hardware, so the fortnight re-runs on
  a structural or regimen change and never while the scrubber moves. Measured at
  ~12 ms for the sample yard, well inside the fast pass.
- `frame` is the only thing scrubbing touches. `frameUrl(frame)` draws a frame's
  PNG on first ask and keeps it in a plain (deliberately non-reactive) record,
  thrown away wholesale when the series underneath changes.
- `zoneCurves` — per-zone mean % PAW per frame via `zoneMoisturePct`; `moment`,
  `frameCount`, `refillPct` (= `MAD_PCT`), `setFrame`, `stepFrame`.
- `heatmap` returns the cached frame image in moisture mode and is otherwise
  untouched.

**`src/lib/components/Timeline.svelte`** (new) — play/pause, step back, step on,
the moment in words, a range scrubber over all 56 frames with day ticks beneath
it, and one row per zone: swatch, name, sparkline in that zone's fixed palette
color, the current reading. The refill line is drawn dashed and named in the key
as "time to water"; the cursor is named "where you are" — both chips are glyph +
word, never color alone. Play advances one frame every 200 ms; any manual move
pauses it. When the yard isn't showing moisture there's a "Watch it on the yard"
button that switches the layer.

**`src/lib/components/Legend.svelte`** (modified) — the mode switch is now three
plain-voice chips, "What lands" / "Next to its goal" / "Soil moisture", with a
dry→full ramp for the new one.

**`src/routes/+page.svelte`** (modified) — an "Across the fortnight" section
under the legend.

## How it is tested

- `pnpm vitest --project=server --run` — 242 passed, plus the one foreign
  failure noted below. `src/lib/heatmap.test.ts`: 10 tests, all green.
- `pnpm build` — clean. `pnpm check` / `svelte-check` — no complaint in any file
  this ticket touched; the only source errors are the pre-existing scaffold ones
  in `src/hooks.server.ts`, `src/lib/server/**` and `src/routes/demo/**`
  (CLAUDE.md's known noise).
- `npx prettier --check` clean on all six files; `npx eslint` clean.
- Browser smoke (`.lisa/attempts/T-006-04/1/work/smoke.mjs`, run against
  `pnpm dev` with the repo's own playwright): loads the page, switches to the
  moisture layer, drags the scrubber across all 56 frames twice, screenshots the
  timeline. No page errors, the SVG's `href` is a real PNG data URL, the label
  at frame 13 reads "Thursday, morning", and a full 56-frame sweep takes ~230 ms
  including Playwright's own round-trips — ~190 ms once the frames are cached.
  Nothing re-solves or re-simulates during a sweep.

## What still concerns me

- **A foreign test is failing the server project.**
  `src/lib/irrigation/__probe.test.ts` — an untracked scratch file that appeared
  mid-session alongside `src/lib/irrigation/recommend.ts`, i.e. the concurrent
  T-006-03 thread's working debris. It fails (`expect(out).toBe("")` against a
  printed probe dump), it is not this ticket's file, and I did not touch or
  commit it. Everything else in the project is green; delete that file and the
  suite is clean.
- **No component test for `Timeline.svelte`.** The client vitest project is a
  real-browser (playwright) project and the ticket asked for coverage of the
  pure helpers, which is what it has. The component is covered by the smoke
  script above rather than by a checked-in test.
- **The sample yard barely wets on screen.** Playing the fortnight shows a clean
  dry-down but only small bumps on watering mornings: at 15 min/run on loam the
  soil clock's intake cap admits ~2 mm while ET takes ~4 mm/day off a lawn, so
  the sample regimen loses ground all fortnight. That is T-006-01's physics
  reporting an underwatered sample, not a rendering problem — and arguably the
  timeline earning its keep — but anyone expecting a visible morning soak from
  the default plan should turn the minutes up first.
- **Frames redraw after any regimen change.** The cache is keyed on the series
  identity, so a slider drag throws all 56 images away. Only the visible frame
  is redrawn (they are drawn lazily), so this costs one small PNG per drag, not
  fifty-six.
