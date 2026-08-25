# T-011-01 — steiner-baseline

## What changed

Two new files, both committed through `lisa commit-ticket` (5778d93):

- **`src/lib/irrigation/steiner.ts`** (new) — the deterministic comparison router.
  - `routeSteiner(input: DripInput): DripNetwork | null` — the classic greedy
    Steiner heuristic on the routing grid. Tree starts at the source; each round
    runs one multi-source Dijkstra fanned out from *every* cell already in the
    tree, stops the moment a pending terminal settles, and splices the whole path
    in. Entering an open cell costs `OPEN_COST = 10`, entering a cell that touches
    the tree costs `ADJACENT_COST = 9` (the ticket's 0.9 bias, as integers so the
    queue compares exactly), which is what makes runs collapse onto shared trunks.
  - Bands are tree depth. Same refusals as `solveDrip`: nothing to water, source on
    un-diggable ground, a terminal off the grid or on an impassable cell, a terminal
    with no path, and a terminal whose tree-path would sit past `maxBands`.
  - `compareRouters(input): { steiner, wfc, ratio }`, `ratio = wfc.tubingM /
    steiner.tubingM`, null when either router came back empty.
  - No `Math.random`, no `makeRng`, no seed read at all.
- **`src/lib/irrigation/steiner.test.ts`** (new) — 11 tests.

Nothing existing was modified. No new npm dependencies.

## One design decision worth flagging

The Dijkstra key is **lexicographic**: path cost first, then how deep the cell would
hang off the source, packed as `cost * (n + 1) + depth`. Cost decides; depth only
breaks its ties.

That second term is not decoration. Without it, the pure-cost heuristic serpentines
through a dense bed — every new terminal attaches to the end of the run just laid —
and the sample yard's fence bed (135 emitters, `maxBands` 150) blew the band budget
and came back `null`. Same tubing either way; the snake spends the whole run-length
budget where the comb spends almost none. With the tie-break the bed routes at 85.20 m
and a deepest band well inside 150. Tie-breaking never changes which layouts are
*valid*, only which of two equal-cost ones is chosen, so the bound the ticket asks for
is untouched.

## Test coverage

`pnpm vitest --project=server --run` — **39 files, 532 tests, all green** (11 new).

Fixtures match the WFC suite exactly (same `openInput` / `blockedInput` helpers):

- 10x1 corridor → 4.5 m, validator green.
- Corridor past `maxBands` → null. Emitter sealed behind a wall → null.
- Nothing to water → null. Source on un-diggable ground → null.
- 14x14 with a 4x4 blocked square, 5 scattered emitters → validator green, every
  emitter reached and flagged, no cell on the blocked square.
- Bands are tree depth: every non-source cell has exactly one connected neighbor at
  band-1, checked independently of the validator.
- **Deterministic**: two invocations deep-equal, and a *different seed* produces the
  identical network (there is no rng to seed).
- Trunk formation: three emitters down one far column cost 14 edges, not three
  separate ~12-cell runs.
- Sample yard, both drip zones and all 6 sprinkler stations: `validateNetwork(net,
  input, sampleYard)` green (passing the yard re-asks `isDiggable` per cell rather
  than trusting the mask), every terminal reached, every cell diggable, and
  `steiner.tubingM <= wfc.tubingM` on all 8.

The ratio table is `console.log`'d and the log is asserted (`vi.spyOn` with an
implementation that forwards to stdout, so the numbers are really visible in test
output, then `expect(spy).toHaveBeenCalledWith(table)`). Current run:

```
tubing, WFC vs the greedy Steiner bound
drip z-bed           steiner    85.20 m  wfc   181.60 m  ratio 2.131
drip z-trees         steiner    54.80 m  wfc    96.40 m  ratio 1.759
station z-front-s1   steiner    62.00 m  wfc    87.00 m  ratio 1.403
station z-front-s2   steiner    54.50 m  wfc    73.00 m  ratio 1.339
station z-front-s3   steiner    64.00 m  wfc    78.00 m  ratio 1.219
station z-back-s1    steiner    48.00 m  wfc    72.00 m  ratio 1.500
station z-back-s2    steiner    32.00 m  wfc    36.00 m  ratio 1.125
station z-back-s3    steiner    28.00 m  wfc    52.00 m  ratio 1.857
```

## Other verification

- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no error mentions
  `steiner`. The 4772 reported errors are the pre-existing scaffold complaints
  CLAUDE.md names (`.svelte-kit/output`, `worker-configuration.d.ts`, the unused
  drizzle/better-auth demo).
- `pnpm exec prettier --check` on both files — clean, tabs.

## What still concerns me

1. **The ratios are the headline, and they are large.** WFC lays 1.1x to 2.1x the
   greedy router's tubing on the sample yard — the bed is more than double. Some of
   that is real (WFC pays for turns, tees and kinks; the greedy router optimizes
   meters and nothing else, so an ugly staircase is free to it). But a 2.1x gap on
   the bed is bigger than turn pricing alone explains, and it is worth a follow-up
   asking whether WFC's `bfs + [0,6]` band window is forcing detours it should not.
   This ticket only had to produce the number; the number now wants a look.
2. **`steiner <= wfc` is asserted, not proven.** It holds on all 8 sample-yard
   networks and it is what the ticket asks for, but greedy Steiner is a heuristic —
   it is not a mathematical lower bound, and a contrived input could invert it. The
   assertion is the right regression guard; it should not be read as a theorem.
3. **Degenerate zone: source is the only emitter.** `routeSteiner` returns `null`
   (a one-cell tree has no connection to name, and `validateNetwork` rejects a mask
   of 0). `solveDrip` cannot emit a valid network for that input either — its
   dead-end prune strips the stub and leaves the source with an empty mask — so the
   two routers agree, but neither says so out loud. Not reachable from
   `buildDripInput` or `buildLateralInput` today.
4. **Cost, if anyone wires this into the app.** Each round is a full Dijkstra over
   the grid, so a zone with T terminals is O(T · n log n). The bed (135 terminals,
   75x50) routes in well under a second because the early exit fires almost
   immediately once the tree is dense, but a much larger grid would want the queue
   carried across rounds rather than rebuilt.
5. **Nothing consumes it yet.** `steiner.ts` is imported only by its own test. Wiring
   the ratio into the plan or the UI is not in this ticket's scope.
