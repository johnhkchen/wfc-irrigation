# T-001-05 — bend-rules

## What changed

**New: `src/lib/irrigation/bends.ts`.** One pass, `applyBendRules(system, cellM)`,
that re-classifies every turn in a materialized `DripSystem` by the pipe class of
the segment feeding it:

| class | policy | at a turn |
| --- | --- | --- |
| `mainline` | `rigid` | always an elbow fitting |
| `lateral-13mm` | `sweepable` | isolated turn → swept bend; a chain of connected turns keeps every elbow and notes the run |
| `feeder-6mm`, `drip-tape` | `flexible` | no fitting, nothing counted |

Two turns are "connected" when the run between them is a single cell long — the
same definition the solver prices at 2 points a pair in `wfc.ts scoreNetwork`, so
materialization and scoring now agree on what a kink is. A chain is named by its
most upstream elbow and leaves exactly one note:
`kinked run near (29.00, 3.80) — 4 elbows; consider re-routing`.

A sweep is also refused when the cell is tighter than the pipe's minimum bend
radius (`MIN_BEND_DIAMETERS = 10`, read off `PIPE_CLASSES[cls].innerDiameterMm`:
0.136 m for 13 mm poly, well inside the sample yard's 0.4 m cell). That guard
comes from the ticket's own reasoning about radius versus cell size; at cell
sizes below ~0.14 m the elbow stays.

**Changed:**

- `components.ts` — `DripSystem` gains a required `bends: number` (swept turns,
  counted, never bought).
- `materialize.ts` — still places an elbow at every turn, then hands the system
  to `applyBendRules` before returning. Removing a fitting re-parents whatever
  hung off it (child segments, devices) onto what fed it, so every device still
  walks back to the kit; pipe geometry and laid length are untouched.
- `bom.ts` — elbow lines now count fitting-required turns only, and a zero-cost
  informational line `swept bends in poly` (exported as `SWEPT_BEND_ITEM`,
  category `fitting`) carries the swept count. It is omitted when the count is
  zero, like every other line.
- `tape.ts` — sets `bends: 0` (tape rows leave the header straight; no turns).
- `slope.test.ts`, `hydraulic-audit.test.ts`, `hydraulic-flow.test.ts`,
  `bom.test.ts` — hand-built `DripSystem` literals gained `bends: 0`. No
  behaviour change in those modules.
- `validateNetwork` and the solver are untouched.

**Effect on the sample yard** (seed 1, cell 0.4 m): elbows **36 → 10**, swept
bends 26, tees unchanged at 10. All 10 remaining elbows belong to the four kink
chains the pass flags (4 + 2 + 2 + 2), which is a good consistency signal: every
elbow the list still buys is one a note explains.

## Tests

`src/lib/irrigation/bends.test.ts` (new, 10 tests):

- one hand-built run per class asserting exact elbow/bend counts — poly isolated
  turns (0 elbows / 3 bends), poly staircase (3 elbows / 0 bends / one note),
  a two-turn chain versus a lone turn, micro tubing (no fittings, no bends), and
  mainline (3 elbows kept, plus the straightness assertion: every mainline run is
  axis-aligned and starts at a fitting);
- tees survive in every class; a device hanging off a swept elbow still reaches
  the kit and no edge points at a fitting that no longer exists;
- the tight-cell guard;
- end to end: a staircase `DripNetwork` through the real `materialize`, asserting
  the note text, the kept elbows, and that its BOM has no swept-bend line.

`bom.test.ts` gains a sample-yard test asserting both fitting lines equal the
systems' actual counts and that elbows strictly decrease against a recorded
`ELBOWS_BEFORE_BEND_RULES = 36` (measured on this branch before the change).

`materialize.test.ts`'s hand network now expects 0 elbows / 2 bends, and its
`shapeOf` helper compares `bends` too, so the facing-note test still proves the
violating layout is left byte-identical.

Verification: `pnpm vitest --project=server --run` → **28 files, 319 tests, all
passing**. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no error
in `src/lib/irrigation/` — the remaining output is the pre-existing scaffold noise
CLAUDE.md describes (`.svelte-kit/output`, `worker-configuration.d.ts`,
better-auth/drizzle demo modules), unchanged by this ticket. Prettier-formatted
with tabs. No new dependencies.

## Concerns

- **Where the class is read from.** A fitting's class is the class of the segment
  that *feeds* it. Every system in the tree today is fed by one class at a time,
  so this is unambiguous — but a future mixed-class junction (mainline into
  lateral at an elbow) would be classified by the upstream side. Documented in
  `bends.ts`; worth revisiting if a transition fitting ever gets modelled.
- **`drip-tape` is not named in the ticket.** I gave it `flexible` alongside
  micro tubing (thin-wall tape bends freely at cell scale). `tape.ts` never emits
  a turn today, so nothing observable depends on the choice.
- **Note coordinates** are formatted to two decimals. The ticket quotes
  `"kinked run near (x, y) — N elbows; consider re-routing"` without fixing the
  precision; if a different format is wanted it is one line, `kinkNote`.
- **The BOM line is a count, not a purchase.** `swept bends in poly` sits in the
  `fitting` category with a quantity and no price (the BOM has no cost column at
  all), which reads correctly today but is worth a glance if a cost column ever
  lands.
- Nothing in the UI (`PlanView`, `Legend`) surfaces `bends` or the kink note yet.
  That looked outside this ticket's scope; T-008-03 is the UI-side ticket.
