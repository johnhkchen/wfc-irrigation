# T-026-03 — one trench, many pipes

## What changed

**The open planner sees opened trenches.** `OpenGround` (trenches.ts) now keeps
`lines` beside its `cells` and `edges`: the polylines of every run recorded, in
the order they went in the ground, under the very same raster gate that keeps a
bed's dripline out of the ledger. `freeSpaceFor`/`buildFreeSpace` take those
lines as `FreeSpaceOptions.trenchLines` and cut them into corridors the way a
plot boundary's offset curve already is — a node every `TRENCH_NODE_SPACING_M`
along each run, a step between consecutive nodes priced at the exported
`TRENCH_FOLLOW_FACTOR`.

The factor is arithmetic, not taste: `1 / (1 + DIG_COST_PER_M)` = **0.25**. A
fresh meter is the tubing (one unit by definition) plus the digging; the same
meter in a trench somebody already opened is the tubing alone, because the
spade work is counted once by the ledger and never charged twice.

The lines are threaded through `SupplyRouteOptions.trenchLines` →
`OpenRouteOptions.trenchLines` → `freeSpaceFor`, from the same `OpenGround`
record `openGroundMask` already feeds `DripInput.openGround` from, at all four
call sites that hold one: the laterals (laterals.ts), the mainline legs
(manifold.ts), the tap-in spur (tap-in.ts) and the drip spine plus the
remediation ladder (plan.ts). Routing order is untouched.

**Sharing credit capped.** `pricedScore` (wfc.ts) holds the shared-meters credit
to `SHARED_CREDIT_CAP_PER_DUG_M` (= `DIG_COST_PER_M`) times the run's own
trenched meters — dug and sleeved, since a sleeve is a trench with a conduit in
it. The credit was counted per CELL and the pipe it comes off along the
POLYLINE, so a run riding a corridor at 45 degrees claimed about √2 meters of
credit for every meter it laid, and a long enough ride came out with a negative
pipe bill. Named in the score-terms note, which now opens
`score = tubingM - shared trench meters (credited at most 3x this run's own dug
meters) + …`.

**Ground standing open rides in nobody's pass.** `passPrice` (wfc.ts) drops the
stretches an earlier run already dug before it cuts the passes, exactly as
`digPasses` (passes.ts) already drops them when it writes the dig day. This is
beyond the letter of the criteria and it is load-bearing: without it a run is
told in one breath that its meters in a shared trench are free and in the next
that following them costs four meters a setup, and that contradiction is what
kept the discovered sweep off the shared corridor.

**Perf.** A yard's opened ground grows by a run every station, so the free space
has to be cut per station rather than once per yard. Cut naively that put
madrona at 3849.6 ms against its 3650 ms budget. Two things fix it and both are
in freespace.ts: the base space (corners and plot curves) is cut once and the
corridors are added to a copy (`withTrenchCorridors`, pinned node-for-node
against the whole cut by a test), and corridor nodes stand at
`TRENCH_NODE_SPACING_M` = 2 m — `MIN_MACHINE_PASS_M`, the shortest stretch
anybody brings the machine out for — rather than a meter. Every yard is now
inside budget; `docs/knowledge/perf-budgets.md` records the new measurements.

**One correction picked up on the way.** `selfParallelStretches` (taut.ts)
applied its `keep` filter to one run of a pair and not the other, so "the
supply never doubles back" was quietly asking "the supply never runs near the
bed's own dripline" — a much stricter and different claim about pipe that is
not in a trench. `keep` now filters both sides, which is what its own note said
it did.

### Files

- `src/lib/irrigation/freespace.ts` — `TRENCH_FOLLOW_FACTOR`,
  `TRENCH_CORRIDOR_MIN_M`, `TRENCH_NODE_SPACING_M`, `trenchLines`/
  `trenchFollowFactor` options, per-corridor `curveFactor`, `resampleOpen`,
  `withTrenchCorridors`, trench-aware cache key.
- `src/lib/irrigation/trenches.ts` — `OpenGround.lines`, recorded in
  `recordTrench`.
- `src/lib/irrigation/open-tree.ts` — `OpenRouteOptions.trenchLines`, passed to
  the free space, named in the run's notes.
- `src/lib/irrigation/steiner.ts` — `SupplyRouteOptions.trenchLines`.
- `src/lib/irrigation/{laterals,manifold,tap-in,plan}.ts` — the wiring.
- `src/lib/irrigation/wfc.ts` — the cap, `passPrice`'s `alreadyDug`, the
  score-terms note.
