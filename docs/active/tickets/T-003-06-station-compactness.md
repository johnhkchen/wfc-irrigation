---
id: T-003-06
story: S-003
title: station-compactness
type: task
status: done
priority: high
phase: done
depends_on: [T-003-02, T-003-03]
---

## Context

Stations exist (T-003-02) but nothing stops a zone's stations from
interleaving into salt-and-pepper clusters, and the program (T-003-03) may
scatter one lawn's stations across the window — the "half the lawn is being
watered" look. A pro splits a lawn into clean contiguous bands and runs them
back-to-back.

Read first: `src/lib/irrigation/stations.ts` + tests, `program.ts` + tests.

## Acceptance Criteria

- `stations.ts`: when a zone splits into k stations, the split happens along
  **straight cut lines perpendicular to the plot's long axis** (the
  longest-edge frame from `heads.ts` conventions), producing k contiguous
  bands with balanced flow (each ≤ capacity, band flows within 25% of each
  other). Heads never interleave: for any two stations of one plot, the
  projections of their head positions onto the long axis must not overlap by
  more than one lattice spacing.
- Compactness assert: every station's heads form a connected graph when linked
  at ≤ 1.5× the layout spacing.
- `program.ts`: stations of the same zone are scheduled **consecutively**
  (their entries form one contiguous run in the timeline, cycle-soak
  interleaving allowed only among that zone's own stations while its soaks
  elapse; other zones' stations may fill soak gaps only when the zone's own
  cannot). The lawn finishes as one event.
- Sample-yard test: front lawn's 3 stations are 3 clean bands (assert the cut
  positions are straight lines within one lattice spacing) and appear
  consecutively in the packed program.
- Determinism preserved (seeded order only).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
