---
id: T-003-09
story: S-003
title: movable-tap
type: task
status: done
priority: high
phase: done
depends_on: [T-003-08, T-009-02]
---

## Context

The tap's position drives everything — mainline length, wire runs, drip
routing, band budgets, head counts of feasible programs. Moving it should be
a first-class interaction that visibly recomputes the world, both as a
practical matter (the real bib is where it is) and to show the calculation
capability off.

Read first: `planner.svelte.ts`, `PlanView.svelte` headworks glyphs
(T-003-08), `laterals.ts`/mainline routing (T-009-02), `bom.ts`.

## Acceptance Criteria

- A "Move the tap" affordance on the headworks glyph: enter the mode, the
  plan shows candidate ground (structure edges highlighted — taps live on
  walls; open-ground placement allowed with a "needs a supply stub" note);
  click places the tap, everything recomputes through the existing busy path.
- The move is honest about constraints: placing the tap where routing fails
  (keep-outs sever paths, drip beds beyond the band budget) keeps the move
  but surfaces the plain-voice failures on the affected zone cards.
- **The delta readout** (the show-off): after a move, a dismissible clay card
  compares against the previous position: pipe meters, wire meters, tubing
  meters, fitting count, and worst-head pressure margin — signed, plain
  voice: "Moving the tap here saves 18 m of pipe and 12 m of wire; the far
  lawn corner loses 15 kPa of headroom." Derived from the BOM + audit of
  both plans; previous plan kept in memory only (no persistence).
- Tap position round-trips through the ingest formats where they carry one
  (data-poc, properties.poc) so imported yards respect a moved tap on
  re-import. Escape cancels the mode; keyboard reachable; aria labels.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
