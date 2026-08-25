---
id: T-012-01
story: S-012
title: one-card-at-a-time
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

The plan can currently show a BOM part card, the tap-move delta card, and a
toolbar tooltip simultaneously, stacked over the yard and each other. A calm
surface shows exactly one.

Read first: `PlanView.svelte` overlay/card rendering, the headworks part
cards (T-003-08), the tap delta card (T-003-09), toolbar tooltips (T-010-02).

## Acceptance Criteria

- One shared floating-card slot in the planner state: opening any card
  (part card, delta card, hover readout pin, future cards) closes the
  previous one; Escape or outside-click closes; the opener gets focus back.
- Tooltips (toolbar and glyph) suppress while any card is open.
- Placement never covers the card's own subject: cards anchor beside their
  glyph, flipping quadrant automatically at the plan's edges; the tap delta
  card docks to the plan's bottom-right corner instead of floating mid-yard.
- The hover readout chip hides while a card is open.
- Keyboard: cards reachable and dismissible without a pointer; aria-modal
  semantics on the card slot.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
