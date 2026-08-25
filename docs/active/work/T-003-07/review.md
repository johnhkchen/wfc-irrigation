# T-003-07 — zone unification

## What changed

- **`src/lib/irrigation/unify.ts`** (new, pure/framework-free)
  - `suggestZoneMerges(zones, yard): MergeSuggestion[]` — groups zones that share a
    `method`, sit on the same watering tier (area-weighted `targetMmPerWeek` within
    `TIER_TOLERANCE` = 10% of the larger), and are **adjacent** (some plot of one within
    `ADJACENCY_M` = 2 m of some plot of the other, measured with `distToRing` over ring
    vertices in both directions).
  - `lowWater` is a hard veto: a dry-down zone never groups with a steady-moisture one,
    however well the numbers match. Absent flag = steady moisture.
  - Each suggestion carries `zoneIds` (first = keeper), `method`, `targetMmPerWeek`,
    `valvesSaved`, `solenoidsSaved`, `wireSavedM`, and a plain-voice `rationale`:
    `"Front lawn and Back lawn want the same water — one valve group saves a valve, a
    solenoid, and ~14 m of wire."` The wire number is the folded-in zones' own runs,
    measured the way `electrical.ts` measures them — straight from the POC plus its
    exported `WIRE_SLACK_M`.
  - `mergeZones(zones, suggestion)` and `longerRegimen(zones)` — the merge itself, kept
    pure so it is testable in the node project rather than only through Svelte state.
- **`src/lib/planner.svelte.ts`**
  - `merges` (`$derived`) — the current suggestions for the board.
  - `applyMerge(suggestion)` — swaps in `mergeZones(...)` and requests a rebuild. The
    keeper holds its id, so its palette slot (and therefore its color) is untouched;
    plots are unioned in list order and the longest schedule wins. No UI wiring (out of
    scope per the ticket).
- **`src/lib/irrigation/unify.test.ts`** (new, 12 tests).

Nothing else was touched. `src/lib/index.ts` deliberately does **not** re-export unify:
it had an unrelated pending edit from another ticket in the tree, and `planner.svelte.ts`
already imports `stations.ts` / `electrical.ts` directly, so unify follows that pattern.

## How it is tested

`src/lib/irrigation/unify.test.ts` builds a 24 × 16 m yard of rectangles (readable
distances) and covers:

- two adjacent same-tier lawn zones → **exactly one** suggestion, `valvesSaved` 1;
- the rationale text and `wireSavedM` checked against `dist(poc, nearest corner) +
  WIRE_SLACK_M`;
- different method → none; different tier (lawn 30 vs bed 15) → none; non-neighbors
  (5 m apart) → none;
- same method + same tier + 1 m apart beds → one suggestion, and the same pair with one
  side flagged `lowWater` → none;
- a plotless zone is never named;
- applying the merge: total plot coverage preserved, keeper id/name kept, longer regimen
  kept, unrelated zone untouched, no plot in two zones, ids still unique, and nothing
  left to suggest afterwards;
- a stale suggestion (zone already gone) is a no-op.

Verification run:

- `pnpm vitest --project=server --run` → **30 files, 352 tests, all green**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` → no error mentions `unify` or
  `planner`; the remaining output is the pre-existing scaffold noise CLAUDE.md documents
  (`worker-configuration.d.ts`, better-auth/drizzle demo, `.svelte-kit/output`).
- `pnpm exec prettier --write` on the three files (tabs, project config).
- No new npm dependencies.

## Concerns and limits

- **Adjacency is vertex-sampled.** `plotGapM` measures each ring's vertices against the
  other ring, both directions. That is exact for the polygon shapes this planner uses
  (rectangles, notched lawns, 16-gon tree wells), but two rings could in principle pass
  within 2 m along edge interiors with no vertex near — a denser sampling would close
  that. Not worth the cost until a yard shows it.
- **Grouping is greedy, in zone order.** A zone joins the first group *every* member of
  which it is compatible with. That is deliberate — the tier test is a tolerance, not an
  equivalence, so a chain could otherwise drift well past 10% end to end — but it means
  the grouping is order-dependent when three-plus zones could pair up several ways. It is
  deterministic, just not "optimal".
- **The wire figure is an estimate.** It uses the nearest ring vertex as the valve point;
  `electrical.ts` uses the nearest *head* or the drip source cell, which is that point
  give or take a lattice step. The rationale says `~N m` for exactly this reason.
- **`merges` recomputes on every zone/yard change.** It is O(zones² × plots² × vertices)
  on a handful of zones — trivial here, and it should stay in mind if a yard ever grows a
  hundred plots.
- No UI surfaces the suggestions yet; that is the follow-up the ticket scopes out.
