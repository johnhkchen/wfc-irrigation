---
id: T-009-03
story: S-009
title: lateral-rendering
type: task
status: done
priority: medium
phase: done
depends_on: [T-009-01, T-001-07]
---

## Context

Routed laterals and mainline must appear on the plan with the material-true
linework (T-001-07): buried pipe dashed, widths by class, no zone-colored
abstractions — and each station card's mini plan shows only its own pipes.

Read first: `PlanView.svelte` post-T-001-07, station card components,
`laterals.ts` output shape.

## Acceptance Criteria

- Plan renders lateral networks (19 mm poly linework) and the mainline
  (25 mm PVC, dashed-buried) under the heads layer; heads visually connect —
  no floating heads at default zoom (screenshot criterion).
- Station cards' mini plans filter to that station's lateral network + its
  manifold takeoff; print styles keep dashes legible in grayscale.
- Layer toggle "Pipes" covers laterals + mainline together with the drip
  toggle unchanged; hover names runs like the BOM ("19 mm poly — 8.5 m run").
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
