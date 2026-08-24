---
id: T-002-03
story: S-002
title: canonical-plan-ingest
type: task
status: done
priority: medium
phase: done
depends_on: []
---

## Context

Plantastic's scanner emits canonical-plan-v0 — the traced-drawing format this
prototype ultimately serves. Read the normative TypeScript transcription at
`../plantastic-ux/src/domain/plan.ts` (repo sibling; if absent, the subset
below is sufficient): a `CanonicalPlan` has `schema_version: 'v0'`, `plan_id`,
`geometry: { id, type: 'Point'|'LineString'|'Polygon', coordinates }[]`
(Polygon = `Position[][]`, first ring exterior, LOCAL units), `semantics:
{ id, geometry_ids, kind, label? }[]` with `kind:
bed|path|planting|boundary|structure|water|terrain|other`, and
`coordinate_system: { type: 'LOCAL', units: millimeter|centimeter|meter|inch|foot }`.
Convert to our `Yard` (`src/lib/irrigation/types.ts`: meters, y-down — treat
the plan's local drawing frame as y-down too, no flip). Sibling tickets
T-002-01/02 run in parallel on the same branch: do NOT edit `src/lib/index.ts`
or create shared ingest files; define this module's types locally, including a
minimal structural type for the v0 input (do not import from ../plantastic-ux).

## Acceptance Criteria

- New file `src/lib/irrigation/ingest/canonical-plan.ts`, pure framework-free
  TS, exporting `ingestCanonicalPlan(json: string): CanonicalIngestResult` with
  `CanonicalIngestResult = { ok: true; yard: Yard; notes: string[] } | { ok: false; error: { code: 'not-json' | 'not-v0' | 'bad-geometry' | 'no-plots'; message: string } }`
  (types defined in this file). Never throws; `schema_version !== 'v0'` →
  `not-v0`.
- Unit conversion to meters, exactly: millimeter ×0.001, centimeter ×0.01,
  meter ×1, inch ×0.0254, foot ×0.3048.
- Semantic mapping (a semantic's polygon = the exterior ring of its first
  Polygon geometry, dropping a repeated closing vertex — our `Ring` is not
  closed): `bed` → plot kind `bed`; `structure` → `structure`; `path` →
  `paving`; `boundary` → not a plot: its bbox (after conversion, translated to
  origin) sets `yard.size`; no boundary → bbox of all converted plots + 1 m
  margin each side, noted. `water` → POC candidate: Point geometry → that
  position, Polygon → its `ringCentroid`; the first water semantic wins,
  extras noted; none → structure vertex nearest the yard edge, else yard
  center, noted.
- Not dropped silently: `planting` semantics are counted into one note
  ("N plantings noted, not yet used"); `terrain`, `other`, and unrecognized
  kinds land in notes ("skipped <kind> '<label>'"), never errors.
- Plot names from `semantic.label` when present, else the semantic `id`;
  `yard.id`/`name` from `plan_id`. Defaults noted: `supplyLpm: 30`,
  `soil: 'loam'`.
- `canonical-plan.test.ts` (vitest server project) with an inline hand-written
  v0 fixture in **centimeter** units: a 3000×2000 boundary, one 500×120 bed,
  one 800×750 structure, a water Point, two plantings, one terrain semantic —
  asserts `yard.size` `[30, 20]` exact, bed `ringArea` exactly 6 m² (±1e-9),
  structure 60 m², POC at the converted water point, exactly one plantings
  note and one skipped-terrain note; plus `not-v0` on a `schema_version: 'v1'`
  input and `not-json` on garbage, neither throwing.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
  introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. Files touched: `canonical-plan.ts` and
  `canonical-plan.test.ts` only.
