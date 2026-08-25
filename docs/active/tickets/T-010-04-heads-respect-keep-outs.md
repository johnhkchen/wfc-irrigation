---
id: T-010-04
story: S-010
title: heads-respect-keep-outs
type: bug
status: done
priority: high
phase: done
depends_on: [T-010-01]
---

## Context

A sprinkler head is a riser dug into the ground, but `layoutSprinklerZone`
(`heads.ts`) never consults `isDiggable` — the lattice and perimeter points
are placed by frame geometry alone, so heads land inside no-dig zones (deck,
patio, keep-out rings). Placement must respond to exclusions the same way
routing already does: `isDiggable` is the ONLY authority (`keep-out.ts`).

Read first: `keep-out.ts` (`isDiggable` — the one decision point),
`heads.ts` (`placeInFrame`, `layoutSprinklerZone`, the perimeter-first
order), `laterals.ts` (how unreachable terminals are reported).

## Acceptance Criteria

- No head's position may sit on un-diggable ground: `isDiggable(pt, yard)`
  true for every head in every layout, enforced as a new invariant in the
  layout tests (loop over all fixtures' zones — sample, hilly, madrona).
- Displace before dropping: a lattice or perimeter point that falls in a
  keep-out slides along its row/edge to the nearest diggable point that
  keeps spacing to BOTH neighbors ≤ the snapped nozzle throw (head-to-head
  preserved). If no such point exists, the head is dropped and the layout's
  `notes` says so ("1 head dropped: keep-out at (x, y)"); the coverage gap
  then shows honestly in the analysis and audit rather than being papered
  over.
- Matched precipitation maintained: displaced heads re-aim via the existing
  arc probing; flow stays ∝ r²·arc/360.
- Zones fully inside keep-outs (or with no diggable candidate at all)
  refuse with a note, same shape as the drip routers' refusals.
- Test with teeth: take the sample yard, add a `keepOuts` ring covering one
  known head position from the current pinned layout, and assert the new
  layout has no head in the ring, neighbor spacing still ≤ throw, and head
  count within 1 of before. Yards without keep-outs over lawns come out
  byte-for-byte unchanged (regression gate on the pinned lattice tests).
- Every placed head still resolves to a lateral terminal (T-009-01) or the
  layout notes the stranded head — no silently unpiped heads.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.

## Operator direction (added mid-implement)

Displacing or dropping individual heads is the floor, not the goal. When
keep-outs intersect a zone, RE-PLAN the zone's layout for what remains —
don't patch the old lattice point by point:

- Two regions, computed once per zone, drive everything:
  - **Placement region** = zone ∩ diggable. ALL candidate positions —
    lattice and perimeter walk — come from here. Re-fit the lattice to this
    region (split into sub-frames when a keep-out bisects it and re-run the
    interval fitting per sub-frame), rather than sliding points of the
    frame-wide lattice.
  - **Demand region** = ground that still needs water. Solid plots (deck,
    patio, house, drive) are already out of the analysis. A bare no-dig
    ring or `keepOut` flag means "don't DIG here", NOT "don't water" —
    that ground stays in demand and must be covered by throws from heads
    standing outside it.
- Coverage is the acceptance criterion, not head positions: with keep-outs
  present, DU_LQ over the demand region meets the same audit bar as
  keep-out-free zones. The ring-over-a-pinned-head test asserts the
  surrounding demand is still watered to tolerance — not merely that the
  head moved.
- A coverage hole is a refusal-with-note ONLY when geometrically impossible
  (a demand point farther than the max snapped throw from every diggable
  point) — never a default outcome.
- Everything else above stands: the `isDiggable` invariant, byte-for-byte
  regression on keep-out-free yards, no silently unpiped heads,
  determinism.
