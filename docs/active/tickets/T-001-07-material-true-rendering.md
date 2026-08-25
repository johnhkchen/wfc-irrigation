---
id: T-001-07
story: S-001
title: material-true-rendering
type: task
status: done
priority: high
phase: done
depends_on: [T-001-06]
---

## Context

The plan currently draws pipes as an abstract graph: uniform hairlines in zone
colors. It should read like the materials themselves — an installer's drawing,
not a math diagram. Pipe width follows actual size, linework follows material
(black poly, white PVC, flat drip tape), and the standard drafting convention
marks buried runs (dashed). Zone identity moves off the pipe and onto emitters,
head wedges, and labels — where it already lives.

Read first: `src/lib/components/PlanView.svelte` (post-T-001-06 spline paths),
`components.ts` pipe classes and diameters, `bom.ts` line naming, the
b28-clay tokens, and the T-003-08 headworks glyphs if landed.

## Acceptance Criteria

- **Width is data**: stroke width per pipe class = nominal OD × one exported
  legibility constant `PIPE_RENDER_SCALE = 5` (meters of viewBox per meter of
  pipe): mainline 25 mm → 0.125, lateral 13 mm poly → 0.065, feeder 6 mm →
  0.03, drip tape 16 mm flat → 0.08. Classes must stay visually proportional —
  changing the constant rescales all of them together.
- **Material linework** (shape/width/dash carry the encoding — never hue
  alone): poly lateral = solid round-capped line in the ink token (poly is
  black pipe); PVC mainline = off-white core with a thin ink casing, **dashed
  where buried** (mainline is buried by definition; drip laterals on the
  surface stay solid); drip tape = a flat band with emitter tick marks at the
  0.3 m spacing; feeder = thin warm-gray line.
- **Zone identity relocates**: emitter dots, head arcs, and the small run tag
  chips keep the zone categorical colors; pipes no longer wear them.
- Sprinkler heads render as small pop-up-body glyphs (body circle + nozzle
  tick oriented to arcStartDeg + arcDeg/2) instead of bare dots.
- Legend gains a "what the lines are" row: actual line samples with plain
  words — "13 mm poly, on the surface", "25 mm PVC, buried (dashed)",
  "drip tape". Hovering any run names it as the BOM prints it
  ("13 mm poly — 6.2 m run").
- Station diagrams and print styles inherit the same linework (ink-on-white
  stays legible: dashes and widths survive grayscale).
- Screenshot criterion: at default zoom the three pipe classes are
  distinguishable by width + linework alone with the legend covered.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
