---
id: T-001-06
story: S-001
title: spliney-drip-rendering
type: task
status: done
priority: high
phase: done
depends_on: [T-001-05]
---

## Context

The plan draws drip runs as hard 90° cell-to-cell segments, so poly tubing
reads as rigid conduit. Real poly sweeps its turns — and the bend-rules ticket
(T-001-05) now classifies exactly which turns are swept bends vs. real
fittings. The rendering should say the same thing: smooth curves where the
tubing curves, square corners + a fitting dot only where a fitting exists.

Read first: `src/lib/components/PlanView.svelte` drip layer, the bend
classification from T-001-05, `src/lib/planner.svelte.ts`.

## Acceptance Criteria

- Drip runs render as continuous SVG `<path>`s per run (not per-cell segments):
  at each swept-bend turn the corner is rounded with a quadratic curve of
  radius ≈ 0.18 m (sub-cell, so neighboring geometry is untouched); feeder
  (6 mm) stubs may curve freely; turns classified as fittings (mainline
  elbows, kink-chain elbows) stay square and get a small fitting dot in the
  zone color.
- Emitter dots, band structure, and hover behavior unchanged; path direction
  follows the tree (source → leaves) so dash/animation could be added later.
- Visual check criterion: a screenshot of the sample yard shows no zigzag
  staircase reading as squared conduit — turns read as tubing.
- No engine changes; rendering-only. `pnpm check` and `pnpm build` introduce
  no new errors; prettier-formatted (tabs). No new npm dependencies. Use the
  svelte MCP tools if available in your session.
