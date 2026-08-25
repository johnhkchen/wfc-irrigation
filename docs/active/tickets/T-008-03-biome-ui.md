---
id: T-008-03
story: S-008
title: biome-ui
type: task
status: done
priority: low
phase: done
depends_on: [T-008-02]
---

## Context

UI ticket: the biome mosaic (T-008-02) becomes a layer you can browse — the
heatmap's sibling that answers "what could grow here". Categorical fills over
the plan, a legend you can read without seeing color, a reshuffle button, and
a friendly card when you click a patch.

Read first: `src/lib/planner.svelte.ts` (runes store, `layers` toggles,
`seed`, zone palette rules), `src/lib/components/PlanView.svelte` and
`Legend.svelte` (how layers render today), `src/lib/b28-clay.css` (chrome
comes from the kit), `src/lib/irrigation/biomes.ts` (`PlantingClass` order,
`BiomeMosaic`, `collapseBiomes`), and CLAUDE.md's color rules. Use the svelte
MCP tools while implementing (docs lookup + component review) — Svelte 5
runes syntax only.

## Acceptance Criteria

- A "what could grow here" layer on the plan view: the `BiomeMosaic` rendered
  as categorical fills over the yard (cell rects or a PNG data URL in the
  style of `src/lib/heatmap.ts` — pick one, keep it smooth), toggleable
  alongside the existing layers, computed off the current `MoistureSeries` +
  seed and never recomputed during pan/hover.
- Colorway: a documented 7-class categorical palette in `PlantingClass`
  order that starts from the four fixed zone hexes `#3e68a8 #b55f3b #00917d
  #a3841f` and EXTENDS them with three new hexes chosen by the implementer —
  the zone four are never repainted or reordered. The extended set must be
  validated for color-vision deficiency the way the zone palette was: run
  the dataviz validator (load the `dataviz` skill; use its runnable palette
  validator) and record the passing result in a code comment next to the
  palette. Never rely on color alone anywhere in this layer.
- Legend: chips for all 7 classes, each swatch + icon + word (e.g. a tiny
  glyph per class), plain kitchen-table names — "succulents", "natives",
  "veggies" are fine; never botanical or trade jargon. All 7 listed even
  when a class doesn't appear in the current mosaic (dimmed is fine).
- Reshuffle: a b28-clay button ("Reshuffle planting") that bumps the biome
  seed (`seed++` style, seeded determinism — no `Math.random`) and
  re-collapses; the mosaic visibly changes, layout does not re-solve
  sprinklers or drip.
- Click a patch → a plain-voice card (b28-clay surface): one sentence naming
  the ground and the class, plus 2–3 example plants — e.g. "This dry sandy
  corner suits natives — manzanita, ceanothus, yarrow." Example plants come
  from a small exported per-class table (3 names each) in a UI-side module;
  keep `src/lib/irrigation/` free of prose tables.
- Copy check: no UI string says "biome", "WFC", "suitability", "collapse",
  or "hydrozone" — the layer is called "what could grow here".
- Any new pure helpers (mosaic → fills, patch lookup at a click point) live
  in framework-free TS with vitest server-project coverage.
- `pnpm vitest --project=server --run` fully green; `pnpm check` and
  `pnpm build` pass with no NEW complaints (the pre-existing
  `worker-configuration.d.ts` scaffold complaint is not yours — see
  CLAUDE.md); prettier-formatted (tabs).
- No new npm dependencies.
