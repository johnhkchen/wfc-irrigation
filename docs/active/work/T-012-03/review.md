# T-012-03 — layers that breathe

## What changed

- **`src/lib/planner.svelte.ts`**
  - `layers` lost `drip`: the supply side and the tubing are one chip, `pipes`.
  - New `detail` state plus `toggleDetail()` — the view level, Plan or Detail.
  - New `pipeClassesOnPlan` derived: which pipe classes the plan is actually
    drawing right now, off the solved parts (manifold runs, laterals, drip nets,
    and the 6 mm segments that only come out in Detail). The legend reads it.

- **`src/lib/components/PlanView.svelte`**
  - Plan (default) draws ground, keep-out hatching, coverage wedges, the trunk
    pipes at material widths (mainline + 19 mm laterals + 13 mm drip runs),
    heads as glyphs, tap + timer + valve boxes, heatmap when Water is on.
  - Detail adds, and only Detail: fitting rings (mainline, laterals, drip), the
    per-emitter dots, the 6 mm feeder stubs, the wire, and band shading.
  - New wire layer: the low-voltage cable drawn where `electrical.ts` measures
    it — timer to tap, then down the mainline trench to every valve box.
  - New band shading: one square per drip cell, zone-colored, darkest at the
    kit and fading with each cell of tubing walked.
  - New plot name chips: a plot gets its name only when it is more than 40 px
    across on screen at the size the board is drawn (`bind:clientWidth`), never
    while a card is open, and never on top of the tap, the timer, a valve box,
    a gear word, a run tag, or a no-digging chip. Order is headworks → the
    selected plot → the rest biggest-first; a chip with nowhere clear stays off.
  - The gear words now stack: the tap, the timer, then each valve box in turn,
    each dropping a line (up to six) until it is clear of what is already down.
    Before this, "Valves 3, 6, 7, 8" sat on top of "Tap" in the sample yard.
    The gear words wear a clay halo so one standing over its own trench reads.
  - A gear glyph now answers the pointer across glyph *and* word — a word
    pushed a line clear used to leave a hole in the middle of the target.

- **`src/lib/components/Legend.svelte`**
  - Five chips, no more: Heads · Pipes · Water · Grow · Detail. Soil moisture
    stays where it was, one of Water's three modes.
  - The mode row only appears while Water is on; the line samples only show the
    classes `pipeClassesOnPlan` says are there; Detail adds a row naming the
    four things it put on the plan.

- **`src/lib/components/PlanView.svelte.test.ts`** — `bareBoard()` turns `pipes`
  off (the layer that replaced `drip`), plus six new assertions (below).

## How it is tested

`pnpm vitest --project=client --run src/lib/components/PlanView.svelte.test.ts`
— 20 passed, including five new cases:

- the calm plan has no `.hardware`, `.wire` or `.bands`; `toggleDetail()` brings
  all three back;
- `pipeClassesOnPlan` names mainline and 13 mm, withholds the 6 mm stubs until
  Detail (and only when a zone really has point emitters), and empties when the
  Pipes chip goes off;
- big plots wear their name, a 1.6 m tree well never does;
- every name chip's client rect is checked against every tap/gear glyph and
  gear word rect — no overlap, at the size the board actually rendered;
- a card going up takes every name off.

Screenshot criterion, checked by hand against the sample yard at 1440 px, saved
beside this file: `plan-default.png` (Plan) and `plan-detail.png` (Detail). The
default view shows the whole yard, no text overlaps any other text, and the
three pipe classes read apart — thick dashed PVC, thinner dashed 19 mm poly,
thin solid 13 mm poly.

`npx vite build` succeeds. `npx eslint` is clean on all four files and
`prettier --check` passes (tabs). No new dependencies.

## What still concerns me

- **Two pre-existing test failures on this branch, not mine.**
  `src/lib/planner.svelte.test.ts` times out at 15 s on
  "says what the move cost once the pipe is laid…" and "a tap move takes the
  slot…". I stashed all four of my files and re-ran: the same two fail, the same
  way. They are solver time, not view code — T-011-03/T-013-x are editing
  `wfc.ts`, `steiner.ts`, `manifold.ts` and `trenches.ts` on this same branch
  right now, and the client project has no raised `testTimeout` the way the
  server project got one in T-011-02.
- `svelte-check` reports 13 errors under `src/`, all pre-existing scaffold
  (better-auth, `$app/env/private`, the demo routes) and none in the four files
  this ticket touched. The `worker-configuration.d.ts` complaint CLAUDE.md warns
  about is still there.
- The plot-name chip width is estimated from the character count, as the run
  tags and no-digging chips already do. A very long plot name would be measured
  a little wide, which errs toward hiding a chip rather than colliding one.
- Band shading is faint by design and only marks the cells the tubing runs
  through, not the whole zone — it shows the shape the collapse worked in, which
  is what the close-up is for, but it is easy to miss at yard scale.
