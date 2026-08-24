---
id: T-002-02
story: S-002
title: geojson-ingest
type: task
status: done
priority: medium
phase: done
depends_on: []
---

## Context

A yard walked with a phone arrives as WGS84 GeoJSON. This ticket projects it
into the engine's plan-local frame (see `src/lib/irrigation/types.ts`: meters,
x right, y DOWN — latitude grows up, so y must be negated). Sibling tickets
T-002-01/03 run in parallel on the same branch: do NOT edit `src/lib/index.ts`
or create shared ingest files; define this module's result types locally in
`geojson.ts`.

## Acceptance Criteria

- New file `src/lib/irrigation/ingest/geojson.ts`, pure framework-free TS,
  exporting `ingestGeojson(json: string): GeojsonIngestResult` with
  `GeojsonIngestResult = { ok: true; yard: Yard; notes: string[] } | { ok: false; error: { code: 'not-json' | 'not-feature-collection' | 'bad-geometry' | 'no-plots'; message: string } }`
  (types defined in this file). Never throws — bad JSON returns `not-json`.
- Accepts a `FeatureCollection` of `Polygon` (plot rings; exterior ring only,
  drop GeoJSON's repeated closing vertex — our `Ring` is not closed) and
  `Point` features. `properties.kind` maps directly to `PlotKind`
  (`lawn|bed|tree-well|structure|paving`); a `Point` with
  `properties.kind === 'poc'` sets the POC. Features with unknown or missing
  kind are skipped with a note. No polygons at all → `no-plots`.
- Projection — equirectangular about the collection centroid, encode exactly
  this: with `φ0, λ0` the mean latitude/longitude over all coordinates (in
  radians) and `R = 6371000` m, each `(λ, φ)` maps to
  `x = R·(λ−λ0)·cos(φ0)`, `y = −R·(φ−φ0)` — y NEGATED because plan-space y is
  DOWN and latitude is up.
- Framing: after projection, translate so the feature bounding box's min
  corner sits at `(1, 1)`; `yard.size` = bbox dimensions + 2 m (a 1 m margin
  each side).
- Defaults noted, never silent: no `poc` Point → the structure-plot vertex
  nearest the bbox perimeter, else yard center, with a note; `supplyLpm: 30`
  and `soil: 'loam'` each append a note. `yard.id`/`name` `"imported-geojson"`
  unless the collection has a `name`.
- `geojson.test.ts` (vitest server project), fixtures inline around a known
  location (use 45°N, 6°E): a square built from `Δφ = 10/R` and
  `Δλ = 10/(R·cos 45°)` radians (10 m × 10 m by construction) projects to
  `ringArea` within 1% of 100 m²; the northernmost feature of a two-feature
  fixture gets the smallest y (y-down verified); `yard.size` equals bbox + 2 m
  within 1e-6; a `poc` Point lands where projected; malformed inputs (invalid
  JSON, a bare `Feature`, a `MultiPolygon`) return their typed errors without
  throwing.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `geojson.ts` and `geojson.test.ts`
  only.
