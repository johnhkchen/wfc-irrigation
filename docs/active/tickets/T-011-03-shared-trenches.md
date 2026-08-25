---
id: T-011-03
story: S-011
title: shared-trenches
type: task
status: done
priority: medium
phase: done
depends_on: [T-011-02, T-009-02]
---

## Context

Networks are routed one at a time as strangers: station 2's lateral digs its
own corridor a cell away from station 1's. Real installs share trenches —
pipe beside pipe, wire beside both. Route the yard's networks in sequence
and let each later network prefer ground the earlier ones already opened.

Read first: `laterals.ts` (`routeLaterals` ordering), the mainline routing
from T-009-02, `electrical.ts` wire paths, `bom.ts` trench accounting.

## Acceptance Criteria

- Routing order: mainline first, then stations by descending flow, then drip
  zones; each solve's `perCellWeight` gets a ×2.5 boost (exported constant,
  composed with trunk bias and slope shaping) on cells within one cell of any
  already-routed network's cells.
- Trench accounting in the BOM becomes truthful: a cell occupied by 2+
  networks (or pipe + wire) counts its trench meters ONCE, with the sharing
  named ("34 m of trench shared by station 1, station 2, and the drip line").
- Sample-yard test: total trench meters with sharing enabled is at least 15%
  lower than the same yard routed with the boost disabled (same seeds — the
  control run is part of the test); every network still `validateNetwork`
  green; the hydraulic audit still passes per T-009-02's criteria.
- Madrona-yard smoke: routes; trench sharing visible in notes.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
