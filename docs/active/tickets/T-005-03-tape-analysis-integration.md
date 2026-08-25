---
id: T-005-03
story: S-005
title: tape-analysis-integration
type: bug
status: done
priority: high
phase: done
depends_on: [T-005-02]
---

## Context

Since the fence bed became a raised bed (T-005-01/02), the app shows it as
nearly unwatered: the zone card reads **0 avg mm/wk, 0% evenness, 9 L/week,
0.1 Lpm, verdict "under"**, and its station card says "1 dripper on the pipe."
The tape layout itself is fine — `tape.ts` lays 3 rows × 60 emitters and its
own conservation test passes — but the app's analysis path only sees the WFC
network's single header-cell emitter (1 × 4 Lph). The 180 tape emitters never
reach `analyze()` (and therefore the heatmap, zone stats, station draw, or the
program's runtime math).

Read first: `src/lib/irrigation/tape.ts` + tests, `analysis.ts` (how drip
emitters become cone splats), `plan.ts` (what buildPlan returns),
`src/lib/planner.svelte.ts` (what the page feeds to analyze), and the station
cards' flow source.

## Operator direction (supersedes T-005-02's header-only routing)

Beds go back on the WFC procedural treatment: `buildDripInput` forces every
in-bed cell to be an emitter cell again (soil-spacing lattice — the serpentine
dripline emerges from the solver, which is the point of this prototype), for
raised and at-grade beds alike. T-005-02's tape hardware semantics survive at
the MATERIALIZATION layer: the solved in-bed runs materialize as inline-tape /
dripline (2.2 Lph per 0.3 m), headered where the supply enters the bed, flush
ends at run tails, tape-rated control-zone kit on the zone. The templated
`layoutTape` row generator stays available but is no longer the buildDripInput
path for beds.

## Acceptance Criteria

- `buildDripInput`: bed plots (raised or not) contribute their full in-bed
  emitter lattice, restoring the WFC serpentine; existing wfc validity tests
  cover the solve.
- Every in-bed emitter flows through the whole pipeline: `analyze()` receives
  each emitter position with inline-tape flow (2.2 Lph) — extend the existing
  path, do not fork a second analysis path; document the choice in the module
  docblock.
- With the default regimen (45 min × 3/week) the sample-yard fence bed shows:
  avg mm/wk in a sane band for its 15 mm target (no longer 0 from missing
  emitters), litersPerWeek within ±15% of (in-bed emitter count × 2.2 Lph ×
  2.25 h), station draw consistent with that, and the heatmap paints the bed.
- Station cards and the program packer read the corrected flow (fence bed
  station no longer "0.1 Lpm" / "1 dripper"; plain-voice count reflects the
  dripline, e.g. "dripline through the bed, 130 drippers").
- A regression test locks the wiring end-to-end: buildPlan(sampleYard) →
  analyze → fence-bed ZoneStats litersPerWeek > 500 (the bug pinned it at 9).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
