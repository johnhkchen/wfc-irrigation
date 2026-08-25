---
id: T-011-01
story: S-011
title: steiner-baseline
type: task
status: done
priority: high
phase: done
depends_on: [T-009-01]
---

## Context

"Efficient" needs a number before it can be enforced. Build the deterministic
comparison router the prototype was always meant to have: the classic cheap
Steiner-tree heuristic on the routing grid — grow a tree from the source by
repeatedly connecting the nearest unconnected terminal via BFS shortest path
*to the existing tree* (path costs biased 0.9 for cells adjacent to the tree,
so trunks emerge). Same inputs, same outputs, same validator as the WFC
solver — just deterministic and greedy.

Read first: `wfc.ts` (`DripInput`, `DripNetwork`, `validateNetwork`,
`scoreNetwork`), `laterals.ts`.

## Acceptance Criteria

- New `src/lib/irrigation/steiner.ts` exporting
  `routeSteiner(input: DripInput): DripNetwork | null` — consumes the same
  `DripInput` (passability, source, emitters/terminals, maxBands honored:
  return null when a terminal's tree-path exceeds the band budget) and emits
  a `DripNetwork` whose bands are tree depths, `validateNetwork` green.
- Deterministic: no rng at all; identical output across runs (test: deep
  equality of two invocations).
- Benchmark helper `compareRouters(input): { steiner, wfc, ratio }` where
  ratio = wfc.tubingM / steiner.tubingM; a table of ratios for the sample
  yard's drip zones and all sprinkler stations is asserted logged in tests
  (numbers visible in test output, not hidden).
- Tests: corridor and blocked-grid cases match the WFC suite's fixtures;
  Steiner tubing ≤ WFC tubing on every sample-yard network (it's the bound);
  all terminals reached; keep-outs respected via the shared passability.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
