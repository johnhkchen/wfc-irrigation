---
id: T-025-03
story: S-025
title: the-greenhouse-lots
type: task
status: done
priority: high
phase: done
depends_on: [T-025-02]
---

## Context

The showcase that proves the island machinery: an old greenhouse plot
converted to housing — slab paths and unit pads carving the dirt into
pockets, a bib here and there, every service tier on display in one
render.

Read first: `fixtures/crescent-yard.ts` (fixture + smoke-test pattern),
T-025-01 islands, T-025-02 hose zones, the showcase picker registration.

## Acceptance Criteria

- New fixture `fixtures/greenhouse-lots.ts`, `greenhouseLots(): Yard`
  (~32×20 m): two housing unit pads and a web of concrete slab paths
  (no-dig, `kind` hardscape) partitioning the dirt into FIVE pockets:
  - **A, large** (~60 m²): own bib; earns a full piped drip + spray
    system (its own kit, stations, audit).
  - **B, medium** (~25 m²): own bib; piped drip only — with a trident or
    strips layout, whichever the score picks.
  - **C, small** (~6 m²): no bib, but within 7.6 m walkable of B's bib →
    hose zone.
  - **D, planter-scale** (~3 m²): own bib; the smallness rule should
    choose the hose-kit tier over trenching.
  - **E, stranded** (~10 m²): no bib, beyond hose reach of every bib →
    refused, with the note naming the nearest bib and distance.
  - Pockets planted plainly (veg rows in A and B — the greenhouse
    heritage — herbs in C, a fruit tree in E so the refusal stings).
- Smoke tests assert each pocket's outcome BY TIER (A piped+audited, B
  piped, C hose, D hose-by-choice with arithmetic, E refused), every
  shipped island independently validator- and audit-green, zero
  cross-island pipe or wire, and the plan's zones list grouping by bib
  ("east bib — 2 zones · west bib — hose zone").
- Showcase picker lists "The greenhouse lots"; default view renders all
  five pockets with no overlapping labels (S-012 rules hold at this
  density).
- The work-session summary (T-024-01) and blast radius (T-023-02) report
  per island — five small dig days, not one imaginary big one.
- Determinism; standard verification: `pnpm vitest --project=server
  --run` fully green; `pnpm exec svelte-kit sync && pnpm exec tsc
  --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
