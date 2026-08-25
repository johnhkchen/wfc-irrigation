# T-014-02 — straight-through

Commits:

- `59573c5` — *T-014-02: price a turn in the search, so straight runs fall out of it*
- `53610b2` — *T-014-02: re-pin the fixtures the straighter router moved past*

## What changed

**`src/lib/irrigation/steiner.ts`** — the deterministic router's Dijkstra now
fans out over **(cell, incoming direction)** instead of over cells.

- New exported constant `TURN_COST = 15` — a turn priced at 1.5 open cells
  (`OPEN_COST = 10`), which is `ELBOW_COST`'s scale against a meter of tubing
  carried onto the routing grid. Integer, like every other price on that grid,
  so the priority queue still compares exactly.
- `RouteState`'s Dijkstra scratch (`key`, `depth`, `settledFlag`, `from`) is
  now one slot per **state**, five per cell: four incoming directions plus
  `FREE_DIR`, "no turn owed". A new per-cell `cellDone` records that a cell has
  settled in its cheapest direction — that is what `settled()` reports and what
  gates the target check — while its dearer states stay live, because a turn
  paid early can be cheaper than two owed later.
- Continuing straight out of a cell costs the cell's own price
  (`SHARED_COST`/`ADJACENT_COST`/`OPEN_COST`, unchanged); leaving on any other
  heading adds `TURN_COST`. A cell already in the tree is never entered from
  outside — it is already a source at cost 0 — which is exactly what the old
  "already settled" guard did.
- **Tree cells are seeded with the heading their own parent edge points**, not
  with `FREE_DIR`. This is the load-bearing half: extending a run straight off
  its end is free, and branching sideways off a trunk is a turn. Seeded
  `FREE_DIR` instead, `TURN_COST` measurably changes **nothing** on either
  yard (see Concern 1).
- `pathTo` walks the predecessor **states** and publishes the tree cell it
  attaches to as `RouteState.attach`; `growTree` and `refineTree` read that
  instead of `from[path[0]]`.
- Tie order preserved: the heap breaks equal keys by state index, and state
  index is `cell * 5 + dir`, so cells still resolve in ascending index order.
  The `from` tie rule ("keep the lower-index predecessor") is now per state.
- Doc comments brought up to date: the module header now describes the
  direction-aware fan-out, and it no longer claims `improveSteiner` keeps a
  re-route "only when it is strictly shorter" — since T-014-01 it keeps it only
  when `installerScore` improves, which is what this ticket's second criterion
  asks for and what the code already did. `routeSteiner` writes one more note
  line naming the turn price.

**`src/lib/irrigation/wfc.ts`** — one new optional `DripInput.turnCost`,
documented as a test-only override (same shape as `parallelRunPenalty`,
`tubingBound` and `selectBy`). Routing only: no hard rule, no domain and no
validator reads it, and the banded-WFC solver does not read it at all. Nothing
on the shipping path sets it.

**`src/lib/irrigation/straight-through.test.ts`** (new, 9 tests) — the price and
its integer scale; the sample yard's supply runs against a `turnCost: 0`
control (fewer bends in total, no single run gaining one, no run past the
`TUBING_BOUND` ratio, no run dearer to install, both arms validating); two runs
byte-for-byte identical; `improveSteiner` never shipping a tree the installer is
worse off with and staying idempotent, on both yards; the Madrona smoke — every
meter of supply pipe and every drip zone on ground that may be dug.

**Three existing files re-pinned** (all pins that the straighter router moved
past, no assertion weakened without a replacement):

- `steiner.test.ts` — the cross fixture used to read "greedy 14.00 m, refined
  down to 12.00 m". The direction-aware search lays the 12.00 m spine-and-two-
  rails tree in the greedy pass itself, with no bend on it, so the test now pins
  that and asserts the refinement has nothing left to buy. A new `elbowInput`
  fixture (two terminals a row either side of the source) carries what the cross
  used to: it is where the refinement pass still fires, so it now backs both the
  notes test and the band-budget test (greedy tees at band 3 for 2.00 m; the
  installer would rather have two straight runs — 2.50 m, two bends, no cut,
  7.75 against 10.15 — but the second hangs at band 5, so a budget of 4 refuses
  it and a budget of 5 buys it).
