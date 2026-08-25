# T-011-02 — trunk-bias-solver

Commit: `772efe1` — *T-011-02: a trunk to follow, a price on parallel runs, and a bound the sampler has to make*

## What changed

**`src/lib/irrigation/wfc.ts`** (modified)

- New exported constants: `TRUNK_WEIGHT = 3`, `PARALLEL_RUN_PENALTY = 0.6`,
  `TUBING_BOUND = 1.25`, each with the reasoning in its doc comment.
- New exported `trunkBiasedWeights(input, trunk)` — the caller's `perCellWeight`
  **copied** and multiplied by `TRUNK_WEIGHT` in all four directions on every cell
  of the Steiner tree. Composed, never substituted: an absent array starts from
  all-ones, a supplied one is left untouched in the caller's object, and slope
  shaping and trunk bias multiply together.
- New exported `parallelRunPairs(net)` — laterally adjacent pipe cells that are not
  connected to each other, each unordered pair counted once (east and south
  neighbors, with a column guard so `i + 1` never wraps a row).
- `scoreNetwork(net, parallelPenalty = PARALLEL_RUN_PENALTY)` gains
  `+ penalty * parallelRunPairs(net)`. The doc says why: an installer pulls one
  trunk and tees off it; two lines a cell apart down one corridor is two trenches
  for water that could have shared a pipe, and the band/parent rules cannot forbid
  it (both runs are legitimately rooted at the source), so it has to be priced.
- `solveDrip` routes `routeSteiner(input)` first and samples under the biased
  weights. Nothing about the domains, the propagator or `validateNetwork` changed —
  the bias only moves which valid layout is likely.
- Adaptive sampling: the loop still floors at `samples` good solves, then keeps
  restarting on whatever budget is left while the best sample's tubing is above
  `TUBING_BOUND x baseline`. The bound, the samples used, the attempts used and the
  final ratio all go in `notes`, along with what the trunk bias was worth.
- Budget spent above the bound: the shipped network is the better of (best sample,
  Steiner baseline) **by tubing**, so a plan never carries more pipe than the
  deterministic router already proved was enough. Its own score is deliberately not
  the judge there — the score prices turns and staircases, which is exactly the
  taste the bound exists to hold to account.
- Two new optional `DripInput` fields, both scoring/bound overrides that nothing
  shipping a plan sets: `parallelRunPenalty` (for the no-penalty control solve) and
  `tubingBound` (`Infinity` turns the deterministic fallback off so two sampled
  networks can be compared).

**`src/lib/irrigation/wfc.test.ts`** (modified) — the new tests, plus one repair
described under *Existing tests* below.

**`vite.config.ts`** (added; it was untracked scaffolding until this ticket touched
it) — `testTimeout: 30_000` on the `server` project. See *Concerns*.

## How it is tested

`pnpm vitest --project=server --run` — **548 passed, 39 files, 0 failed**, stable
over five consecutive runs.

New tests in `wfc.test.ts`:

| Test | What it holds |
| --- | --- |
| `trunk bias > boosts every direction of a Steiner-tree cell…` | exactly `TRUNK_WEIGHT` on tree cells, exactly 1 elsewhere, over the whole array |
| `trunk bias > composes with slope shaping instead of overwriting it` | every leg comes out `slope x boost`, and the caller's array is byte-identical afterwards |
| `trunk bias > keeps slope shaping switched on in the notes…` | hilly yard: both notes present, `validateNetwork` clean |
| `trunk bias > shapes without ruling…` | fence bed still validates against the real yard |
| `parallel-run price > counts each unconnected side-by-side pair once` | hand-built 2x3 network, 2 pairs, and `scoreNetwork` minus `scoreNetwork(…, 0)` is exactly `2 x 0.6` |
| `parallel-run price > is zero for a network that never doubles back` | straight corridor |
| `parallel-run price > pulls one trunk down the fence bed…` | fence bed, seed 9: **165 pairs priced vs 211 unpriced**, strictly fewer |
| `adaptive sampling > every sample-yard network ships within 1.25x…` | both drip zones and all six sprinkler stations, asserted per network, each also `validateNetwork`-clean |
| `adaptive sampling > reports the bound, the samples it used and the ratio` | the notes line parses, and its numbers agree with the shipped network |
| `adaptive sampling > spends more than the sample floor when the first samples run fat` | budget of 24 is spent in full, not stopped at the six-sample floor |
| `adaptive sampling > never ships more pipe than the deterministic router` | seeds 1, 3, 7 |
| `adaptive sampling > is still deterministic per seed…` | two solves of the same seed are deeply equal |

