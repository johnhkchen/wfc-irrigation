---
id: T-015-01
story: S-015
title: crescent-yard
type: task
status: done
priority: high
phase: done
depends_on: [T-010-03]
---

## Context

Both showcase yards are rectilinear. Build the fixture that stresses curves:
the crescent yard. Everything is polygons already (`Ring = Vec2[]`), so
curves are densely sampled rings — `circleRing` exists; add an arc helper.

Read first: `fixtures/madrona-yard.ts` (the fixture pattern and its smoke
test), `geometry.ts` (`circleRing`), `keep-out.ts`.

## Acceptance Criteria

- Export `arcRing(center, r, startDeg, arcDeg, segments)` and a
  `ribbonRing(centerline: Vec2[], widthM)` helper from `geometry.ts`
  (polygon buffer of a polyline — both ends squared, deterministic).
- New fixture `fixtures/crescent-yard.ts` exporting `crescentYard(): Yard`
  (~30×22 m), containing at least:
  - A house along the top edge with the tap on its east wall.
  - A **curving walkpath**: an S-shaped ribbon (≥ 14 m long, ~1.2 m wide)
    from the front door to the street corner, as a no-dig keep-out.
  - **Three circular tree wells tangent to the house wall** (r 0.8–1.0 m),
    so supply must route around, never through, the tangency gap.
  - A **firepit**: r 0.6 m circle with a 1.5 m build-around keep-out ring
    (annulus), inside a lawn.
  - A **kidney-shaped lawn** (≥ 60 m², concave — a bean, not an oval) and a
    **crescent bed** (drip) hugging the walkpath's outer curve.
  - All rings sampled at ≤ 0.4 m edge length so curves read as curves.
- Fixture smoke test (pattern of `madrona-yard.test.ts`): `buildPlan`
  succeeds; every zone routes or reports why; every network passes
  `validateNetwork`; keep-outs (path, firepit ring) contain zero pipe cells;
  the hydraulic audit runs.
- The showcase picker in the UI lists "The crescent yard" beside the others
  (one-line addition wherever `madrona-yard` is registered; no other UI
  work — later tickets handle curved placement quality).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
