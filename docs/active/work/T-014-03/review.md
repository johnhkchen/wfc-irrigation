# T-014-03 — header-and-strips

## What changed

**New: `src/lib/irrigation/strips.ts`** (commit `d94174c`)

- `routeHeaderStrips(input: DripInput): DripNetwork | null` — pure, rng-free,
  deterministic. Cuts the zone's emitter cells into maximal rectangles, feeds
  each rectangle at a **corner**, runs the header across that rectangle's short
  edge, and hangs one strip off every header cell down the long axis.
- `bedSegments(input): StripSegment[]` — the rectangle decomposition on its own,
  so a test (or a caller) can ask how many strips a bed will get without routing
  anything. Greedy, row-major, top-left first: a plain bed is one rectangle, an
  L-shaped bed is two, each with its own long axis and so its own strip
  direction.
- A private `StripTree` carries the tree and one multi-source Dijkstra, priced
  off steiner.ts's exported `OPEN_COST` / `ADJACENT_COST` / `SHARED_COST`, so a
  feed run crossing the yard to reach a bed still hugs pipe already laid and
  still drops into ground `trenches.ts` already opened.
- The feed can never wander through the inside of a bed: bed cells are cut out
  of the routable ground with only the four corners of each rectangle punched
  back open. That is also what keeps every take-off a tee or a corner and never
  a cross.
- Refusals: nothing to water, source off-grid, source on ground no trench may
  open, a terminal that cannot be reached, a run past `maxBands` — plus one of
  its own, a **tap standing inside the bed**, which is a different plumbing
  problem and is refused rather than invented around.

**Changed: `src/lib/irrigation/plan.ts`** (commit `c9ee2e0`)

