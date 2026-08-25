# T-001-07 — material-true rendering

The plan used to draw pipe as an abstract graph: hairlines in the zone colors,
one width for everything. It now draws the materials — width from the pipe's
real size, linework from what the pipe is made of, dashes where it is buried —
and the zone colors have moved off the pipe onto the emitters, the head glyphs
and a run tag chip.

## What changed

**New — `src/lib/irrigation/linework.ts`** (pure, framework-free, exported
through `#lib`). The single source of truth for how pipe is drawn:

- `PIPE_RENDER_SCALE = 5` and `PIPE_NOMINAL_OD_MM` → `pipeWidthM(cls)`:
  mainline 0.125, 13 mm lateral 0.065, 6 mm feeder 0.03, drip tape 0.08.
  Every width is read off the nominal OD, so changing the one constant
  rescales all four together and no class can drift on its own.
- `PIPE_LINEWORK` — per class: material, buried flag, stroke, ink casing,
  dash array, cap, tick spacing, and the plain words to name it by.
  Poly = solid round-capped ink. PVC = off-white core in a thin ink casing,
  dashed (buried). Feeder = thin warm-gray hair. Tape = flat butt-capped band
  with a tick at every outlet, at tape.ts's own 0.3 m spacing.
- `pipeRunLabel(cls, m)` → `"13 mm poly — 6.2 m run"`; `PIPE_LEGEND_ROWS`;
  `tapeTicks`, `polylineLengthM`, `segmentPath`; and the head glyph geometry
  (`HEAD_BODY_R_M`, `headNozzleEnd` at `arcStartDeg + arcDeg / 2`).

**New — `src/lib/components/PipeRun.svelte`.** Every line on every plan goes
through this one component: casing + core, dashes, ticks, a `<title>` carrying
the run label, and print rules that keep the material legible in grayscale.
The legend samples are drawn by it too, so a sample *is* the line.

**Changed — `PlanView.svelte`.** Laterals, feeder stubs and the supply run draw
through `PipeRun`; fittings became ink rings (they used to wear the zone hue);
emitters now draw at their real device positions off `planner.dripSystems`
(the same materialization the parts list counts), in the zone color; heads
became pop-up-body glyphs — body circle in the zone color with an ink nozzle
tick down the middle of the arc; each zone gets one run tag chip in its color,
placed on the middle of its longest run and nudged to stay inside the yard.
Raised-bed tape (`plan.tapes`) is drawn for the first time: header in poly,
rows as ticked tape bands.

**Changed — `StationMiniPlan.svelte`.** Same linework, same head glyph; this
station's runs at full strength, everyone else's muted through the shared
component. Print rules updated so the new glyph parts still go black/gray.

**Changed — `Legend.svelte`.** A "what the lines are" row: real line samples
plus plain words — "25 mm PVC, buried (dashed)", "13 mm poly, on the surface",
"6 mm feeder, on the surface", "16 mm drip tape, on the surface". Shown while
the drip layer is on.

**Changed — `planner.svelte.ts`.** `tapes` kept off `buildPlan`; the drip
materialization hoisted out of `bom` into a `dripSystems` derived so the
picture and the invoice read the same parts. `index.ts` exports the module.

## How it is tested

- `src/lib/irrigation/linework.test.ts` — 20 tests: the four exact widths,
  proportional rescaling when the constant changes, widths read off the OD,
  only the mainline dashed, casing on PVC alone, poly solid/round, feeder
  finer than its lateral, tape ticked at the real emitter spacing, all four
  widths distinct (so nothing rests on hue), run labels, legend words, tick
  geometry, polyline length, nozzle direction.
- `pnpm vitest --project=server --run` — 32 files, 388 tests, green.
- `pnpm build` — clean. `svelte-check` — no new errors in `src/lib`
  (the pre-existing scaffold complaints in `.svelte-kit/`, `src/routes/demo`
  and `src/lib/server` are untouched).
- Screenshot check in a real browser at default zoom, water layer off: the
  poly laterals, the feeder stubs, the tape bands and the legend samples are
  each distinguishable by width and linework with the legend covered.

## What still concerns me

1. **The mainline is real but tiny.** Every drip zone's control-zone kit sits
   on its band-0 source cell, which the solver puts right beside the tap — so
   the tap→kit run drawn as buried PVC is about 0.3 m long and barely visible
   on the plan. The linework is correct and the legend sample shows it, but
   the screenshot criterion is met by poly / feeder / tape, not by a long
   mainline. There is no routed mainline in the model yet; T-009-02
   ("mainline and trench truth") is the ticket that gives it real length, and
   it will draw through the same component with no rendering change. The
   straight tap→kit line is marked as provisional in a comment there.
2. **`PlanView.svelte` and `planner.svelte.ts` were shared with T-003-08.**
   That ticket moved into `implement` while this one was running and lands the
   headworks strip in the same two files. The tree merged cleanly and both
   sets of changes are present and building, but my `lisa commit-ticket` of
   `PlanView.svelte` necessarily carried that thread's in-flight headworks
   markup with it. Nothing was lost; the attribution in the log is mixed. This
   is the missing dependency edge the workflow doc warns about — T-001-07 and
   T-003-08 both own `PlanView.svelte`.
3. **Tape is drawn from `plan.tapes`, which T-005-03 plans to demote.** That
   ticket puts beds back on the WFC lattice and keeps tape semantics at the
   materialization layer. When it lands, the tape band drawing should follow
   the in-bed runs instead of `layoutTape`'s rows — the `PipeRun cls="drip-tape"`
   call is what moves, not the linework.
4. **No component test.** `PipeRun.svelte` is covered only through the pure
   geometry and constants it reads; there is no rendered-DOM assertion that a
   mainline path really carries the dasharray. The browser check above was
   done by hand. A small client-project test on `PipeRun` would close that.
