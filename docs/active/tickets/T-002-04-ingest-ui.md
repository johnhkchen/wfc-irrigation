---
id: T-002-04
story: S-002
title: ingest-ui
type: task
status: done
priority: medium
phase: done
depends_on: [T-002-01, T-002-02, T-002-03]
---

## Context

The three ingest modules (T-002-01/02/03) exist; this ticket gives them a
door. Read `src/lib/planner.svelte.ts` (the `Planner` class — note `yard` is
currently a `readonly` sample, `#targetRaster` is cached against it, and
`unassigned` already renders the no-zones hint), `src/routes/+page.svelte`
(clay chrome layout: PlanView in the main column, zone cards in the aside),
and `src/lib/components/PlanView.svelte`. Svelte 5 runes throughout — use the
svelte MCP tools to check current runes/component syntax before writing.
Copy is plain kitchen-table voice (see CLAUDE.md): "plan", "drawing", "plots",
"tap" — never "ingest", "parse", "canonical", "GeoJSON parsing failed".

## Acceptance Criteria

- New `src/lib/components/ImportPanel.svelte` mounted in the `+page.svelte`
  aside above the zone list: a clay-surface panel titled "Import a plan" with
  a textarea (paste) that also accepts file drop; on input it auto-detects the
  format — text starting with `<` → `ingestSvg`; JSON with
  `schema_version: 'v0'` → `ingestCanonicalPlan`; JSON with
  `type: 'FeatureCollection'` → `ingestGeojson` — importing the three modules
  by path from `src/lib/irrigation/ingest/`.
- On a successful read: a provenance line in plain voice — "Read from an SVG
  drawing — 7 plots." / "Read from GPS shapes — 5 plots." / "Read from a
  Plantastic drawing — 6 plots." (real plot count), the ingest notes listed
  beneath it, and a preview of the parsed yard rendered in `PlanView` via a
  new optional `yard?: Yard` prop (defaults to `planner.yard`; when set,
  PlanView draws plots + POC only — heads/drip/water layers are keyed to the
  planner and stay off for a preview).
- On a failed read: the panel shows the typed error in plain voice
  ("Couldn't read that — it doesn't look like a drawing, GPS shapes, or a
  Plantastic plan."), never a raw error code or exception text.
- A raised clay "Use this yard" button commits: `Planner` gains
  `setYard(yard: Yard, provenance: string)` which replaces `yard` (now
  `$state.raw`, no longer `readonly`), clears `zones` to `[]`, resets
  `colorIndex`/color and zone counters, clears `selectedPlotId`, invalidates
  `#targetRaster`, stores the provenance line for display, and calls
  `requestRebuild()`. The empty board then shows the existing
  unassigned-plots hint, and the provenance line stays visible on the panel.
- Buttons genuinely press (clay kit primitives from `src/lib/b28-clay.css` —
  `.clay-surface`/`.clay-button` etc.; no invented palette), status chips are
  icon + word, and every UI string passes the kitchen-table test — no
  "hydrozone", "SVG ingest", "FeatureCollection", or "canonical" visible to
  the visitor.
- `pnpm vitest --project=server --run` stays fully green (existing engine
  tests untouched); `pnpm check` introduces no new errors beyond the
  pre-existing `worker-configuration.d.ts` scaffold complaint (run `pnpm gen`
  if it blocks); `pnpm build` succeeds; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `ImportPanel.svelte` (new),
  `planner.svelte.ts`, `PlanView.svelte`, `+page.svelte`, and (optionally)
  re-exports from `src/lib/index.ts` for the three ingest modules.
