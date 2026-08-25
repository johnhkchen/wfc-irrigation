# T-021-02 — lay-with-the-grain (attempt 3)

The ticket came back into Review with the operator decision written into it and with an
earlier attempt's work half-landed: `grain.ts` and `freespace.ts` were **modified in the
working tree and never committed**, three scratch probe test files (`zz-probe`, `zz-tie`,
`zz-scratch-hashes`) and a `scratch-hits.txt` were sitting untracked, and the suite was
**12 tests red**. So this attempt did not redo the ticket; it finished it, fixed one real
defect the Review found in the uncommitted work, and made the tree honest.

Everything is now committed through `lisa commit-ticket` (`2d14ddd`), the suite is
**1046 passed / 0 failed**, and no ticket-owned file is left staged, modified, or
untracked.

## What changed in this attempt

`2d14ddd` — `grain.ts`, `freespace.ts`, `grain.test.ts`, `lay-with-the-grain.test.ts`.

### The defect: a 1% tie band buys meters

The operator decision offers the grain "route candidates within **1%** of equal cost". The
uncommitted work implemented exactly that — a band, with a second representative path
carried alongside the true shortest. Measured, it does the thing the same decision
forbids: it spends meters on a bearing.

- `freespace.test.ts > runs straight where nothing is in the way` went red. On open
  ground the run `[1,1] -> [8,4]` came out as a four-point dogleg through
  `[1.2503, 0.9900]` and `[1.7497, 1.4907]` — 0.99% more trench and two more fittings,
  bought purely for a better bearing.
- `one-way-in.test.ts > the sample yard, network by network` went red: station
  `z-front-s1` went 97.58 → 106.65, outside the third that ticket allows.

A band wide enough to matter is a band wide enough to wander, and both of those are
standing acceptance criteria, not pinned meters. So **`TIE_BAND` ships at 0**: the search
is the exact shortest path it has always been, and the grain only chooses between routes
that already tie to within `EPS_M` (1e-9 m). Ties still fall to node index where the grain
cannot separate them, so one pair of points still has exactly one answer. Both tests are
green again unmodified, and the band's measurements are written into the constant's
comment so nobody re-derives them.

This is a deviation from the literal "within 1%" and it is flagged here for that reason.
It is the reading that keeps the decision's own ruling principle — *the plan is minimally
spanning; alignment never buys meters* — which the 1% band contradicts.

### The rest, finished as the decision asks

- `GRAIN_WEIGHT = 0`, with the reviewer's proof in its comment: the on-grain way round
  lays `sqrt(1 + sin 2θ)` times the direct leg while the direct leg is quoted only
  `1 + w·sin²2θ`, so at 45° nothing under `sqrt(2) − 1 = 0.4142` can buy the dogleg, and
  anything over it charges a straight run through open ground up to 41% of itself. The
  measured 0.35-era crescent numbers (41.03 m / 90.18 / 898° against 40.40 / 82.00 / 479)
  are kept in the comment as the experiment's result.
- **Declined by design, and not built**: no grain-aligned candidate vertices in
  `freespace.ts`.
- **Tie-break** (`freespace.ts`): every visibility-graph edge carries `offM`, the meters
  of it that run off the grain; `solvePath`'s `offer` takes a strictly-better-off-grain
  route only when it costs the same to within `EPS_M`. `cost` is never inflated.
- **Twist term**: untouched, as instructed — `TWIST_COST = 0.04` per excess degree.
- **`relaxJunctions` on meters**: untouched, as instructed.
- Plan hashes in `grain.test.ts` repointed from a measured run, with the reason written
  in: **crescent is back on its pre-grain hash to the byte** (`bbdd2e9f…`); sample, hilly
  and madrona moved. Measured isolation: forcing `TWIST_COST` to 0 returns **all four** to
  their pre-grain hashes exactly, and disabling the tie-break moves **none** of them. The
  twist term is the only mover.

## How it is tested

`lay-with-the-grain.test.ts` is now 26 tests, all green:

- **The price on a leg** — `GRAIN_WEIGHT` is 0 and no weight up to 0.41 can buy the square
  dogleg; the multiplier mechanism is still exercised at an explicit `w = 0.35` (1.35× dead
  between the families, the formula reproduced at ten bearings, the integral across the
  crescent's curving field differing measurably from its midpoint), so the knob is pinned
  without being shipped.
- **A draw goes to the grain** (new, the test the decision asks for) — a fixture that is
  mirror-symmetric about `y = 20` in everything a route can touch (yard, keep-out square,
  both terminals) with one tilted bed up at the top leaning the field. The route taken is
  proved to be a draw — its mirror image is a legal route of exactly the same length, to
  1e-9 — and it runs strictly fewer meters off the grain. Verified non-vacuous: with the
  tie-break disabled the test fails (19.61 vs 19.19 off-grain meters). A second test pins
  that the same question asked twice gets the same answer.
- **Free space** — quotes plain meters on and off the grain at the shipped weight; quotes
  1.35× off-grain when a weight is asked for; `grainWeight: 0` hands back the shipped free
  space, a different weight cuts its own.
- **The twist term**, **the wandering line**, **determinism**, **rectilinear yards** — as
  built, plus a new assertion that total `installerScore` across the sample and Madrona
  supply runs is **≤ the control's** (the 0.13% grain-era drift is gone; both are equal
  now, since at weight 0 routing is the pre-grain routing).

Full suite `pnpm vitest --project=server --run`: **68 files, 1046 tests, all passing**,
including the two T-019-01 kidney-lawn acceptance tests that the 0.35 weight had turned
red — green again, unmodified. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`
reports nothing under `src/lib/irrigation` (the pre-existing scaffold complaints about
`hooks.server.ts`, `$app/env/private` and the demo routes are unchanged). Prettier clean,
tabs. No new dependencies.

## What still concerns me

1. **"madrona byte-identical" is not met, and cannot be while the twist term stays.** The
   decision's repointed teeth ask for madrona byte-identical while also keeping the twist
   term as built. Those two conflict: `installerScore` now charges excess turning, which
   changes which candidate wins the open-versus-looped duel in `strips.ts`, and madrona's
   plan hash moves (`14831ae7…` → `127f065c…`), as do sample's and hilly's. Crescent does
   not move. Measured proof that the twist alone is responsible is above. Nothing here is
   routing spending meters — it is the score preferring fewer fittings — so I kept the
   twist and repointed the pin rather than unwiring a term the decision explicitly keeps.
   This is the criteria-versus-evidence note that goes with this Review.
2. **The 1% band was narrowed to an exact tie**, for the measured reasons above. If the
   intent really was "1% is affordable", that is an operator call and it costs two
   standing acceptance tests to take.
3. **The twist term still does not reach `scoreFor`**, as documented on `DripInput.grain`
   since the first attempt: `improveSteiner` compares a candidate's cell-level
   `stateScore` against `scoreFor`, and growing a tree on one price list while keeping it
   on another is worse than not charging the twist there. Unchanged, and still a real
   limit on where the twist bites.
4. **How often the tie-break actually fires in real yards is small.** It moved none of the
   four fixture plans. It is correct, deterministic and free, and the constructed fixture
   proves it works, but its practical effect on the shipped yards today is zero. Worth
   knowing before anyone treats it as the grain's payoff.
5. `analysis.test.ts` is untracked and was untracked before this ticket started. Not
   touched, not committed — as in the first attempt's review.
