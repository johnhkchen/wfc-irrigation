# T-010-02 — keep-out-ui

A "Keep out" tool on the plan: mark ground that must not be dug up, see it
hatched, and read what it cost when a zone can no longer be reached.

## What changed

**New — `src/lib/irrigation/reach.ts` (+ `reach.test.ts`, 11 tests)**
`keep-out.ts` answers "may we dig here"; a plan can pass that everywhere and
still be impossible, because a bed can be walled in by ground nobody may
trench. `reach.ts` asks the connected question: flood the yard from the tap
through diggable cells (4-connected, 0.5 m grid, `diggableMask` underneath) and
report each plot as `ok`, `blocked` (diggable but walled off), or `no-ground`
(the plot is itself keep-out). Pure, framework-free, no `Math.random`. Exported
through `src/lib/index.ts`.

**`src/lib/planner.svelte.ts` (+ `planner.svelte.test.ts`, 10 tests)**

- `tool: 'select' | 'keep-out'`, with `toggleTool` / `exitTool`.
- `togglePlotKeepOut`, `addKeepOut(ring)`, `removeKeepOut(index)`. The yard is
  `$state.raw`, so each edit swaps it wholesale, drops the cached target
  raster, and calls the existing `requestRebuild` — the same "Laying pipe…"
  busy chip as every other structural change.
- `blocked` / `blockedNotes`: the watered plots no trench can serve, one plain
  sentence each — "The fence bed can't be reached — the keep-out blocks every
  path from the tap." and, for a plot marked never-dig itself, "The fence bed
  is marked no digging here — no pipe can be laid in it."

**`src/lib/components/PlanView.svelte` (+ `PlanView.svelte.test.ts`, 7 tests)**

- A toolbar above the board with one "Keep out" chip button (`aria-pressed`,
  tooltip and aria-label "Mark ground that must not be dug up — a deck, a slab,
  roots") and a hint line while the tool is in hand.
- One pointer gesture does both jobs: press and release on a plot toggles its
  flag, press and drag out a box (anywhere, plots included) adds a
  `Yard.keepOuts` ring. A box under 0.3 m in both directions is treated as a
  click, not a stray area.
- Keyboard: plots stay tabbable and Enter/Space marks them; the open-ground
  surface is a focusable button whose Enter drops a 2 m square where the
  pointer last was (the middle of the board if it has never been there); a
  standalone area is a focusable button that unmarks itself. Escape drops the
  box being drawn, then puts the tool down (`svelte:window`).
- Hatch: an SVG `<pattern>` in plan meters, 45°, drawn in `--clay-ink` at 0.45
  alpha rather than a fixed gray, plus a "no digging here" chip on each area
  (nudged inside the yard the way run tags are). Only *declared* keep-outs are
  hatched — the house and the driveway already read as hard standing, and
  `plotIsKeepOut` still refuses to trench them.
- A "No pipe can get there" card (`role="status"`, `aria-live="polite"`) lists
  `planner.blockedNotes`.

Two small fixes were needed for the tool to work at all, both found by driving
the real app: the drip pipe group now goes click-through while a tool is in
hand (a lateral runs down the middle of a narrow bed and was swallowing every
click meant for the bed), and the headworks **panel** rect and its leader line
are now `pointer-events="none"` — that panel is drawn paper covering a third of
the plan, and it was eating every press over the ground beneath it. The parts
on the panel keep their own pick handlers, so nothing else changes.

## How it is tested

- `pnpm vitest --project=server --run` — 449 passed (35 files), including the
  11 new `reach.test.ts` cases.
- `pnpm vitest --project=client --run` on the two new browser tests — 17
  passed. These drive real Chromium: clicking the tool, clicking a plot,
  dragging a box with a real mouse (over open ground *and* across a plot),
  keyboard-marking and keyboard-unmarking, Escape, and asserting the hatch and
  the note appear and disappear.
- `pnpm check`: no new errors — `PlanView.svelte`, `planner.svelte.ts` and
  `reach.ts` are clean. Pre-existing scaffold complaints remain
  (`worker-configuration.d.ts`, the better-auth/drizzle demo, and the
  `lateral-19mm` gaps another in-flight ticket has left in `linework.ts` /
  `bends.ts`).
- `pnpm build` succeeds. `prettier --check` and `eslint` clean on every file
  touched. No new npm dependencies.
- Verified by hand against `pnpm dev` with Playwright: marked the fence bed,
  dragged an area across the back lawn, and screenshotted the result — hatch,
  both chips, and the blocked note all render as intended.

## What still concerns me

- **Themes.** The hatch is `--clay-ink` at low alpha with no fixed color, so it
  follows whatever the token is. There is no dark theme in the app to check it
  against — `b28-clay.css` defines no `prefers-color-scheme` or `data-theme`
  block yet, and forcing dark in Chromium renders identically. Theme-safe by
  construction, not by observation.
- **The "no digging here" chip on a narrow area.** It is clamped inside the
  yard like a run tag, so on the 1.2 m fence bed it sits flush against the west
  edge and overhangs the ground beside it. Readable, but it is a chip beside
  the strip rather than on it.
- **`reach.ts` samples at 0.5 m.** A gap narrower than half a meter between two
  keep-outs may read as closed. That is conservative in the right direction
  (it warns rather than promising a trench that will not fit), but it is an
  approximation, not the trench router — T-009-02 owns the real one.
- **The hatch sits under the headworks panel** in paint order, so ground marked
  beneath the gear is hidden by it. Left alone: the panel is where the gear is
  drawn, not ground you would mark on purpose.
