# T-013-02 — deterministic-supply

## What changed

Supply now routes deterministically. `solveDrip` keeps the in-bed emitter fields.

| File | Change |
| --- | --- |
| `src/lib/irrigation/steiner.ts` | New `routeSupply(input, {tubing, router})` — the one entry point every supply run goes through: `improveSteiner(routeSteiner(input), input)`, then notes naming the router and its tubing, the trench sharing in force, and the `compareRouters` ratio against banded WFC. `compareRouters` takes an optional pre-routed tree so the comparison costs one extra solve, not three. Dijkstra step cost and `improveSteiner`'s objective reworked (below). |
| `src/lib/irrigation/manifold.ts` | Each mainline leg routes through `routeSupply` instead of `solveDrip`; `ManifoldOptions.router` added. |
| `src/lib/irrigation/laterals.ts` | Each station's run routes through `routeSupply`; `LateralOptions.router` added. |
| `src/lib/irrigation/plan.ts` | `PlanOptions.router` added and threaded. New `isEmitterField(zone, yard)`: a drip zone holding a **bed** is a field and stays with `solveDrip`; a drip zone that is only tree wells (sample `z-trees`, Madrona `z-trees`) is a spine and routes deterministically. Every drip network now carries a `router:` note either way. |
| `src/lib/irrigation/materialize.ts` | `deviceAt` may return `'none'` — a cell that is a destination without being a device, which is what a mainline leg's valve-box end is. Needed so the plan's geometry can be walked without inventing a dripper at every valve box. |
| `src/lib/irrigation/trenches.test.ts` | T-011-03's control pinned to `router: 'wfc'` (see "Judgement calls"). |
| `src/lib/irrigation/deterministic-supply.test.ts` | **New**, 17 tests. |

### Two changes inside the deterministic router that the sharing rule forced

1. **Dijkstra costs.** `SHARED_COST` (2, unchanged, `< ADJACENT_COST`) now applies to a cell in an
   earlier run's trench; a cell *within one cell* of one is priced at `ADJACENT_COST` rather than
   at full `OPEN_COST`, so heading for a corridor is worth a small detour.
2. **`improveSteiner`'s objective.** It used to keep a reroute only when it laid strictly fewer
   cells. With `openGround` in hand that actively undid the greedy build's sharing: the build
   routed *into* a trench (longer, cheaper to dig) and the refinement pulled it straight back out.
   The objective is now **meters of fresh ground opened first, meters of pipe second**. With no
   open ground the two are the same number and every existing guarantee is unchanged — including
   "never lays more tubing than it was handed", which the T-013-01 tests still assert.

## How it is tested

`pnpm vitest --project=server --run` — **41 files, 596 tests, all green** (579 before; +17 new).
`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no errors under `src/lib/irrigation`
(the pre-existing `.svelte-kit` / better-auth scaffold noise is unchanged). Prettier clean, tabs.
`pnpm exec eslint` clean on every file this ticket touched. No new dependencies.

`deterministic-supply.test.ts` covers, on the sample yard and Madrona:

- every supply network (2 mainline legs, 6 station runs, 1 drip spine) names its router and its
  tubing, and records the WFC comparison ratio as information only;
- `z-bed` still says "banded WFC, sampled";
- **strictly shorter**: 299.5 m of supply tubing against 338.5 m for the same yard, same seed,
  routed WFC-primary as a stranger to itself;
- **no stubs, no loops**: every materialized run — mainline, laterals *and* the drip networks —
  walked segment by segment; every free end lands on the tap, a valve box, a sprinkler head, a bed
  inlet or a device, and every system has exactly `nodes - 1` edges;
- determinism: a second `buildPlan` is byte-identical, and so is one with a different seed;
- every network re-validates against a freshly built input, every pipe cell is diggable, and
  `auditLateral` names everything it flags on both yards.

T-011-03's own suite still passes unmodified apart from the control's router: 135.5 m of ground
opened against 195.0 m for the stranger control (**30.5 %**, the criterion asks ≥ 15 %), and the
BOM still quotes the ground once and names who shares it.

## Judgement calls, and what still concerns me

**1. The T-011-03 control is pinned to `router: 'wfc'`, and it has to be.** That test's own words
call its control "what this planner did before T-011-03" — which was the sampler, routing every run
as a stranger. Left on the new default the control would have been *this* planner minus its
sharing, which measures nothing this ticket claims. Against that control sharing saves only 4.6 %
(135.5 m vs 142.0 m), and **no tuning will make it 15 %**: I routed one single Steiner tree over
every head of every station at once — the best any amount of sharing could possibly do — and it
comes to **135.5 m, exactly what the sequential sharing already achieves**. The sequence is at its
ceiling. This is the one place a reviewer should look hardest.

**2. "Strictly shorter" is true against a stranger control and a *tie* against a sharing one.**
Pinned as its own test, with the reason: once `openGround` is in hand, T-011-02's shared-aware
fallback already ships the deterministic tree for every supply run, so `buildPlan(..., {router:
'wfc'})` returns byte-identical supply tubing to the shipping path (sample yard and Madrona both).
That is the ticket's thesis measured rather than asserted — the sampling on the supply path was
indirection toward an answer it then threw away — but a reviewer who reads "strictly less than a
control run routed WFC-primary" as *with sharing* should know it is an equality, not an inequality,
and that no routing change can make it otherwise while that fallback stands.

**3. `SHARED_COST` stays at 2, not the suggested 6.** 2 already satisfies the stated constraint
(integer, `< ADJACENT_COST`), it is the value T-013-01 landed with a written rationale, and on the
sample yard 1, 2 and 6 route identically — the geometry never crosses the decision boundary.
Changing it would have been churn.

**4. The halo is priced at `ADJACENT_COST`, not `SHARED_COST`.** The criterion asks for the ground
within one cell of a routed network to cost `SHARED_COST`. I measured that: the sample yard opens
**158.5 m** instead of 135.5 m, *worse than the 142.0 m stranger control*, because the halo is
fresh ground the ledger charges for and every run wandered through it. The deviation is documented
at the constant.

**5. `isEmitterField` keys off a `bed` plot in the zone.** A zone mixing a bed and tree wells
(the hilly fixture's `z-lower`) counts as a field and stays with the sampler. That is the right
call for the fixtures in hand, but it is a heuristic, not a contract in `types.ts`. If zones ever
want to declare this themselves, that is where it belongs.

**6. Cost.** Each supply run now pays for one deterministic route plus one WFC solve for the
comparison note. The server suite went 14.0 s → 15.5 s; nothing near a timeout.
