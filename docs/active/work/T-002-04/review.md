# T-002-04 — ingest-ui

## What changed

- **`src/lib/components/ImportPanel.svelte` (new).** A clay-surface panel titled
  "Import a plan" in the aside, above the zone list. A textarea takes a paste, and the
  box around it takes a file drop (`dataTransfer.files[0].text()`, falling back to dropped
  `text/plain`). On every input it auto-detects the kind and reads it:
  text starting with `<` → `ingestSvg`; JSON with `schema_version: 'v0'` →
  `ingestCanonicalPlan`; JSON with `type: 'FeatureCollection'` → `ingestGeojson`. The three
  modules are imported by path from `src/lib/irrigation/ingest/`; `src/lib/index.ts` was left
  alone (no re-exports needed).
  - Success: a `✔ read` chip (icon + word), the provenance line — "Read from an SVG drawing
    — 7 plots." / "Read from GPS shapes — 5 plots." / "Read from a Plantastic drawing —
    6 plots.", real count, singular "1 plot" handled — the reader's notes listed beneath it,
    a `PlanView` preview of the parsed yard, and a raised `.clay-button` "Use this yard".
  - Failure: a `✕ can't read` chip and one plain sentence mapped from the typed error code
    (`not-svg` / `not-json` / `not-feature-collection` / `not-v0` → "Couldn't read that — it
    doesn't look like a drawing, GPS shapes, or a Plantastic plan."; `no-viewbox`,
    `bad-shape`/`bad-geometry`, `no-plots` each get their own plain line). The readers' own
    messages and codes never reach the screen.
- **`src/lib/planner.svelte.ts`.** `yard` is now `$state.raw<Yard>(sampleYard)` instead of a
  `readonly` field, plus a new `provenance = $state<string | null>(null)`. New
  `setYard(yard, provenance)` swaps the yard, stores the provenance line, empties `zones`,
  resets `colorIndex` / `#nextColor` / `#nextZoneNum`, clears `selectedPlotId`, drops the
  cached `#targetRaster`, clears the laid-out `sprinklers`/`dripNets` (they belong to the old
  yard), and calls `requestRebuild()`. The empty board then falls through to the existing
  unassigned-plots hint.
- **`src/lib/components/PlanView.svelte`.** New optional `yard?: Yard` prop. Absent, it draws
  `planner.yard` exactly as before. Present, it is a preview: ground, plots, and the tap only
  — heatmap, drip, heads, zone outlines, selection ring and the "Laying pipe…" chip are all
  keyed off `preview` and stay off, plots are non-interactive (no role/tabindex/handlers), and
  the hover readout skips the planner's water grid and says "no water planned yet".
- **`src/routes/+page.svelte`.** Mounts `<ImportPanel {planner} />` at the top of the aside.

## How it is tested

- `pnpm vitest --project=server --run` — 14 files, 131 tests, green. No engine test touched;
  no test was added, since everything new here is Svelte component code and the `server`
  project is node-only pure TS by convention.
- `pnpm build` — succeeds (so `ImportPanel`, `PlanView` and `+page` all compile).
- `pnpm check` after `pnpm gen` — 0 errors in any file this ticket touched. The remaining
  errors are all pre-existing scaffold: `src/routes/demo/**`, `src/lib/server/**`,
  `src/hooks.server.ts`, and stale `.svelte-kit/` build output.
- Prettier: `--check` clean on all four files (tabs).
- Detection and the error mapping were exercised directly against the three readers with a
  throwaway node test (since removed): a legend-filled `<rect>` SVG → 1 plot + 3 notes;
  a one-polygon `FeatureCollection` → 1 plot + 3 notes; `{"schema_version":"v0"}` →
  `bad-geometry`; `<svg></svg>` → `no-viewbox`. Every code that came back is in the map.

## Concerns

- **No automated coverage of the panel itself.** Detection, the provenance wording and the
  error mapping are only verified by hand and by that throwaway probe. A component test would
  need the `client` vitest project (browser/DOM), which nothing in this repo uses yet; adding
  that harness felt beyond this ticket. If the panel grows, that harness is the first thing
  to build.
- **Detection is by shape, not by validation.** JSON that is neither `schema_version: 'v0'`
  nor a `FeatureCollection` gets the generic "doesn't look like…" line rather than a reader's
  own more specific complaint. That is deliberate — we never guess a reader — but it means a
  v0 plan with a typo'd `schema_version` reads as "not a plan at all".
- **The textarea keeps its text after "Use this yard".** So the preview and provenance line
  stay on screen next to the "Now planning: …" line. Pasting a second plan replaces the
  preview but never the committed yard until the button is pressed again.
- **`setYard` also clears `sprinklers`/`dripNets`.** Not named in the acceptance criteria, but
  without it the old yard's heads and pipes would paint over the new yard for the frame
  before `requestRebuild()` lands.
