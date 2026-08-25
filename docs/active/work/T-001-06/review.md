# T-001-06 — spliney drip rendering

## What changed

- **`src/lib/irrigation/drip-path.ts`** (new, pure/framework-free). Turns a solved
  `DripNetwork` into drawable geometry: continuous runs (cell centers, ordered
  source → leaf) with each corner already resolved, plus the points that really
  need an elbow. It reads the same rule bends.ts applies to the parts list — a
  13 mm lateral sweeps an isolated turn, two turn cells that touch are a
  staircase the tubing cannot make, so those keep their elbows. The source cell
  hosts the kit and is never an elbow. `SWEEP_RADIUS_M = 0.18` (sub-cell at
  0.4 m cells, and above poly's own ≈0.14 m minimum bend radius); clamped per
  corner to half the shorter leg. No hardware decisions here — nothing counts,
  buys, or validates.
- **`src/lib/irrigation/drip-path.test.ts`** (new, 10 tests).
- **`src/lib/index.ts`**: exports `dripDrawing`, `SWEEP_RADIUS_M`, and the
  `DripDrawing` / `DripRun` / `TurnKind` types.
- **`src/lib/components/PlanView.svelte`**: the drip layer draws one `<path>`
  per run instead of a `<line>` per cell connection, with a ring at each real
  fitting. Emitter dots, band structure, layer toggles and hover are untouched;
  the layer is still `pointer-events="none"`. The drawing is a `$derived`, so
  it is computed per solve, not per repaint.

Engine files are untouched: no change to wfc.ts, materialize.ts, bends.ts,
analysis, BOM, or any solver guarantee. `validateNetwork` is not involved.

Fitting marks are drawn as a small ring (r 0.12, zone-color stroke, surface
fill) rather than a solid dot: at 0.08 stroke width a solid r-0.07 dot was
invisible inside the pipe, and a solid dot at a readable size would have read
as an emitter. Emitters stay solid, fittings hollow.

## How it is tested

`pnpm vitest --project=server --run` — 339 tests, 29 files, all passing. The
new file covers: a straight run has no sweep; runs start at the source end; an
isolated turn sweeps and buys nothing; a staircase stays square and gets one
mark per turn; a turn on the source cell is never a fitting; a tee splits into
three runs; a sweep stays inside its own cell; the radius clamps to half the
shorter leg; and every laid cell is drawn exactly once across the runs.

The load-bearing one is the parity test: on the sample yard's drip zone, the
number of fitting marks equals the number of elbows `materialize` + `bends.ts`
actually buy. The picture and the invoice cannot drift apart silently.

Visual check (dev server, Chromium, sample yard, seed 1):

- `plan-sample-yard.png` — the whole plan. Runs read as tubing; no zigzag
  staircase reading as squared conduit.
- `plan-fitting-detail.png` — a tree-well cluster where the layout does kink:
  square corners with fitting rings, next to swept corners elsewhere.

At that seed the sample yard renders 9 paths carrying sweeps and 10 fitting
marks, so both readings are actually exercised on screen.

`pnpm check` and `pnpm build` both run clean of anything new — the only
non-`.svelte-kit` errors left are the pre-existing scaffold ones (better-auth
demo, `hooks.server.ts`, `src/lib/server/*`, `$app/env/private`), same set as
before this ticket. No new npm dependencies.

## Concerns / limitations

- **`StationMiniPlan.svelte` still draws per-cell lines.** It is outside this
  ticket's scope (the ticket names the PlanView drip layer), so the station
  mini-plans still read as staircase conduit. Now that `dripDrawing` exists,
  switching them over is a small follow-up.
- **Feeder (6 mm) stubs are still not drawn at all** — they were not drawn
  before either. The ticket permits them to curve freely; it does not ask for
  them to appear, so nothing changed there.
- Path direction is source → leaf as asked, so a dash offset animation could
  be added later without re-deriving anything.
- The svelte MCP tools were not available in this session; the component was
  written against the existing Svelte 5 runes idiom in the file.
