---
id: T-010-03
story: S-010
title: showcase-yard
type: task
status: done
priority: medium
phase: done
depends_on: [T-010-01, T-009-01]
---

## Context

The sample yard is deliberately tame. Build a second demo residence that
challenges every system at once: complex footprint, keep-outs the routers must
navigate around, terrain, and split planting areas — the property a human
would dread laying out by hand.

Read first: `fixtures/sample-yard.ts`, `fixtures/hilly-yard.ts` (terrain
pattern), `types.ts`, `isDiggable`.

## Acceptance Criteria

- `src/lib/irrigation/fixtures/madrona-yard.ts`: a 36 × 24 m property named
  "Madrona house" with: an L-shaped house; an attached **wrap-around deck
  flagged `keepOut`** hugging two house sides; a detached studio in a back
  corner; a curved flagstone path (polyline-derived paving) splitting the
  back garden; three lawn pieces (one courtyard lawn enclosed on three
  sides); two beds (one raised); five tree wells, two inside lawn areas;
  gentle terrain (1.8 m fall toward the back) via the Terrain type; tap on
  the house's side wall. All rings hand-authored in meters, y-down, valid
  (no self-intersections — assert with ringArea > 0 in tests).
- Default zones + regimens defined (`madronaZones`) so the fixture solves out
  of the box: all sprinkler stations route around the deck and path, drip
  reaches both beds and all wells — asserted end-to-end with validateNetwork
  green per network (test timeout 120_000).
- A yard picker in the UI header ("The yard: Sample · Madrona") swapping
  fixtures through the planner's existing setYard path.
- Plain-voice fixture doc comment describing the property like a listing
  ("a deck you can't dig, a courtyard the pipes must sneak into").
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
