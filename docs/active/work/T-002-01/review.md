# T-002-01 — svg-ingest

## What changed

Two new files, nothing else touched:

- `src/lib/irrigation/ingest/svg.ts` — `ingestSvg(svg: string): SvgIngestResult`,
  pure framework-free TS, no DOM, no new dependencies. A regex/state-machine
  extractor: strip comments, read the root `<svg>` attributes, then scan
  `<rect>`, `<circle>`, `<polygon>`, `<path>` tags into rings.
- `src/lib/irrigation/ingest/svg.test.ts` — 18 vitest cases (server project),
  all fixtures inline strings.

`SvgIngestResult`, `SvgIngestError` and `SvgIngestErrorCode` are defined locally
in `svg.ts` as the ticket requires; `src/lib/index.ts` was not touched and no
shared ingest file was created, so the sibling tickets T-002-02/03 stay clear.

## Behavior, against the acceptance criteria

- **Shapes**: rect (x/y default 0), polygon, circle as a 16-vertex ring,
  path with absolute `M`/`L`/`Z` only. Any other command — lowercase relative
  forms included — returns `bad-shape` with the command named in the message
  (`<path> uses unsupported command "C" …`).
- **Kind**: a valid `data-kind` wins; otherwise the fill legend
  (`#4caf50` lawn, `#8d6e63` bed, `#2e7d32` tree-well, `#9e9e9e` structure,
  `#bdbdbd` paving), matched case-insensitively on the `fill` attribute or a
  `fill:` inside `style`, with `#abc` shorthand expanded. Neither → the shape is
  skipped and a note says so. The legend is documented in the module JSDoc.
- **Scale**: viewBox units are meters unless the root carries
  `data-meters-per-unit`; every coordinate and `yard.size` are multiplied by it.
  Coordinates are translated by −viewBox min-x/min-y so plots live in
  `[0,w]x[0,h]`. Missing or malformed viewBox → `no-viewbox`.
- **POC**: a `data-poc` shape gives its center; otherwise the structure-plot
  ring vertex nearest the yard bounding rectangle perimeter (ties: lowest x,
  then lowest y), or the yard center with no structure. Either guess appends a
  note.
- **Defaults noted**: `supplyLpm: 30` (exported as `DEFAULT_SUPPLY_LPM`) and
  `soil: 'loam'`, each with its own note.
- **Identity**: `yard.id`/`name` from the root `id`, else `imported-svg`.
- **Never throws**: the public entry wraps the read in a try/catch that turns an
  unexpected internal failure into a `bad-shape` result.

## Decisions worth a reviewer's eye

1. **A `data-poc` shape is consumed as a marker, not skipped as a kindless
   shape.** The ticket's own fixture marks the tap with a plain `<circle>` that
   carries no kind, and reading that as "skipped a shape with no kind" would
   emit a note about the thing the author placed most deliberately. A
   `data-poc` shape that *also* carries a kind still becomes a plot.
2. **An unreadable `data-meters-per-unit`** (non-numeric or ≤ 0) falls back to
   1 m/unit with a note rather than erroring — the ticket names no error code
   for it, and the drawing is still readable.
3. **An unrecognized `data-kind` value** falls through to the fill legend rather
   than erroring, on the same reasoning.
4. **`dropClosingVertex`** trims a repeated first vertex from polygons and paths
   so rings honor the not-closed `Ring` convention; it never trims below 3
   vertices.
5. Only the *first* `data-poc` shape is used; later ones are ignored (and still
   become plots if they carry a kind).

## Tests

`pnpm vitest --project=server --run` — 9 files, 81 tests, all green (18 new).
Covered: the 2-lawn fixture round-trip (plot count, kinds, each rect's
`ringArea` within ±1%, `poc` at the marked center); the same fixture at
`data-meters-per-unit="0.5"` (areas ×0.25, size halved, poc scaled); a
non-origin viewBox translating into `[0,w]x[0,h]`; `data-kind` beating the
legend; the skip note; the `M 0 0 L 4 0 L 4 3 Z` path yielding exactly 3
vertices; circle vertex count and polygon closing-vertex drop; both POC guess
branches with their notes; and six malformed inputs (not-SVG text, no viewBox,
a `C` path, a relative `l` path, legend-less shapes, empty string) each asserted
non-throwing via `expect(() => …).not.toThrow()` plus a code assertion — no
try/catch-and-pass.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces no new errors:
the 9 remaining are the pre-existing scaffold ones in `hooks.server.ts`,
`src/lib/server/auth.ts`, `src/lib/server/db/index.ts` and the better-auth demo
routes, none in `src/lib/irrigation/`. `prettier --check` clean (tabs).

## Limitations

- No transform support: a `transform="translate(…)"` or a nested `<g>` transform
  is silently ignored, so a drawing that positions shapes that way lands in the
  wrong place. This matches the ticket's stated scope (the accepted-element
  list), but it is the most likely surprise from real LLM-drawn SVG and is worth
  a follow-up ticket.
- Shapes inside `<defs>`, `<symbol>`, or `<clipPath>` are read like any other,
  since the scanner is flat and does not track nesting.
- `<ellipse>`, `<line>`, `<polyline>` and CSS-class fills are not read; such
  shapes fall to the "no kind" skip note rather than erroring.
- Rings are taken as drawn — no self-intersection or winding check, and no
  containment check that plots sit inside the viewBox.
