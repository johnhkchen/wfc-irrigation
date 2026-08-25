# T-005-03 — tape-analysis-integration

## What the bug was

The fence bed became a raised bed in T-005-01/02, and T-005-02 answered that by
collapsing the bed to **one** required cell in `buildDripInput` and laying the
inside of it with `layoutTape`. The tape layout was real, but it only reached
`analyze()` through a second, optional argument (`AnalyzeOptions.tapes`) that
`planner.svelte.ts` never passed. So the running app saw exactly one 4 Lph
emitter in the bed: 9 L/week, 0.1 Lpm, "1 dripper on the pipe", 0 mm/wk, verdict
"under", and no paint on the heatmap.

## What changed

Per the operator direction in the ticket, beds go back on the WFC treatment and
the tape semantics move down to the flow.

**`types.ts`** — `DripCell` gains `emitterLph?: number`: what *this* dripper
discharges when it differs from the network default. New
`emitterFlowLph(net, cell)` is the single accessor everything reads.
`IrrigationPlan.tapes` and the `TapeLayout` import are gone.

**`wfc.ts`** — `buildDripInput` no longer special-cases a raised bed: every bed,
raised or at grade, contributes its whole in-bed lattice again, so the serpentine
comes out of the solver. Each required cell now carries the flow it will run at
(`DripInput.emitters[].lph`) — `TAPE_SPEC.emitterLph` (2.2) for in-bed cells,
`EMITTER_LPH` (4) for tree wells. `solveDrip` copies that onto the cell.
`validateNetwork` was **strengthened**, not weakened: a cell's discharge must
match what the input asked for, a non-emitter cell may not name a discharge, and
a named discharge must be a positive flow.

**`analysis.ts`** — the drip cone and the zone totals read
`emitterFlowLph(net, cell)` per cell instead of `net.emitterLph` per network.
The whole tape branch (`AnalyzeOptions.tapes`, the second splat loop, the second
flow accumulator) is deleted. The module docblock now says why: the bed/tree-well
difference is decided once, in `buildDripInput`, and analysis knows nothing about
beds or tape — a layout the solver did not lay is a layout the heatmap cannot see.

**`stations.ts`** — a drip cell's `flowLpm` is now per cell, so a valve is sized
by what is actually on it.

**`materialize.ts`** — device *kind* still follows the ground (bubbler / inline
tape / point emitter), but the *flow* now comes from the cell. This drops the old
`(cellM / 0.3) * 2.2` scaling: a solved in-bed cell is one dripline outlet at the
soil's own lattice pitch, and dripline is sold at 0.3/0.4/0.5 m pitches, so 2.2
Lph per outlet is the honest number (and it is the number the ticket's acceptance
arithmetic uses).

**`plan.ts`** — no longer calls `layoutTape`, no longer returns `tapes`.
**`planner.svelte.ts`** — `tapes` state gone. **`PlanView.svelte`** — the tape
drawing block gone (the bed's pipe is drawn by the drip layer now, from the
solved net; leaving both would have drawn the bed twice).
**`StationCard.svelte`** — a station whose zone is all beds reads
"dripline through the bed, 133 drippers" instead of "N drippers on the pipe".

`tape.ts` itself is untouched and `layoutTape` stays available, as the operator
direction asks.

## Numbers on the sample yard (seed 7, default 45 min x 3/week)

| | before | after |
|---|---|---|
| in-bed emitters | 1 | 135 |
| litersPerWeek | 9 | 668.25 |
| flowLpm | 0.07 | 4.95 |
| avgMm | 0 | 31.2 |
| verdict | under | over |

668.25 L is exactly `135 x 2.2 x 2.25 h`. The heatmap paints the bed from y=3 to
y=18. The stations, the parts list and the report all agree on 4.95 Lpm.

## How it is tested

- `plan.test.ts` — new `describe('the fence bed reaches the water report
  (T-005-03)')`: >100 emitters all at 2.2 Lph; `litersPerWeek > 500` (the
  regression the ticket asks for) and within ±15% of `count x 2.2 x 2.25`;
  `flowLpm` exact; the heatmap wet down the middle of the bed; the bed's
  stations sum to the same flow; `materialize` buys that many inline-tape
  devices at the same flow the report used.
- `tape.test.ts` — the two superseded `buildDripInput` tests and the whole
  superseded `buildPlan` describe are replaced by
  `describe('buildDripInput hands beds back to the solver (T-005-03)')`: the
  raised bed gets its 135-cell lattice at tape flow, every cell inside the ring,
  and a raised bed and one at grade produce identical emitter lists. The
  `layoutTape` unit tests (rows, header, flush ends, max-run, materialization)
  are unchanged and still green.
- `stations.test.ts` — its own `zoneFlows` helper re-derived a zone's flow as
  `emitters x net.emitterLph`; it now sums `emitterFlowLph` per cell. Same
  intent, correct arithmetic.
- `wfc.test.ts` untouched and green — the solver's validity guarantees are
  unchanged, which is the point of routing this through `validateNetwork`.

`pnpm vitest --project=server --run` → 32 files, 390 tests, all pass.
`pnpm vitest --run` (all projects) → 36 files, 399 tests, all pass.
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` → 9 errors in `src/`, all
pre-existing scaffold (`hooks.server.ts`, `lib/server/auth.ts`, `lib/server/db`,
the better-auth demo routes); none in any file this ticket touched. `pnpm check`
adds only those same files plus `routes/demo/+page.svelte`. Prettier-formatted
with tabs. No new dependencies.

## What still concerns me

1. **The bed now reads "over", not "ok".** 135 outlets at 2.2 Lph for 45 min,
   three times a week, is 668 L over 21.6 m² — about 31 mm/wk against a 15 mm
   target. That is arithmetic, not a bug: the old tape path would have said 41
   mm/wk if it had ever reached the report. The lever is the regimen slider
   (about 22 min x 3/week lands on target), not the plumbing. The ticket asked
   for "a sane band ... no longer 0", and this is conservation-correct, so I
   left the sample regimen alone rather than quietly retuning a fixture other
   tickets assert against. Worth an operator's eye.
2. **`IrrigationPlan.tapes` was removed, not just left empty.** Nothing outside
   `tape.ts` reads a `TapeLayout` any more. If a later ticket wants tape drawn on
   the plan, it will need to re-add the field and the `PlanView` block — the
   history is in `9885f64`'s parent and in `docs/active/work/T-005-02/review.md`.
3. **Files carried other tickets' uncommitted work.** T-010-01 (keep-out-model)
   was running concurrently and had already edited `types.ts` and `wfc.ts` in
   the shared tree; `PlanView.svelte`, `StationCard.svelte` and `wfc.ts` also
   held uncommitted leftovers from T-001-07/T-003-08. Because `lisa
   commit-ticket` commits whole files, those changes rode along in commits
   `65b27ff` and `e1c21bc`. The tree was green (390/390) at the moment of each
   commit, so nothing half-finished was frozen in a broken state, but the
   attribution is wrong and T-005-03 and T-010-01 should have had a dependency
   edge between them — they both own `buildDripInput` and `validateNetwork`.
4. **One pre-existing lint error I deliberately did not fix.** `eslint` reports
   `'nonEmitter' is assigned a value but never used` at `wfc.ts:681`, left behind
   when T-001-07 extracted `scoreNetwork`. It is a one-line delete, but it is in
   another ticket's in-flight code and unrelated to this bug, so I left it.
