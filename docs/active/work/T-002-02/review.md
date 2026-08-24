# T-002-02 — geojson-ingest

## What changed

Two new files, nothing else touched:

- `src/lib/irrigation/ingest/geojson.ts` — `ingestGeojson(json: string): GeojsonIngestResult`,
  pure framework-free TS. Result and error types (`GeojsonIngestResult`,
  `GeojsonIngestError`, `GeojsonIngestErrorCode`) are declared locally in this file, as
  the ticket requires; `src/lib/index.ts` and every shared ingest file were left alone.
- `src/lib/irrigation/ingest/geojson.test.ts` — 16 tests in the vitest `server` project.

`src/lib/irrigation/ingest/svg.ts` was read for house style only, not modified or imported
from; the small overlap (kind labels, the tap guess, `DEFAULT_SUPPLY_LPM`) is duplicated
deliberately so this ticket touches no sibling-owned file.

## How it behaves

- **Never throws.** Bad JSON is caught and returned as `not-json`; a defensive `try` around
  the reader turns any internal bug into `bad-geometry` rather than an exception.
- **Projection**, encoded exactly as specified: `φ0, λ0` are the mean latitude/longitude in
  radians over every coordinate the module keeps, `R = 6371000`, and
  `x = R·(λ−λ0)·cos(φ0)`, `y = −R·(φ−φ0)` — y negated for plan-space y-down.
- **Framing**: bounding box over all kept features (plots *and* the poc point) translated so
  its min corner is `(1, 1)`; `yard.size` = bbox + 2 m.
- **Rings**: exterior ring only, GeoJSON's repeated closing vertex dropped.
- **Defaults are noted, never silent**: guessed tap (structure vertex nearest the walked
  bbox perimeter, else yard center), `supplyLpm: 30`, `soil: 'loam'` — one note each.
  Skipped features get a note too.
- `yard.id`/`name` come from the collection's `name`, else `imported-geojson`.

## Tests

`pnpm vitest --project=server --run` — **12 files, 107 tests, all green** (16 of them new).

Covered: the 10 m × 10 m square built from `Δφ = 10/R`, `Δλ = 10/(R·cos 45°)` at 45°N/6°E
projecting to `ringArea` within 1% of 100 m²; the closing vertex being dropped; the
northernmost of two features getting the smallest y; bbox framed at `(1,1)` and
`yard.size` = bbox + 2 m within 1e-6; a `poc` Point landing where projected; collection
name vs. `imported-geojson`; both tap-guess branches; the skip-with-note path; and the
typed-error path for invalid JSON, a bare `Feature`, a `MultiPolygon`, a non-numeric ring
vertex, an empty feature list, and `null`/`[]`/`"hello"` input.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors. The 9 remaining
errors are the pre-existing scaffold ones in `hooks.server.ts`, `lib/server/auth.ts`,
`lib/server/db/index.ts`, and the `demo/better-auth` routes; none are in `src/lib/irrigation`.
Prettier-clean (tabs). No new npm dependencies.

## Judgment calls worth a reviewer's eye

1. **Geometry validity is checked before `kind`.** A `MultiPolygon` (or any unsupported
   geometry) is a `bad-geometry` error whether or not it carries a recognized kind; only
   structurally-valid `Polygon`/`Point` features are then skipped-with-a-note for an unknown
   or missing kind. The ticket is silent on the interaction; erroring on an unreadable shape
   seemed better than quietly dropping a whole plot.
2. **The projection centroid uses kept coordinates only** — features skipped for an unknown
   kind do not pull `φ0, λ0`. Since framing is a translation and `cos(φ0)` moves by ~1e-6
   over a single yard, this is numerically invisible; it is a documented choice, not an
   accident.
3. **The poc Point is inside the bounding box.** A tap dropped outside the walked polygons
   therefore expands the yard rather than falling outside `[0,w]×[0,h]`, which keeps the
   `Yard` invariant that all coordinates live inside `size`.
4. **Polygon holes are ignored** (exterior ring only), per the ticket. Our `Ring` has no
   hole representation, so a doughnut-shaped bed will read as solid.

## Known limitations

- Equirectangular about a local centroid is fine at property scale but will distort over
  kilometers; nothing guards against someone feeding in a whole neighborhood.
- No antimeridian or pole handling — a collection straddling ±180° longitude would average
  its longitudes to roughly zero and come out mirrored. Out of scope for a yard.
- Nothing consumes `ingestGeojson` yet; wiring it into the UI is T-002-04's job.