- `wfc.test.ts` — the parallel-run-penalty control moved from `z-back-s3` to
  `z-front-s1`. On a run as short as `z-back-s3` both arms now sample the same
  single pair; `z-front-s1` still separates them, 4 pairs against 16.
- `installer-cost.test.ts` — T-014-01's two yard-level pins now run over the
  sample **and** Madrona yards. On the sample yard the direction-aware search
  reaches the same tree under either price list, so the installer-vs-surveyor
  junction count ties there (18 = 18) and the refinement pass writes no
  `installer cost:` note at all; Madrona still separates them (36 vs 38) and
  still refines 3 of its trees. The junction test additionally asserts neither
  yard goes backwards, which is stronger than what it pinned before.

## What it bought

Sample-yard supply networks (2 mainline legs + 6 stations), shipped against the
same inputs at `turnCost: 0`:

| | shipped | `turnCost: 0` control |
|---|---|---|
| elbows | **25** | 26 |
| tees + crosses | 7 | 7 |
| tubing | 296.00 m | 295.50 m (ratio **1.002**, bound 1.25) |
| installer score | **439.50** | 441.50 |

Madrona yard, same comparison: elbows **11** against 16, junctions 19 against
21, tubing 208.00 m against 200.00 m (ratio **1.040**), installer score
**401.65** against 437.60.

Against the router as it stood before this ticket (measured on the same eight
sample-yard runs): 34 elbows and 471.35 installer score → 25 elbows and 439.50,
for 0.5 m less tubing.

The WFC-vs-Steiner ratio table `steiner.test.ts` prints stayed inside the bound,
1.000 – 1.250.

## How it is tested

- `pnpm vitest --project=server --run` — **47 files, 677 tests, all green**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors. What is
  left is the pre-existing scaffold noise the project CLAUDE.md names
  (`worker-configuration.d.ts`, `hooks.server.ts`, `src/lib/server/*`, the
  `.svelte-kit/output` build tree).
- `pnpm exec prettier --check` clean on every file touched (tabs).
- `pnpm exec eslint` on the files touched reports only the three pre-existing
  errors that were there before this ticket (`cheaperToDig` in `steiner.ts`,
  `nonEmitter` and `open` in `wfc.ts`, all left over from T-014-01). I left them
  alone rather than delete another ticket's dead code.
- No new npm dependencies.

## What still concerns me

1. **`TURN_COST = 15` buys one bend on the sample yard, not a landslide.** The
   honest finding is that the (cell, direction) search's *own* tie order already
   prefers a straight L over a staircase whenever the two cost the same cells —
   so with tree cells seeded `FREE_DIR`, sweeping `turnCost` from 0 to 60 gave
   byte-identical networks on all eight sample-yard runs, and the criterion's
   control could not be beaten at all. Seeding each tree cell with its parent's
   heading is what makes the price bite, and it bites hardest where the yard is
   knotty (Madrona, 16 → 11 bends) rather than where it is open. Anyone reading
   "turns are now priced" and expecting the sample yard to change shape will be
   disappointed; what changed is that it *cannot* stair-step to save a cell.
2. **The refinement pass is now idle on the whole sample yard.** Greedy already
   lays the installer-optimal tree on all eight runs and both drip zones, so
   `improveSteiner` hands its input straight back. That is a good outcome and a
   bad canary: two T-014-01 pins were counting on it firing, and I widened them
   to Madrona rather than let them pass vacuously. If Madrona ever gets tidy
   too, those pins go quiet with no warning.
3. **`z-front-s3` spends 0.5 m more tape** (67.00 → 67.50 m) to drop a bend.
   That is the trade the ticket asked for and it is far inside `TUBING_BOUND`,
   but it is the one supply run that got longer.
4. **Scratch memory is 5× per cell and the heap 25× per cell.** A `RouteState`
   now allocates `n * 25 + 8` heap slots. I measured no slowdown — `tap.test.ts`
   runs 34.7 s against 42.8 s on the pre-ticket code — but on a much larger grid
   than either yard the allocation is the thing that would bite first. The fills
   (`key`, `depth`, `settledFlag`) are also 5× per Dijkstra call and could be
   replaced by a generation stamp if that ever matters.
5. **`DripInput.turnCost` is a fourth test-only override** on a type that now
   carries four of them (`parallelRunPenalty`, `tubingBound`, `selectBy`,
   `turnCost`). Each is documented as such and none is set on a shipping path,
   but the contract is getting a control panel bolted to it.
