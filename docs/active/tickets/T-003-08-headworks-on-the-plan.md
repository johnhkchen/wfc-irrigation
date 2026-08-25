---
id: T-003-08
story: S-003
title: headworks-on-the-plan
type: task
status: done
priority: high
phase: done
depends_on: [T-003-04, T-001-03]
---

## Context

The plan can't assume the user knows where the timer, backflow preventer,
valve manifold, filter, and pressure reducer go — placing them IS part of the
deliverable. The components exist in the BOM (T-001-03) and the electrical
model (T-003-04); nothing draws them at their place on the plan.

Read first: `src/lib/components/PlanView.svelte`, the station/electrical
modules, `bom.ts`, and the station-diagram components from T-003-05.

## Acceptance Criteria

- The plan renders a **headworks assembly** at the tap: timer/controller on
  the wall beside the tap, then backflow preventer, then the valve manifold
  with one small labeled valve glyph per station (numbered to match the
  station cards). Each drip zone's control-zone kit (filter → pressure
  reducer) draws inline where that zone's supply leaves the manifold.
- Every glyph is icon + word, never icon alone (dataviz status rule); labels
  in plain voice: "Timer — 10 stations, on the wall by the tap", "Valve 7 —
  fence bed", "Filter + pressure reducer — protects the drip".
- Click/hover a glyph → a small card naming the part exactly as its BOM line
  prints it (one source of truth: read from `billOfMaterials`, don't restate).
- The per-station printable diagrams (T-003-05) include the same headworks
  strip so an installer sees the assembly on every page.
- Keyboard reachable with aria-labels; clay chrome; layout must not cover the
  POC hover readout.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
