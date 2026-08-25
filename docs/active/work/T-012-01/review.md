# T-012-01 — one card at a time

## What changed

One commit: `5bc9609` — "T-012-01: one floating card at a time, beside what it is about".

**`src/lib/planner.svelte.ts`** — the shared slot.

- New `PlanCard` union: `{kind:'part'|'patch', id, at}` (where the subject sits, plan
  meters) and `{kind:'tap-delta'}` (nothing on the plan to point at, so it docks).
- `card`, `cardOpen`, `cardOpener`, and `openCard` / `toggleCard` / `closeCard` /
  `closeCardOf`. `openCard` clears whatever was showing first, so opening any card
  closes the previous one by construction; `closeCard` hands focus back to the element
  that opened it (skipped when that element has since left the page).
- `pickedPatchId` is no longer its own state — it reads off the slot
  (`card.kind === 'patch'`), so a patch is picked exactly while its card is up and the
  two can never disagree. `pickPatch` / `pickPatchAt` take the opener element.
- `moveTap` takes the slot for the comparison card; putting that card away (Close,
  Escape, outside click, or another card opening) is what dismissing it means — the
  before-snapshot goes with it. `dismissTapDelta` still exists and still behaves.
- `setYard`, `reshufflePlanting`, and switching the planting layer off close the card.

**`src/lib/components/CardSlot.svelte`** (new) — where a card lands and how it behaves.

- Placement from the anchor in plan meters as a percentage of the board (the yard is
  drawn to fit, so no pixel measuring and it survives a resize). Past the middle of the
  yard in either axis the card flips to the other side of its anchor — the quadrant
  flip. `at = null` docks it bottom-right.
- `role="dialog"`, `aria-modal="true"`, labelled; takes focus when it opens; Escape
  closes; Tab wraps inside it; a pointer press outside closes, with the opener exempt so
  a second click on the same glyph toggles rather than closing-and-reopening.
- Owns the Close button, so each card supplies only its words.

**`src/lib/components/PlanView.svelte`** — three cards became one slot.

- The patch card, the part card, and the tap-delta card are now one `<CardSlot>` whose
  contents switch on the open card's kind. The right-hand `.stack` is gone.
- The part card anchors at its glyph on the headworks strip (strip units → plan meters);
  the patch card at the patch's own centre; the tap card docks bottom-right.
- The hover readout chip and the "No pipe can get there" status card both stand down
  while a card is open.
- Toolbar `title` tooltips drop their attribute while a card is open; the tap glyph's
  tooltip is only rendered then too.
- Escape order: card first, then the keep-out box being dragged, then the tool.

**`src/lib/components/HeadworksStrip.svelte`** — a glyph now opens its card on a real ask
(click or Enter) and no longer on `pointerenter` / `focus`. Hover and keyboard focus show
a `<title>` tooltip instead, suppressed by a new `tooltips` prop. This is a deliberate
change to T-003-08 behaviour: a card that opened itself under the pointer would take the
surface away from the card already up, which is the thing this ticket exists to stop.
`onpick` now hands back the glyph element so focus can return to it. The picture-only use
in `StationCard.svelte` passes no `onpick` and is untouched.

## How it is tested

- `src/lib/planner.svelte.test.ts` — 8 new cases: one card at a time, toggle off, focus
  handed back to the opener, an opener that has left the page, a patch picked through the
  slot and dropped with its layer, `closeCardOf` leaving another kind alone, a tap move
  taking the slot, and another card putting the comparison away.
- `src/lib/components/CardSlot.svelte.test.ts` (new) — 8 cases: dialog semantics and
  focus-on-open, near-corner placement, the far-corner quadrant flip, docking, Escape,
  outside-press versus inside-press, the opener exemption, and the Tab wrap.
- Suites: `pnpm vitest --project=client --run` 50 passed (4 files);
  `pnpm vitest --project=server --run` 532 passed (39 files).
- `pnpm build` succeeds. `svelte-check` reports 11 errors under `src/`, all pre-existing
  scaffold ones (better-auth, drizzle, `$app/env/private`) — none in any file this ticket
  touches, and none added. `prettier --check` clean (tabs), `eslint` clean on the changed
  files.
- Driven in a real browser against `pnpm dev` (scratch script, not committed): clicking a
  headworks glyph opens exactly one card anchored beside it; a second glyph replaces it
  rather than stacking; Escape closes it and focus lands back on the glyph that opened it;
  the toolbar `title` is absent while open and back afterwards; moving the tap produces
  one docked card with the readout chip suppressed; a press on open ground closes it. No
  page errors.

## What still concerns me

- **The hover readout pin is not built.** The acceptance criteria name it in the list of
  cards that use the slot ("part card, delta card, hover readout pin, future cards"), but
  no pin gesture exists in the plan today and inventing one is a new interaction rather
  than a consolidation. The slot takes it without changes: a `{kind:'readout', at}` arm on
  `PlanCard` plus its words. The criterion the ticket does state about the readout — that
  the chip hides while a card is open — is done.
- **The `.blocked-card` status now hides while a card is open.** It is a standing warning
  rather than something you opened, so it is not in the slot, but it shares the plan's
  corner with the docked tap card. Hiding it was the honest reading of "a calm surface
  shows exactly one"; if it should instead persist, it needs its own place outside the
  overlay (T-012-02 gives the plan a dock below it, which is probably where it belongs).
- **`aria-modal` is a claim about the rest of the page.** Tab is trapped inside the card
  and Escape closes it, but the plan behind stays visible and the pointer can still reach
  it (the press just closes the card first). That is the ordinary popover behaviour and it
  reads correctly to a screen reader, but it is not a true inert-background modal.
- The quadrant flip is a half-of-the-yard rule, not a measured fit. A very wide card
  anchored just inside the middle can still reach past the board's edge; `max-width` keeps
  it on the paper but it may cover more of the yard than the flip intends.
