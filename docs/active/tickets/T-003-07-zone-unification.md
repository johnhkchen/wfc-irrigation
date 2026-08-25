---
id: T-003-07
story: S-003
title: zone-unification
type: task
status: done
priority: medium
phase: done
depends_on: [T-003-02]
---

## Context

Neighboring zones with the same method and the same watering tier are usually
one valve group split by accident — more valves, more wire, more pipe, and a
patchwork schedule. The planner should notice and suggest uniting them.
(Splitting for capacity stays the stations layer's job — a united zone still
becomes several stations when the tap demands it.)

Read first: `src/lib/irrigation/stations.ts`, `types.ts` (Hydrozone),
`catalog.ts` targets, `src/lib/planner.svelte.ts` zone methods.

## Acceptance Criteria

- New `src/lib/irrigation/unify.ts` exporting
  `suggestZoneMerges(zones, yard): MergeSuggestion[]` where a suggestion names
  two (or more) zones that: share a `method`; have equal
  area-weighted `targetMmPerWeek` (within 10%); and are **adjacent** — some
  plot of one lies within 2 m of some plot of the other (`distToRing`-based,
  state the threshold in a named constant).
- Each suggestion carries plain-voice rationale and the savings:
  `"Front lawn and back lawn want the same water — one valve group saves a
  valve, a solenoid, and ~N m of wire."` (wire estimate from the electrical
  module's routing).
- Zones flagged `lowWater` (dry-down natives) never merge with steady-moisture
  zones even when tiers match numerically.
- `planner.svelte.ts` gains `applyMerge(suggestion)` — merged zone keeps the
  first zone's id/color (categorical palette rule: colors follow the entity,
  never repainted), union of plotIds, the longer regimen; layouts rebuild.
- Tests: a constructed yard with two adjacent same-tier lawn zones yields
  exactly one suggestion; different methods or lowWater mismatch yield none;
  applying a merge preserves total plot coverage and passes existing zone
  invariants. UI wiring beyond the planner method is out of scope.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
