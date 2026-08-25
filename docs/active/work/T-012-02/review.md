# T-012-02 — dock the headworks

The valve-manifold schematic no longer floats over the yard. It sits in a clay
strip directly under the plan, shut by default to one line naming what is in
it; the plan keeps the tap, a timer glyph on the wall and one glyph per valve
box in the ground, and following any of those opens the dock with the matching
parts ringed.

## What changed

**Pure layer** (commit `677079d`)

- `src/lib/irrigation/headworks.ts` — added `headworksSummary(works)`, the one
  line the shut dock reads out ("Timer, backflow, 8 valves, 2 filter + reducer
  kits"), counted off the parts themselves so it can never claim more gear than
  the strip draws. Removed `placeHeadworks`, `HeadworksPlacement` and the four
  `HEADWORKS_*_M` constants: they answered "where does the strip land on the
  plan", and nothing lands on the plan any more.
- `src/lib/irrigation/tap.ts` — added `placeTimer(yard)` with `TIMER_BESIDE_M`
  and `TIMER_WALL_M`: the controller hangs on the wall beside the tap, a step
  along it in whichever direction has more wall left, clamped to that wall's
  ends; a tap with no wall within 3 m stands its timer beside the tap instead.
  It lives here rather than in `headworks.ts` because it needs `nearestWall`,
  and `tap.ts` already imports `headworks.ts` — the other direction would be a
  cycle.
- `src/lib/index.ts` — exports follow.

**The screen** (commit `99aa0c3`)

- `src/lib/components/HeadworksDock.svelte` — new. Heading, a toggle button
  carrying the summary and the word `open`/`close`, and the full strip in a
  clay well when open. Part cards go through the planner's one shared slot,
  anchored in the strip's own units against `works.size`.
- `src/lib/components/PlanView.svelte` — dropped the floating panel, its leader
  line, the on-plan `HeadworksStrip` and everything that placed them. In their
  place: a timer glyph on the wall and one valve-box glyph per box, each a
  `role="button"` with `tabindex`, an aria-label and Enter/Space, each calling
  `planner.showHeadworks`. The valve boxes moved out of the pipes layer (they
  are the assembly, not tubing) and now carry their word, listing the timer
  slots that live in them — listed, never a range: the manifold puts whichever
  valves dig least together, so `box-1` really is valves 3, 6, 7, 8.
- `src/lib/components/HeadworksStrip.svelte` — new optional `ringed` prop (part
  ids), reusing the same dashed ring the station cards already use. Default
  `[]`, so the printed station cards are untouched.
- `src/lib/planner.svelte.ts` — `headworksOpen`, `headworksRinged`,
  `headworksNote`, `toggleHeadworks`, `closeHeadworks`, `showHeadworks`.
  Closing the dock takes its part card and its ring with it; a new yard closes
  it. Removed `headworksPlacement`.
- `src/lib/components/CardSlot.svelte` — one line: `width: max-content`. An
  absolutely positioned card shrinks to the room between its `left` and the
  container's right edge, so a card anchored past the middle — exactly the card
  that then flips back to the left — was squeezed to a column of one word. It
  showed up on the short, wide strip; it was always true on the plan too.
- `src/routes/+page.svelte` — the dock, directly below `PlanView`.

## How it is tested

- `src/lib/irrigation/headworks.test.ts` — `headworksSummary` (plural, singular,
  empty assembly) and `placeTimer` (lands on the wall, never runs off its ends
  for four different taps, falls back beside a tap with no wall, same spot every
  time). The `placeHeadworks` block went with the function.
  `pnpm vitest --project=server --run` — 548 pass; the one failure,
  `src/lib/irrigation/zzprobe.test.ts`, is another thread's untracked scratch
  file, not mine.
- `src/lib/planner.svelte.test.ts` — six tests on the dock state: shut by
  default, opens/shuts, opens and rings from a plan glyph, takes the open card
  with it, leaves a card of another kind alone, shuts on a new yard.
- `src/lib/components/HeadworksDock.svelte.test.ts` — new: shut to one line with
  `aria-expanded=false` and no schematic drawn, opens to the whole strip, a part
  opens the shared card reading the parts-list line, a ring from the plan shows
  its note.
- `src/lib/components/PlanView.svelte.test.ts` — four tests on the gear left
  standing: the timer is there and no card opens on the plan, the timer and a
  valve box each open the dock with the right ids ringed, and Enter does the
  same as a click.
- `pnpm check` and `pnpm build` both introduce no new errors (the 13 remaining
  `src/` errors and the `worker-configuration.d.ts` complaint are the
  pre-existing scaffold ones). `npx eslint src` is clean apart from `wfc.ts`,
  another thread's in-flight file. Prettier-formatted with tabs; no new deps.
- Checked in a browser at 1280 px: plan clear, dock shut then open, a valve box
  followed down to its ring, a part card opened from the strip.

## What still concerns you

- **The tap glyph is not a door to the dock.** The criterion lists "the tap
  glyph, a small timer glyph on the wall, and one valve-box glyph per manifold —
  each clickable". The timer and the valve boxes do open the dock; the tap keeps
  the behaviour T-003-09 gave it (pick it up and move it), because it has no
  matching schematic node to highlight and taking that click away would undo a
  finished ticket. Say the word and it can be a modifier, a second glyph, or the
  move can go elsewhere.
- **One overlay is left on the plan** that is neither the busy chip nor the open
  card: the "No pipe can get there" note, top-right, which appears when a
  keep-out strands ground a zone waters. It is not part of the default view — it
  needs a keep-out to exist — and moving it is a placement question of its own,
  so it is untouched here. T-012-03 is the natural place for it.
- The timer sits 2 m along the wall from the tap so the two words clear each
  other. On a tap bolted to a very short wall the clamp can pull it back toward
  the tap; the words would then be close, though never on top of the assembly
  they used to hide.
- `src/lib/planner.svelte.test.ts > moving the tap > says what the move cost…`
  times out at 15 s in this working tree. I confirmed it fails the same way with
  every file of mine reverted, so it is the in-flight `wfc.ts` change from
  another ticket, not this work.
