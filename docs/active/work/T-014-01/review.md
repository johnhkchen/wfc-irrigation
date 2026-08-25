# T-014-01 — price the cut

## What changed

**`src/lib/irrigation/wfc.ts`**

- New `installerScore(net, parallelPenalty?, openGround?)` beside `scoreNetwork`,
  with exported prices and a doc comment justifying each in installer terms:
  `TEE_COST = 8`, `CROSS_COST = 20`, `ELBOW_COST = 2.5`, `DEPTH_WEIGHT = 0.05`.
  Kink pairs stay at 2 and parallel runs at `PARALLEL_RUN_PENALTY`; the deepest
  band is charged at `DEPTH_WEIGHT`.
- Both scores now add up through one `pricedScore(net, prices, …)` over one
  `tallyNetwork` pass, so they can only differ in their prices. `scoreNetwork`'s
  own terms and signature are byte-for-byte what they were.
- Two price lists — `INSTALLER_PRICES` (what everything selects by) and
  `SURVEYOR_PRICES` (`scoreNetwork`'s, the control and nothing else) — plus
  `DripInput.selectBy?: 'installer' | 'surveyor'`, `pricesFor(input)`,
  `scoreFor(input, net)` and `scoreTerms(prices)`. `selectBy` is documented as
  test-only, exactly like the existing `parallelRunPenalty` / `tubingBound`
  knobs: scoring only, no domain, propagator or validator reads it.
- `solveDrip` selects by `scoreFor`: the best-of-samples pick, the
  shared-ground baseline comparison, and the score in the notes.
- The T-011-02 rail is unchanged in strength but now bounds selection rather
  than being overrun by it: samples inside `TUBING_BOUND` are the pool the best
  installer score is chosen from (before, the best-scoring sample shipped
  outright and score and tubing pulled the same way closely enough to land
  inside the rail on their own — priced junctions parted them). The rail is
  measured against the LEAST tubing either deterministic pass found, so a
  refined tree that spends a meter to save a tee cannot loosen it.

**`src/lib/irrigation/steiner.ts`**

- `refineTree`'s accept-iff-better is now the installer's bill: score the
  standing tree, try the re-route, keep it only if the score strictly drops,
  otherwise put the branch back. The old "strictly fewer meters of fresh
  ground" rule (`cheaperToDig`) no longer decides anything.
- The insertion-order duel and `improveSteiner`'s "nothing gained" gate are
  priced the same way.
- `stateScore(st, t, cellM, conn, prices, penalty)` computes that number
  straight off the standing tree in one allocation-free pass — the refinement
  asks for it once per candidate re-route, which is far too often to emit a
  whole `DripNetwork` and walk it with a Map. Its equality with the emitted
  network's score is pinned by a test.
- `RouterComparison` gained `steinerScore`, `wfcScore` and `cheaper`, all
  priced by `scoreFor`; `routeSupply` records that comparison in its notes.
  What ships is unchanged — T-013-02 says the deterministic tree ships either
  way, and it still does.
- `improveSteiner` notes `installer cost: <was> → <now> — <terms>`.

**Tests** — `src/lib/irrigation/installer-cost.test.ts` (new, 7 tests):

- The prices themselves, and that `installerScore` adds the terms the price
  list names and no others (with `scoreNetwork`'s old terms pinned alongside).
- A bed with teeth, constructed in the test: 21 × 4 cells, plants in three
  close rows at every other column. The many-tooth comb is the minimum-tubing
  layout (26.5 m, 9 tees); the three-strip layout spends 31.5 m (18.9 % more)
  and cuts 2 tees. `scoreNetwork` picks the comb; `installerScore` picks the
  strips.
- On that fixture, `solveDrip` ships strictly fewer tees (9) than a
  `selectBy: 'surveyor'` control (10) at seeds 1, 4 and 9.
- Sample yard, every drip zone and station routed the way `buildPlan` routes
  it: junctions 58 shipped against 60 for the control, strictly fewer.
- `improveSteiner`'s note number equals `installerScore` of the network it
  emitted, over every sample-yard input.

Repointed (selection-outcome pins, per the ticket):

- `wfc.test.ts` — the score note now recomputes with `installerScore`; the
  parallel-run selection test moved from the fence bed to station `z-back-s3`
  (priced 0 pairs vs control 24), because on a dense bed the score is now
  carried by its tees and the parallel term no longer moves which sample wins.
- `steiner.test.ts` — "never spends more than the greedy tree" is now "never
  costs the installer more", checking the cost and the new note; the band-budget
  test moved to a fixture whose refinement is installer-cheaper (14.85 → 9.40 at
  equal tubing) and two bands deeper, so a budget of 7 still refuses it.

## How it is tested

- `pnpm vitest --project=server --run` — 45 files, 646 tests, fully green.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — 11 pre-existing
  scaffold errors (hooks/auth/db demo, `$app/env/private`), none in
  `src/lib/irrigation/`, and the same 11 as before this ticket.
- `pnpm exec prettier --check` clean on every file touched. No new deps.
- `validateNetwork` and the hydraulic audit are exercised as before by
  `deterministic-supply.test.ts` and `hydraulic-audit.test.ts`; both green.

## What still concerns me

1. **`installerScore`'s signature.** The ticket writes
   `installerScore(net: DripNetwork, grid): number`. I shipped
   `installerScore(net, parallelPenalty = PARALLEL_RUN_PENALTY, openGround?)` —
   the same shape as `scoreNetwork`, which is what makes it a drop-in at every
   call site. The grid is already `net.grid` and `scoreNetwork` has never taken
   one; a second, redundant grid parameter would have to be ignored or
   cross-checked. Flagging it as a deliberate deviation, not an oversight.
2. **The dropped term.** `scoreNetwork`'s `0.3 × non-emitting pipe cell` is not
   in `installerScore`. The criteria enumerate the terms the new score keeps and
   that is not one of them; it is also a second, quieter charge for laying pipe
   on top of `tubingM`. `SURVEYOR_PRICES` still carries it, so the control and
   `scoreNetwork` are unchanged.
3. **The yard-level win is small: 60 → 58 junctions.** It comes almost entirely
   from station `z-front-s1` (2 tees → 0, +2 m of pipe). The fence bed, which
   carries 41 of those tees, is unmoved: the tubing rail keeps its deterministic
   comb shipping, and `improveSteiner` only pulls one terminal's private branch
   at a time, so it cannot restructure a comb into strips however the strips are
   priced. The bed fixture in the new test says plainly that the price list now
   prefers the strips — nothing in the routers can yet find them. That is the
   obvious next ticket, and I did not widen scope to it.
4. **`improveSteiner` may now return more tubing than it was handed.** That
   guarantee is gone on purpose — it will spend tape to save a junction — and
   the test that pinned it was repointed to pin the cost instead. Anything
   downstream that assumed monotone tubing from that pass should be re-read;
   I found no other caller that did.
5. **The control is slightly stronger than the true pre-change code.** Under
   `selectBy: 'surveyor'` the refinement pass accepts by `scoreNetwork`, where
   the code before this ticket accepted by meters of fresh ground. So the
   control already trims some junctions the old code kept, which makes the
   "strictly fewer" results conservative rather than flattering.
6. **Cost of the new acceptance test.** `stateScore` is O(grid cells) per
   candidate re-route, against the Dijkstra fan-out already paid per terminal;
   no allocation, no Map. Suite wall-clock is unchanged (~85 s of test time).
