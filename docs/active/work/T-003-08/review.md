# T-003-08 — headworks on the plan

## What changed

**New, pure (`src/lib/irrigation/headworks.ts`, 298 lines)**
The assembly as a model: `planHeadworks({ stations, zones, electrical, bom })` returns
the timer, the backflow preventer, one valve per station in timer order, and one
control-zone kit per drip zone hanging off the valve where that zone's supply leaves
the manifold. Laid out in *strip units* (one unit = one glyph box) so the same
assembly draws twice without being laid out twice. `placeHeadworks(yard, works)`
is the only place those units become plan meters: it takes whichever side of the tap
has more open ground, hangs the strip below the tap clear of the tap's own label,
shrinks it to fit but never past a readable box, and clamps the whole strip onto the
plan. `headworksWordLines` breaks a part's word onto at most two lines, on spaces.

The single-source-of-truth rule is enforced in the model, not in the view: a part
carries `bomItem` only when a line with that exact `item` really exists in the parts
list handed in — otherwise `undefined`, and the card says so rather than inventing
a name. `inSentence` moved here from `StationCard.svelte` (it was a local copy) and
is now imported back by that card.

**New, view (`src/lib/components/HeadworksStrip.svelte`)**
Draws the model as a bare `<g>` in strip units: the manifold spine, the dashed wire
back to the timer, the drop from each drip valve to its kit, and a box per part with
its mark and its word — **icon + word everywhere, never icon alone**. Two modes: with
`onpick` it is a row of `role="button" tabindex="0"` groups carrying the full label as
`aria-label` (click, hover, focus and Enter/Space all open the card); without it, it is
a picture. `highlightStation` rings one valve — a dashed ring round the mark *and* its
word, so a printed card says which valve is its own without leaning on color.

**`PlanView.svelte`** puts the strip beside the tap on a clay panel with a dashed
leader back to the tap, and opens a card naming the part and reading its parts-list
line back — item, spec, and how many to buy — looked up in `planner.bom`.

**`StationCard.svelte`** carries the same strip full width across the top of every
card, so the assembly is on every printed page with this card's valve ringed.

**`planner.svelte.ts`** gains `headworks` and `headworksPlacement` derived off the
stations, zones, electrical plan and the merged parts list. **`index.ts`** exports the
module.

## How it is tested

`src/lib/irrigation/headworks.test.ts` — 16 tests, vitest `server` project, all
passing. It tests the rules rather than the numbers: valve numbering matches the
station cards, every part has a non-empty word and label, the plain-voice sentences
are exactly the ones the ticket quotes, **no part claims a parts-list name the list
does not carry** (checked both against the real list and against an empty one), one
kit per drip zone under that zone's first valve and exactly as many kits as the
`control-zone kit` line buys, an empty yard draws nothing, the same input gives the
same assembly, and `placeHeadworks` keeps the whole strip on the plan for taps at
each corner, the middle, and the sample yard's own.

Checked by eye in a browser at 1400px and again under print media: the plan, the
open part card, mouse click, keyboard focus, and a station card in ink-on-white.

`pnpm check` and `pnpm build` introduce no new errors from these files, and every
touched file is prettier-clean (tabs). No new npm dependencies. No `Math.random`.
The Svelte MCP tools are not connected in this session, so they were not used.

## What still concerns me

- **The strip is big on the plan.** Eight valves with readable words is ~19.6 m of a
  30 m yard. It sits on a panel with a leader line so it reads as drawn gear rather
  than more ground, but it does cover the house and part of the back lawn. A yard with
  a 13-station timer would cover more. If that turns out to be too much, the honest
  next move is a fold ("Valves 1–8" as one glyph you open), not smaller type.
- **The POC hover readout.** The part card sits top-left and is written *before* the
  readout in the markup, so the readout always paints over it and never under it.
  Verified in the browser.
- **Concurrent edits to shared files.** `PlanView.svelte`, `StationCard.svelte`,
  `planner.svelte.ts` and `index.ts` were being edited by T-001-07 / T-005-03 while
  this ran. T-001-07 committed first and swept the planner and most of the index
  change in with it; the rest is in this ticket's commit. Nothing was lost, but this
  ticket and those two want a dependency edge.
- **Two test failures I did not cause.** `tape.test.ts` has 3 failing assertions in
  the working tree, from in-flight uncommitted changes to `wfc.ts` (another thread).
  The whole suite — 388 tests — passed with this ticket's code in place at 18:29,
  before `wfc.ts` changed under it. `headworks.test.ts` passes either way, and nothing
  here touches `wfc.ts` or `tape.ts`. Likewise `planner.svelte.ts:525`
  (`plan.tapes` not on `IrrigationPlan`) is T-005-03's line, not this ticket's.
