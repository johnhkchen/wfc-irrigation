---
id: T-012-03
story: S-012
title: layers-that-breathe
type: task
status: done
priority: medium
phase: done
depends_on: [T-012-01, T-009-03]
---

## Context

Every emitter dot, fitting dot, wire run, and label renders at once — the
plan reads as noise. Default to the calm view; put hardware minutiae behind a
Detail toggle; stop labels colliding.

Read first: `PlanView.svelte` layers, `Legend.svelte` toggles,
`planner.svelte.ts` layer state.

## Acceptance Criteria

- Two view levels, a clay-chip toggle beside the layer chips:
  - **Plan** (default): ground, keep-out hatching, coverage wedges, trunk
    pipes (mainline + laterals + drip runs at material widths), heads as
    glyphs, tap + valve boxes, heatmap when on. NO fitting dots, NO
    per-emitter dots (drip runs imply them), NO wire.
  - **Detail**: everything — fittings, emitters, wire runs, band shading.
- Plot name chips: render only for plots large enough at current size
  (> 40 px on screen), hide entirely while any card is open, and never
  overlap the tap/headworks glyphs (simple priority: headworks > selected
  plot > others).
- Layer chips regroup to stay ≤ 5 visible: Heads · Pipes · Water · Grow ·
  Detail (soil-moisture mode folds under Water's mode switch with the
  existing chips).
- Legend updates to describe only what's currently visible.
- Screenshot criterion: default Plan view of the sample yard shows the whole
  yard with no overlapping text and every pipe class distinguishable.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
