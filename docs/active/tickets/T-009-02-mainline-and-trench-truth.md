---
id: T-009-02
story: S-009
title: mainline-and-trench-truth
type: task
status: done
priority: high
phase: done
depends_on: [T-009-01, T-003-04, T-004-02]
---

## Context

With laterals routed, the rest of the supply story must follow the same
trenches instead of straight-line fictions: a mainline from tap to manifold,
valve takeoffs, wire that runs where the pipe runs, pressure walked along the
real paths, and pipe priced per station in the BOM.

Read first: `laterals.ts`, `electrical.ts` (wire currently straight-line),
`hydraulic-audit.ts`, `bom.ts`, `program.ts` station flows.

## Acceptance Criteria

- Manifold model: valves sit in (up to two) valve boxes placed on diggable
  ground near the tap; mainline = class `mainline` (25 mm PVC, buried) from
  tap → backflow → manifold, routed with the same solver (single must-reach).
- `electrical.ts` wire lengths change from `|poc−valve| + 2 m` to the routed
  trench path length + 2 m slack; 18 AWG limit check unchanged; tests updated
  to assert wire == trench length (not crow-flies).
- `hydraulic-audit.ts` walks sprinkler laterals: from the hydraulically
  farthest head back to the valve, accumulating flow per segment, Hazen-
  Williams (C=140) + elevation (9.8 kPa/m); violations when a segment exceeds
  its class flow cap or worst-head pressure < 207 kPa (30 psi spray).
- BOM: lateral-19mm and mainline meters per station, trench meters total
  (shared-trench meters counted once, noted "pipe and wire share the trench").
- Sample yard end-to-end test: all stations pass the audit or produce named
  violations; BOM pipe meters within 10% of summed network lengths.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
