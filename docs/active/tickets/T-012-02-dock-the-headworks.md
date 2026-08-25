---
id: T-012-02
story: S-012
title: dock-the-headworks
type: task
status: done
priority: high
phase: done
depends_on: [T-012-01]
---

## Context

The headworks schematic (timer → backflow → valves → filters) currently
floats as a large panel over the middle of the yard, hiding the very plan it
explains. It belongs in a dock; the plan keeps only a compact assembly at the
tap.

Read first: the T-003-08 headworks components, `PlanView.svelte`, the station
cards section layout.

## Acceptance Criteria

- The valve-manifold schematic moves out of the plan overlay into a
  collapsible clay strip directly below the plan ("The headworks"), collapsed
  by default to a one-line summary ("Timer, backflow, 8 valves, 2 filter +
  reducer kits — open"); expanding shows the full strip from T-003-08 with
  its part cards (now in the shared card slot).
- On the plan, the headworks shrinks to: the tap glyph, a small timer glyph
  on the wall, and one valve-box glyph per manifold — each clickable, which
  expands the dock and highlights the matching schematic node.
- Nothing in the default plan view overlays the yard except the busy chip
  and the (single) open card.
- Print/station diagrams unchanged (they already embed their own strip).
- Keyboard + aria as per house rules.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