- `src/lib/irrigation/taut.ts` — `keep` on both sides of a pair.
- `src/lib/index.ts` — `SHARED_CREDIT_CAP_PER_DUG_M` exported.
- `src/lib/irrigation/one-trench-many-pipes.test.ts` — new, 22 tests.
- `src/lib/irrigation/{laying,one-way-in,grain}.test.ts` — re-pinned, each with
  the reason written into the comment beside it.
- `docs/knowledge/perf-budgets.md` — re-measured.

## How it is tested

`pnpm vitest --project=server --run`: **79 files, 1400 tests, all green**.
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: no new errors (the 11
pre-existing scaffold complaints under `src/hooks.server.ts`,
`src/lib/server/**` and `src/routes/demo/**` are unchanged). Prettier-clean
(tabs) on every file touched. No new dependencies. Determinism is asserted per
seed on both yards, and the four whole-plan byte-for-byte digests are re-pinned.

New tests, in `one-trench-many-pipes.test.ts`:

- the factor is `1 / (1 + DIG_COST_PER_M)` and sits well under
  `EDGE_FOLLOW_FACTOR`;
- an opened run is priced near a quarter along its length, pulls a run that
  started off it onto it, does not make the pipe a centimeter shorter, and a
  stub too short to machine is not offered at all;
- the added-to space is the same graph as the wholly-cut one;
- `OpenGround.lines` starts empty, keeps one polyline per run, and takes
  nothing from a network on another raster;
- the cap: a staircase-of-cells run whose polyline is the diagonal it hugs —
  the shape that would previously have profited — has its per-cell credit
  (larger) held to the digging of its own meters (smaller), and a run entirely
  in open trench comes out at zero pipe and never below;
- the teeth, per station on both yards: zero right-angle kink pairs within a
  meter, with the same helper `route-in-the-open.test.ts` uses;
- the sample yard's laterals' trenched meters, `passes.ts networkPasses` per
  station: **315.498 m**, pinned as ≤ 315.5 against **319.436 m** on the
  T-026-02 state.

## What still concerns me

**One criterion is not met, and it is not close.** The teeth ask that "every
lateral carries `routes` (planned in the open or constructed — the corridor-taut
fallback ships nowhere on these yards)". On these two yards **two of the eight
laterals** carry `routes`, and the other six ship the grid route. It is not that
a shape-carrying candidate loses the duel: for those six **there is no
shape-carrying candidate at all**.

- `routeOpen` returns null. Instrumented, the two failure sites are open-tree.ts
  "a leg the raster cannot carry" and "a relaxed head the laid pipe never comes
  within reach of". Neither has anything to do with trench sharing; both fire
  hardest on the stations held to a portal gate (`z-front-s2`, `z-front-s3`,
  `z-back-s1`, both crescent kidney-lawn stations).
- Both constructed shapes decline the same ground — the duel note reads "no
  trident (this ground does not take one) against no row lines (this ground does
  not take one)" for five of the eight.

The half of the tooth that CAN be checked is checked and green: every shipped
lateral run's polyline has zero right-angle kink pairs within a meter, station
by station, on both yards. The `routes` count is pinned as a floor (≥ 2) with
the blocker written into the comment, so the number can only go up.

Making the other half true means making `routeOpen` succeed under a portal gate
and on relaxed heads — a change to T-019-01/T-023-01 machinery, not to trench
sharing, and easily its own ticket.

**Two smaller things worth John's eye.**

1. *Which "trenched meters" fell.* The laterals' own trenched meters fell
   (319.4 → 315.5 m) and their laid meters with them. The other reading —
   `digPasses` over the whole plan, which deducts ground an earlier run opened —
   ROSE, 139.9 → 145.5 m. That is the cap doing exactly what it was asked to do:
   narrowing the credit narrows the incentive to share. `trenches.test.ts`'s
   "at least 15% less ground than the same yard routed as strangers" still
   passes, but with less room than it had.
2. *The corridors are, on these two fixtures, nearly free of effect.* They move
   the plans (the digests moved when the node spacing changed) but they do not
   flip a single duel on the sample or crescent yards, and they cost every yard
   about a third more planning time. The mechanism is right and the price is
   honest; whether it earns that third is a judgement I would rather John made
   than assumed.
