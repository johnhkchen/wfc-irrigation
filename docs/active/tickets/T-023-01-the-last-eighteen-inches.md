---
id: T-023-01
story: S-023
title: the-last-eighteen-inches
type: task
status: done
priority: high
phase: done
depends_on: [T-022-02]
---

## Context

Laterals currently route TO each head, so every head position bends the
trunk. In the ground, a head connects through up to ~18" of flexible swing
pipe — the trunk holds its line, the flex covers the gap, absorbs impact,
and makes head repairs a hand-tool job. `FEEDER_STUB_M = 0.3` in
`materialize.ts` is this idea's small ancestor; grow it into the model.

Read first: `materialize.ts` (`FEEDER_STUB_M`), `laterals.ts` (head
terminals), `freespace.ts` targets, `catalog.ts`/`components.ts` (add the
swing assembly as a device/fitting), the grain work (T-021-02 — straight
trunks are the point).

## Acceptance Criteria

- Exported `SWING_PIPE_MAX_M = 0.45` (~18", with the rule-of-thumb cited
  in the comment). Sprinkler-head terminals relax: a lateral satisfies a
  head if its taut polyline passes within `SWING_PIPE_MAX_M` of the head's
  position over diggable ground; the closing gap is a swing assembly —
  never trenched, never scored as tubing meters, one per head in the BOM
  ("swing joint kit"), priced as a device in `components.ts`.
- Routing uses the relaxation: head targets become disks of radius
  `SWING_PIPE_MAX_M`, so the Steiner/grain machinery can hold a straight
  trunk past a row of slightly-offset heads instead of zigzagging to
  touch each one. Emitter-side drip terminals are NOT relaxed (drippers
  sit on the line); tree-well bubblers may use the existing feeder stub
  as today.
- Rendering: the swing connection draws as the short flex curve from
  lateral to head glyph (distinct from lateral linework, existing spline
  path); Detail view only, per S-012 layer rules.
- Tests with teeth: a constructed row of 6 heads alternating ±0.3 m about
  a line ships a lateral with ZERO turns and 6 swing joints (control
  without the relaxation has ≥ 4 turns); kidney-lawn total turning
  strictly drops vs. pre-relaxation control (same seeds); no swing exceeds
  `SWING_PIPE_MAX_M` (validator-level check in the audit family); BOM
  swing-joint count == head count on every fixture; hydraulic audit
  unchanged (swing loss is inside the head's existing allowance — say so
  in the comment).
- Determinism; all fixtures validator- and audit-green.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
