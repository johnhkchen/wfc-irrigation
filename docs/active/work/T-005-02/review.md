# T-005-02 — tape-layout

## What changed

**New — `src/lib/irrigation/tape.ts`**
Straight tape rows off one header, pure geometry, no RNG.

- `TAPE_ROW_SPACING_M` — nominal cross pitch by soil: sand 0.3 / loam 0.45 /
  clay 0.6 m, with the reason in a comment (tighter in sand because water there
  moves down, not sideways).
- `layoutTape(plot, zone, yard): TapeLayout` — builds an oriented box on the
  bed's long axis, spreads `max(1, round(width / nominal))` rows across it at
  `width / rowCount` pitch (half a pitch in from each long edge), insets each
  row `TAPE_SPEC.emitterSpacingM / 2 = 0.15` m from each short edge, and counts
  `floor(rowLength / 0.3) + 1` outlets at 2.2 Lph.
- Header on the short edge whose midpoint is nearest `yard.poc`; a `flush-end`
  fitting on every row's far end; `controlZoneKit('tape')` (55 kPa regulator,
  150 mesh).
- `TapeLayout` carries `zoneId`, `plotId`, `rows` (start/end/length/emitter
  count), `header`, `rowSpacingM`, `rowLengthM`, `totalRunM`, `emitterCount`,
  `kit`, `notes`, and `system` — a `DripSystem` with the same `seg-N`/`fit-N`/
  `dev-N` id shape materialize.ts produces, so `billOfMaterials` and
  `checkFlows` read it unchanged.
- **Max run: it throws.** A row past `TAPE_SPEC.maxRunM` (150 m) raises with the
  remedy in the message ("feed it from a mid-bed header or split the bed into
  two zones"). Splitting silently would invent a second feed point in the middle
  of a bed nobody plumbed for; that is a human's call.
- `tapeHeaderAnchor(plot, yard)` is exported so wfc.ts computes the same point
  rather than a second copy of the same rule.

**`wfc.ts` — `buildDripInput`**
A bed with `raisedCm > 0` now collapses to exactly ONE required cell: the in-bed
cell nearest `tapeHeaderAnchor`. The solver therefore routes only supply from
the POC to the header. A bed at grade takes the old cell-by-cell path untouched.

**`analysis.ts`** — `AnalyzeOptions.tapes?: TapeLayout[]`. Each outlet gets the
same volume-conserving wetted cone as any other emitter, and its flow and weekly
liters roll into its zone's stats.

**`plan.ts` / `types.ts`** — `buildPlan` lays tape for every raised bed in a drip
zone, passes the layouts to `analyze`, and returns them; `IrrigationPlan.tapes`
is optional so hand-built plan literals (bom.test.ts) stay valid.

**`tape.test.ts`** — 12 tests, ~50 assertions, all the ticket's numbers:
3 rows, 0.4 m pitch, rows at 0.2 / 0.6 / 1.0 across the width, header y < 2,
flush ends y > 17, 17.7 m rows, 60 outlets each, 180 total, a synthetic 160 m
bed that throws (and a 149 m one that does not), one required emitter cell at
the bed's north end, and volume conservation within ±10% of 891 L/week.

## How it is tested

`pnpm vitest --project=server --run` — **232 passed, 22 files, 0 failed.**
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — zero errors under
`src/lib/irrigation/`; the remaining output is the pre-existing scaffold noise
CLAUDE.md documents (`worker-configuration.d.ts`, better-auth, `.svelte-kit/`
build output). ESLint clean on every touched file; prettier reports all seven
files formatted.

## What still concerns you

**1. Two wfc tests had to move, because the criterion could not hold as
written.** The ticket asks that "existing wfc tests stay green unmodified", but
the sample yard's fence bed *is* the raised bed (`raisedCm: 30`, added by
T-005-01), and two wfc tests assert against it:
`wfc.test.ts:139` expects all 135 in-bed cells to be emitters, and
`wfc.test.ts:256` is a golden network for the no-weights path (198.4 m tubing,
103/19/2 fittings, 497 cells) solved over those same 135 emitters. Making the
raised bed collapse to one cell necessarily changes both.

I kept every assertion intact: both tests now run against `atGradeYard`, the
sample yard with the fence bed dropped to `raisedCm: 0`. Not one expected value
moved — including the golden 198.4 / 103 / 19 / 2 / 497 — so the regression they
guard is still guarded, on the path the ticket says is unchanged (a bed at
grade). The diff is the fixture they read, not what they check. Worth a human
glance, since it is the one place I did not do what the ticket literally said.

**2. Narrow beds under-report on the default analysis raster.** The volume test
runs `analyze` at `cellM: 0.1`, not the 0.25 default. At 0.25 m a 1.2 m bed
quantizes to four cell columns — a tenth of the bed area falls off the raster
before any water is counted, and the integral comes in ~15% low. That is a
pre-existing property of `analyze`'s plot-membership rule (water outside every
planted plot is dropped), not something this ticket introduced, but it is now
visible: any bed narrower than about 2 m will read low in the default report.
Worth its own ticket — either a finer raster for narrow plots, or spreading a
cell's water by area overlap rather than by its center point.

**3. The supply cell still emits.** The one required cell the solver routes to
is a `DripInput` emitter, so `materialize` hangs an `inline-tape` device on it
and `analyze` gives it a cone: about 9 L/week on top of the tape's 891, ~1%.
Harmless at this scale and inside every tolerance here, but strictly it is the
same water counted twice. Fixing it properly means a "required but not emitting"
flag on `DripInput`, which is a contract change I did not want to make inside
this ticket.

**4. `layoutTape` boxes the bed.** Rows are laid across the oriented bounding box
of the ring, so a bed that is not a rectangle (an L, a curve) gets rows that run
the full box, some of them partly outside the planting. Every bed in the
fixtures is rectangular, so nothing is wrong today — but the first non-convex
raised bed will need row clipping against the ring.