The ratio table `steiner.test.ts` prints moved from `1.13 – 2.13` before this ticket
to `1.00 – 1.23` after, every network inside the bound.

### Existing tests

The suite is otherwise untouched except for one repair. `wfc.test.ts >
validateNetwork against the ground itself > rejects a network laid where the yard
says not to dig` solved on open ground, then flagged the middle of a 6x6 m yard and
expected complaints. With the trunk bias the pipe no longer crosses that square, so
the fixture stopped exercising anything. The test now closes a square around a cell
the solved network actually occupies — same intent (the validator re-derived from
the yard rather than from the mask), aimed at the route instead of at a square the
solver has stopped visiting.

Standard verification:

- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no errors in
  `src/lib/irrigation/`. The remaining output is the pre-existing scaffold noise
  CLAUDE.md names (`.svelte-kit/` build output, `hooks.server.ts`, the better-auth
  demo, `worker-configuration.d.ts`).
- `pnpm exec prettier --check` clean on all three files; tabs throughout.
- `pnpm exec eslint` on both changed source files reports only the pre-existing
  `nonEmitter is assigned a value but never used` at the top of `extract` — present
  on `main` before this ticket, left alone.
- `pnpm build` succeeds.
- No new npm dependencies.

## What still concerns me

**1. The fence bed and the tree zone cannot reach the bound, so they ship the
deterministic tree.** This is the fallback working as the ticket specifies, but it
is worth saying plainly: the trunk bias barely moves the WFC's tubing on the sample
yard's drip zones. Measured on `z-bed` (baseline 85.20 m, bound 106.50 m): the
leanest of 8 samples in 60 attempts is 184.80 m; raising the budget to 1000
attempts and 172 samples only reaches 132.80 m. The reason is structural — a
per-cell boost on trunk cells makes pipe likelier *there*, but `BLANK_WEIGHT` is a
fixed 20, so nothing suppresses pipe off the trunk, and the WFC's excess is
off-trunk wandering. So `z-bed`, `z-trees` and `z-back-s1` ship at ratio 1.000
because the greedy tree ships, not because the sampler learned to be lean. The six
sprinkler stations do ship WFC samples, at 1.00–1.23. If T-011-03 wants the WFC's
own layouts on the drip zones, the lever is depressing off-trunk cells (or lifting
`BLANK_WEIGHT` off-trunk), not a larger `TRUNK_WEIGHT`.

**2. The fence-bed parallel-run test needs `tubingBound: Infinity` in both arms.**
Because of (1), the fence bed's shipped network is the deterministic tree in both
the priced and the unpriced solve, and two identical fallbacks compare nothing. The
test therefore relaxes the bound in both arms so the sampler's own choice is what
ships, which is the thing the penalty governs. At the default bound the assertion
would be vacuously equal rather than false. The comparison is otherwise exactly as
the ticket asks: same seed, same input, the only difference being the penalty.

**3. The penalty is weak relative to the rest of the score.** Sweeping seeds 1–10
on the fence bed, `0.6` per pair changes which sample wins at seeds 1 and 9 and
leaves the other eight unchanged. It is a real effect and it always points the right
way, but it is a tiebreaker, not a driver. Worth knowing before anyone reads a
single-seed comparison as proof of a large effect.

**4. `solveDrip` is about 1.5x slower.** `buildPlan` on the sample yard went from
~755 ms to ~1170 ms: every solve now routes a Steiner tree first, and a zone that
cannot reach the bound spends its full 60-attempt budget instead of stopping at ~8.
That pushed two long-standing tests in `tap.test.ts` (2.7 s and 3.3 s) close enough
to vitest's 5 s default that one of them timed out once under parallel load. I
raised `testTimeout` to 30 s on the `server` project rather than edit those tests.
If the wall clock matters more than the bound later, the cheap fix is to stop
restarting once N consecutive samples fail to improve the best tubing — the ticket's
"or the budget runs out" is what rules that out today.

**5. `wfc.ts` and `steiner.ts` now import each other.** `wfc` needs `routeSteiner`;
`steiner` already needed `solveDrip` for `compareRouters`. Both uses are inside
function bodies, so the ES-module cycle resolves cleanly — vitest, `svelte-kit sync`
and `pnpm build` are all green. It is still a cycle, and if a third module ever
wants the pair, `compareRouters` moving to its own file would break it.
