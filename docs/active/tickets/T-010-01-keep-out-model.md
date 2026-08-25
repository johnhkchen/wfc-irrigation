---
id: T-010-01
story: S-010
title: keep-out-model
type: task
status: done
priority: high
phase: done
depends_on: []
---

## Context

Routing needs a user-controllable "never trench here" constraint, distinct
from what a plot *is*: a paving slab might be sleeved someday, a deck never.
Today impassability is inferred from kind (structure/paving); make it an
explicit, ownable flag so a patio section can be forbidden while open ground
stays fair game.

Read first: `src/lib/irrigation/types.ts` (Plot), `wfc.ts` `buildDripInput`
passability, `validateNetwork`, the three ingest modules, `sample-yard.ts`.

## Acceptance Criteria

- `Plot` gains `keepOut?: boolean`. Effective passability rule, exported as
  one function `isDiggable(p: Vec2, yard): boolean` used EVERYWHERE a mask is
  built: false when inside a `structure` plot, a `keepOut` plot of any kind,
  or a standalone keep-out area; `paving` without the flag stays un-diggable
  by default (current behavior) but the single function is now the only place
  that decides.
- `Yard` gains `keepOuts?: Ring[]` — drawable areas that belong to no plot.
- `buildDripInput` (and every other mask builder) routes passability through
  `isDiggable`. `validateNetwork` rejects any pipe cell on un-diggable
  ground (extend its checks; tests must show a tampered network failing).
- All three ingest formats accept the flag (SVG `data-keep-out`, GeoJSON
  `properties.keepOut`, canonical-plan `attributes`), tests updated.
- Sample yard unchanged in behavior (regression: same solves for seed 1).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
