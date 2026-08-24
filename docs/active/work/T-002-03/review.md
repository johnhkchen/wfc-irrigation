# T-002-03 — canonical-plan ingest

## What changed

Two new files, nothing else touched:

- `src/lib/irrigation/ingest/canonical-plan.ts` — pure, framework-free TS.
  Exports `ingestCanonicalPlan(json: string): CanonicalIngestResult`, plus the
  result/error types, `DEFAULT_SUPPLY_LPM` and the `UNIT_METERS` table. The v0
  input is described by local structural types (`CanonicalPlanInput`,
  `PlanGeometryInput`, `PlanSemanticInput`, …); nothing is imported from
  `../plantastic-ux`. `src/lib/index.ts` was not touched, and no shared ingest
  file was created, so the sibling tickets on this branch don't collide.
- `src/lib/irrigation/ingest/canonical-plan.test.ts` — 15 vitest cases in the
  `server` project, driven by one inline hand-written v0 fixture in centimeters.

## How it behaves

- Never throws. `JSON.parse` failure → `not-json`; `schema_version !== 'v0'`
  (including a non-object payload) → `not-v0`; unreadable coordinates, a
  non-array `geometry`/`semantics`, or an unconvertible unit → `bad-geometry`;
  no bed/structure/path semantic → `no-plots`. The whole read is also wrapped in
  a catch that degrades to `bad-geometry` rather than escaping.
- Units convert with the exact factors from the ticket (mm ×0.001, cm ×0.01,
  m ×1, in ×0.0254, ft ×0.3048).
- `bed` → `bed`, `structure` → `structure`, `path` → `paving`. A semantic's ring
  is the exterior ring of its first Polygon geometry, with a repeated closing
  vertex dropped to match our open-`Ring` convention.
- `boundary` sets `yard.size` from its bbox and everything is translated so the
  yard starts at `[0, 0]`; extra boundaries are noted. With no boundary, the
  yard is the plot bbox plus a 1 m margin per side, noted.
- `water` gives the POC: a Point directly, a Polygon via `ringCentroid`. First
  one wins, extras noted. With none, the POC falls back to the structure vertex
  nearest the yard edge (ties: lowest x then y — same rule `svg.ts` uses), else
  the yard center, noted either way.
- `planting` semantics roll into one note (`"N plantings noted, not yet used"`);
  `terrain`, `other` and unrecognized kinds each get a `"skipped <kind>
  '<label>'"` note. Nothing is dropped silently.
- Plot names come from `semantic.label`, falling back to the semantic id;
  `yard.id`/`name` come from `plan_id`. `supplyLpm: 30` and `soil: 'loam'` are
  assumed and each noted.

## Testing

`pnpm vitest --project=server --run` — 13 files, 122 tests, all green.

The fixture is a 3000×2000 cm property line placed at (100, 100) so translation
is actually exercised, one 500×120 cm bed, one 800×750 cm structure, a water
Point, two plantings and a terrain mark. Asserted: `yard.size` exactly
`[30, 20]`, bed `ringArea` 6 m² and structure 60 m² (±1e-9), POC at the
converted+translated water point, exactly one plantings note and exactly one
skipped-terrain note, label/id naming, the dropped closing vertex, the
no-boundary margin with `path` → `paving`, the guessed-tap fallback, extra-water
note, all five unit factors, `not-v0` on `schema_version: 'v1'`, `not-json` on
three flavors of garbage, `bad-geometry` on a bogus unit and a bad corner, and
`no-plots` when nothing waterable remains — none of which throw.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports only the
pre-existing scaffold errors (`src/hooks.server.ts`, `src/lib/server/auth.ts`,
`src/lib/server/db/index.ts`, the `demo/better-auth` routes); nothing from
`src/lib/irrigation`. Both files pass `prettier --check` (tabs).

No new npm dependencies.

## Concerns / limitations

- **Unknown units are an error, not a guess.** The ticket fixes five factors and
  says nothing about a sixth. Silently defaulting to meters would mis-scale a
  whole yard, so an unrecognized `coordinate_system.units` returns
  `bad-geometry` naming the five we accept. If a caller would rather see a note
  and a meter assumption, that's a one-line change.
- **`LineString` never becomes a plot.** A `path` semantic backed only by a
  LineString has no width to make a ring from, so it is skipped with a note
  rather than buffered into a strip. Real scans likely carry paths this way;
  turning them into paving needs a width the plan doesn't state.
- **Semantics with several geometries use the first usable one.** A bed spanning
  two polygons contributes only the first; the rest are ignored without a note.
  Worth revisiting if the scanner actually emits multi-polygon semantics.
- **`relationships`, `provenance`, `georeference` and `evidence_layers` are
  ignored** — out of scope here, but `georeference` is where real-world scale
  eventually comes from and a later ticket should read it.
