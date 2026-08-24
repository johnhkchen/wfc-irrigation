---
id: T-002-01
story: S-002
title: svg-ingest
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

The cheapest way to hand the planner a yard is a drawing — often LLM-drawn SVG.
This ticket parses one into the canonical `Yard` (see
`src/lib/irrigation/types.ts`: meters, y-down — SVG space already is — rings
not closed, `PlotKind`, `poc`, `supplyLpm`, `soil`). Engine code is pure and
framework-free: NO DOM, no `DOMParser`, no dependency — write a minimal
regex/state-machine extractor for the handful of shapes we accept. Sibling
tickets T-002-02/03 run in parallel on the same branch: do NOT edit
`src/lib/index.ts` or create shared ingest files; define this module's result
types locally in `svg.ts`.

## Acceptance Criteria

- New file `src/lib/irrigation/ingest/svg.ts`, pure framework-free TS, no new
  npm dependencies, exporting
  `ingestSvg(svg: string): SvgIngestResult` with
  `SvgIngestResult = { ok: true; yard: Yard; notes: string[] } | { ok: false; error: { code: 'not-svg' | 'no-viewbox' | 'bad-shape' | 'no-plots'; message: string } }`
  (types defined in this file). Malformed input always returns `ok: false` —
  the function never throws.
- Accepted elements: `<rect>`, `<polygon>`, `<circle>` (approximated as a
  16-vertex ring), and `<path>` whose `d` uses only absolute `M`/`L`/`Z`.
  Any other path command → `bad-shape` error naming the command.
- Plot kind: a `data-kind` attribute (`lawn|bed|tree-well|structure|paving`)
  wins; otherwise the fill-color legend (exact, case-insensitive hex):
  `#4caf50` → lawn, `#8d6e63` → bed, `#2e7d32` → tree-well, `#9e9e9e` →
  structure, `#bdbdbd` → paving. An element with neither is skipped with a
  note ("skipped a shape with no kind"). Document the legend in the module
  JSDoc.
- Scale: `viewBox` units are meters unless the root `<svg>` carries
  `data-meters-per-unit="<number>"`, in which case all coordinates and the
  yard size are multiplied by it. Coordinates are translated by −viewBox
  min-x/min-y so the yard spans `[0,w]x[0,h]`; `yard.size` = scaled viewBox
  dimensions. Missing `viewBox` → `no-viewbox` error.
- POC: an element with a `data-poc` attribute → its center. Otherwise default:
  the structure-plot ring vertex nearest the yard's bounding rectangle
  perimeter (tie-break lowest x, then lowest y); no structure → yard center.
  Either default appends a note saying the tap was guessed.
- Defaults noted, never silent: `supplyLpm: 30` and `soil: 'loam'` (the SVG
  can't know them) each append a note. `yard.id`/`name` from an `id` attribute
  on the root or `"imported-svg"`.
- `svg.test.ts` (vitest server project) with inline fixture strings:
  - A 2-lawn yard (viewBox `0 0 30 20`, two legend-colored rects, a `#9e9e9e`
    structure, a `data-poc` circle) round-trips: plot count, kinds, and each
    rect's `ringArea` within ±1% of width×height; `poc` at the marked center.
  - The same fixture with `data-meters-per-unit="0.5"` halves areas ×0.25 and
    `yard.size`.
  - A path fixture `M 0 0 L 4 0 L 4 3 Z` yields a 3-vertex ring (no repeated
    closing vertex — our `Ring` convention).
  - Malformed inputs: not-SVG text → `not-svg`; a `d` with `C` → `bad-shape`;
    legend-less shapes only → `no-plots`; each returns `ok: false`, none
    throws (assert via a wrapper, not try/catch-and-pass).
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `svg.ts` and `svg.test.ts` only.