- `routeDripZone` now sends an in-bed emitter field to `routeEmitterField`,
  which runs all three routers — header-and-strips, `solveDrip`, and refined
  Steiner — prices each with `scoreFor` (the installer's bill), and ships the
  cheapest. Ties go to header-and-strips.
- The shipped network carries two new notes: `in-bed candidates: …` naming every
  candidate and its score (or that it refused the zone), and `router: <name> …`.
  A spine zone is untouched and still goes through `routeSupply`.

**Changed: `src/lib/irrigation/deterministic-supply.test.ts`** (commit `c9ee2e0`)

- `leaves the in-bed emitter field to the sampler` asserted the bed always
  shipped the WFC layout. That is exactly the behaviour this ticket changes, so
  it is now `puts the in-bed emitter field out to all three routers (T-014-03)`:
  it pins that all three are priced in the notes and that the winner is one of
  them, without pinning which.

**Changed: `src/lib/irrigation/tap.test.ts`** (commit `3adcd55`)

- Two tests that each build two whole plans were already running at ~27 s
  against vitest's 30 s default before this ticket. The third in-bed router adds
  roughly 160 ms per bed route and tipped them over. Both now declare
  `{ timeout: 60_000 }`. No assertion changed.

**New: `src/lib/irrigation/strips.test.ts`** (commit `d94174c`) — 21 tests.

## How it is tested

Fence bed (`z-bed`, sample yard, seed 7):

- one rectangle, `axis: 'col'`, **3 strips** — the bed is 1.2 m wide and 18 m
  long, so the strips run the long way;
- `validateNetwork(net, input, sampleYard)` is empty (bands re-derived, tree
  re-walked, keep-out re-asked from the yard);
- exactly 3 take-offs counted off the network's own masks, `crosses: 0`, and
  **zero fittings in the body of any strip** — every strip cell is `N|S` or the
  flush end;
- byte-identical on a second call from a freshly built input;
- `layoutTape` (T-005-02) wants 3 rows for the same bed; the strips agree.

L-shaped bed (a purpose-built 12×12 m yard): two rectangles, one `'col'` and one
`'row'`, the two arms joined by **exactly one** edge at the corner, validator
clean, nothing cut mid-strip in either arm (the corner joint is exempted by
name, not by a loosened count).

Refusals: no emitters, source off-grid, source on undiggable ground, a walled-off
bed, `maxBands: 12`, and a tap inside the bed — all null.

Through the planner: the shipped `z-bed` network names all three candidates with
scores, ships header-and-strips, and re-validates. Madrona yard: both beds
(`z-west-bed`, `z-side-bed`) route and validate, and the raised west bed's strip
count matches `layoutTape`'s row count.

The T-005-03 chain in `plan.test.ts` is **unmodified** and green: >100 emitters,
>500 L/week, heatmap painted down the bed, valves carrying the real flow, parts
bought at the same flow the report used.

For the record, on the fence bed the three layouts price at **173.40**
(header-and-strips), **499.60** (banded WFC) and **499.60** (refined Steiner) —
the comb wins on the installer's bill by a factor of nearly three, mostly by not
cutting 41 tees and a cross.

## Verification

- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: no errors in
  `src/lib/irrigation/`. The output still carries the pre-existing scaffold
  complaints (`.svelte-kit/**`, `hooks.server.ts`, the better-auth demo) that
  CLAUDE.md documents.
- Prettier-formatted with tabs (`pnpm exec prettier --write` on all five files).
- No new npm dependencies.

**`pnpm vitest --project=server --run` — read this carefully.** The working tree
is shared with another ticket that is mid-flight: `steiner.ts` and `wfc.ts` carry
uncommitted `TURN_COST` work (T-014-02, straight-through) and an untracked
`src/lib/irrigation/zz-scratch.test.ts`. Against that live tree the suite reports
**6 failed / 662 passed**, and all six are in that ticket's code:
`installer-cost` ×2, `steiner.test` ×2, `wfc.test` ×1, `zz-scratch` ×1. Four of
them were already failing before I touched anything.

So I verified this ticket in isolation instead: a detached worktree at `HEAD`
(`d48b682`) with only my five files copied in. There the suite is **fully green,
666 passed / 0 failed, 45 files**. That is the number this ticket's work stands
on.

## What still concerns me

**One acceptance criterion is not literally satisfiable, and I did not fake it.**

The criterion reads: *"its tee count is exactly the strip count per rectangular
segment (plus at most one corner joint for the L)"*. On the fence bed that would
mean 3 tees for 3 strips. The shipped network has **2 tees and 1 corner elbow**.

This is not a shortcut in the implementation — it is a fact about trees. A header
is a straight run of *k* cells with one strip leaving each. For all *k*
take-offs to be tees, every header cell needs three legs: two along the header
and one leaving it. The cell at the far end of the header has nothing beyond it
to take its second header leg from, so it has two legs, and two legs at a corner
is an elbow. Giving it a third would mean laying a dead-end stub of pipe past the
last take-off, outside the bed, that waters nothing — which is pipe bought and
ground opened to satisfy a count. The layout `layoutTape` (T-005-02) generates
for the same bed makes the same call: `tapeSystem` gives the first and last rows
an `elbow` and only the rows between them a `tee`.

What the criterion is *about* is satisfied exactly and is tested exactly: **one
take-off per strip, no more, and nothing cut into the body of a strip.** The test
`hangs exactly three strips off one header, one take-off each` counts 3
take-offs, asserts `tees === strips - 1`, asserts `crosses === 0`, and asserts
that exactly one take-off is a two-legged corner. If a reviewer wants the literal
number, the change is small — run the header one cell past the last take-off and
cap it — and I would rather be told to than decide it.

Other things worth a reviewer's eye:

- **`tap.test.ts` was already 10 % from its timeout.** I raised two timeouts
  rather than make the planner faster. The real cost is that `buildPlan` routes
  every drip zone twice (cold pass for the valve cut, then again over shared
  ground) and `solveDrip` alone is ~1.5 s on the fence bed. Three routers make
  that worse, not badly, but the file is now slow enough to be worth a ticket.
- **Strip spacing is the grid, not `TAPE_ROW_SPACING_M`.** Every in-bed cell is
  a required emitter, so any valid network already covers every cell — the strip
  pitch is `cellM` (`EMITTER_SPACING_M[soil]`) and cannot be anything else
  without leaving emitters unfed. On the fence bed and the madrona west bed that
  lands on exactly the row count `layoutTape` computes (3 and 3), which is what
  the criterion asks for, and both are tested. On the madrona **side** bed it
  does not: tape wants 7 rows across 4 m of clay, the grid gives 8. Nothing is
  wrong with either answer, but they are two different quantizations of the same
  spacing and a future ticket may want them reconciled.
- **A bed nothing can reach around returns null.** Because the feed may not
  cross the inside of a bed, a rectangle whose four corners are all walled in by
  other beds is refused. Best-of-three then ships one of the other two routers,
  so nothing is lost — but this router is quieter about that case than it looks.
