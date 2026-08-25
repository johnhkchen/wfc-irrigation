# T-013-01 — refine the router

## What changed

- **`src/lib/irrigation/steiner.ts`** (rewritten around a shared tree object, same
  public constants and `routeSteiner` behaviour)
  - New `RouteState` class: the grid, the tree standing on it (`inTree`, `band`,
    `parent`, `kids`, a *count* of tree neighbours so the "hug the trunk"
    discount is still right after a branch is pulled back out), and one reusable
    binary heap. The multi-source Dijkstra, its lexicographic
    `cost * (n+1) + depth` key and its lowest-index tie-break are byte-identical
    to the ones that were inlined in `routeSteiner`; they are now shared with the
    refinement pass instead of copied.
  - `growTree(input, order)` grows the greedy tree either **nearest-first** (what
    `routeSteiner` always did) or **farthest-first** (new: full fan-out each
    round, join the terminal the tree reaches most dearly).
  - **`improveSteiner(net, input)`** — exported, deterministic, rng-free:
    1. *Delete-and-reroute sweeps.* Terminals in a fixed order (ascending cell
       index). For a leaf terminal, pull out its private branch — the run back to
       the first cell that anchors anything else (a fork, another terminal, or
       the source), so nothing can be orphaned — re-route it against the
       remaining tree with the same Dijkstra, and keep the new run **iff strictly
       shorter** *and* within `maxBands`. Ties and band-budget overruns restore
       the original branch exactly. Sweep until a whole pass changes nothing.
    2. *Order duel.* Build the farthest-first tree, refine it the same way, ship
       whichever tree carries less tubing; a tie keeps nearest-first.
    3. If neither pass beats the tubing it was handed, it returns **the very
       object it was given** — which is what makes it idempotent byte-for-byte,
       notes included.
  - `compareRouters` now reports the refined tree as `steiner`. No interface
    change: `RouterComparison` is the same shape.
- **`src/lib/irrigation/wfc.ts`** — one baseline: `solveDrip` now takes
  `improveSteiner(routeSteiner(input), input)` as its baseline, so the T-011-02
  tubing bound, the fallback and the trunk bias all read the tighter yardstick.
  Nothing else moved; the note strings are unchanged.
- **`src/lib/irrigation/steiner.test.ts`** — 10 new tests (21 total in the file).

## How it is tested

`pnpm vitest --project=server --run` — **579 passed, 40 files, all green.**

New coverage, all obstacle-free unless noted:

- **Optimality pins.** A 3×3 lattice (9 terminals, 1.00 m spacing) refines to
  **exactly 8.00 m** and a 5×2 lattice (10 terminals) to **exactly 9.00 m** —
  `(N−1)·s` in both cases, which no tree can beat.
- **Teeth.** Source in the middle of a 9×9, a terminal in each corner: greedy
  spends 14.00 m (four L's out of the middle), refined spends **12.00 m** (one
  spine and two rails), and the note reads `refined: 14.00 m → 12.00 m`.
- **Invariants** over seven fixtures (blocked 14×14, the cross, three lattices, a
  corridor, a trunk bed): `validateNetwork` clean, tubing never above the input's,
  every band ≤ `maxBands`, every terminal reached, no impassable cell touched,
  bands still tree depth with exactly one parent per cell.
- **Determinism and idempotence**: same input → deeply equal output, a different
  seed → the same network, and `improveSteiner(improveSteiner(x))` is
  `JSON.stringify`-identical to `improveSteiner(x)`.
- **Band budget**: a 7×7 spread that refines 6.00 m → 5.50 m only by hanging its
  last terminal at band 10. At `maxBands` 8 and 9 the pass hands back the greedy
  tree untouched; at 10 it takes the saving.
- **Sample yard**: for all 8 networks (2 drip zones, 6 sprinkler stations),
  refined ≤ the greedy meters T-011-01 pinned, `validateNetwork` clean against
  the real yard, and `compareRouters(...).steiner` equals
  `improveSteiner(routeSteiner(...))`.

Also run: `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — zero errors in
`src/lib/irrigation/`; what remains is the pre-existing scaffold noise CLAUDE.md
documents (`worker-configuration.d.ts`, the better-auth/drizzle demo, and
`.svelte-kit/output` being typechecked). Prettier clean (tabs). No new npm
dependencies.

## What still concerns me

1. **The sample yard gains nothing.** Every one of the 8 sample networks refines
   to the same meters the greedy router already found — the table still reads
   85.20 / 54.80 / 62.00 / 54.50 / 64.00 / 48.00 / 32.00 / 28.00 m. So no
   `refined:` note appears on any of them (the test asserts the note is absent
   exactly when nothing was saved). The 5–15% the ticket describes is real —
   the cross fixture gives back 14%, the 7×7 spread 8% — but this yard's zones
   are dense beds and short station runs where nearest-first insertion was
   already right. The tighter yardstick in `wfc.ts` is therefore a no-op *on this
   yard today*; it will bite on a yard that punishes insertion order.
2. **Only leaf terminals get swept.** A terminal sitting mid-trunk with children
   below it has no private branch, so it is skipped. That is the safe reading of
   "private branch" — removing it would orphan its subtree — but it does mean a
   dense bed where most emitters are pass-through cells sees fewer reroute
   opportunities than a spread does. A subtree-move pass would go further; it is
   not in this ticket.
3. **"Strictly shorter" is measured in cells, but the search minimizes cost.**
   The reroute Dijkstra minimizes the discounted cost (shared trench 2, beside
   pipe 9, open ground 10) exactly as the greedy build does, then the result is
   accepted only if it is shorter in *cells*. A route that is cheaper to dig but
   one cell longer is therefore rejected. That is deliberate — tubing is the axis
   the baseline is authoritative on, and it keeps the pass monotone — but it
   means the refinement is not chasing the shared-trench discount as hard as it
   could.
4. **Cost.** `solveDrip` now runs a second full greedy build (farthest-first) plus
   the sweeps per call. The full server suite still finishes in ~14 s wall clock,
   so this is noted, not felt.

Nothing here needs human attention before this ships.
