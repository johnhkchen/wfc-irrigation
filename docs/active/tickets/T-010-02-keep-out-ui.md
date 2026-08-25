---
id: T-010-02
story: S-010
title: keep-out-ui
type: task
status: done
priority: medium
phase: done
depends_on: [T-010-01]
---

## Context

Keep-outs exist in the model (T-010-01); the user needs to place them on the
plan and see them respected. The drafting convention is a diagonal hatch.

Read first: `PlanView.svelte`, `planner.svelte.ts`, `isDiggable`.

## Acceptance Criteria

- A "Keep out" tool on the plan toolbar: click an existing plot to toggle its
  `keepOut` flag, or drag a rectangle on open ground to add a `Yard.keepOuts`
  ring; either action recomputes routing (busy state reused).
- Keep-out ground renders with a diagonal ink hatch (an SVG pattern, both
  themes-safe on the clay palette) plus a small label chip "no digging here";
  toggling off removes it.
- Plain-voice affordances: tool tip "Mark ground that must not be dug up — a
  deck, a slab, roots"; a note appears when a keep-out makes a station or
  drip zone unroutable ("The fence bed can't be reached — the keep-out blocks
  every path from the tap").
- Escape/second click exits the tool; keyboard reachable; aria labels.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
