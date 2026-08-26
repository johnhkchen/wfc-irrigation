---
id: T-025-01
story: S-025
title: many-taps
type: task
status: done
priority: high
phase: done
depends_on: [T-024-02]
---

## Context

`Yard` knows one tap. Concrete-partitioned lots have several — a bib per
pocket of dirt — and pipe cannot cross the concrete between them. Model
sources as plural, partition diggable ground into islands, and plan each
island as its own independent system.

Read first: `types.ts` (Yard/tap surface — extend deliberately),
`keep-out.ts` (`diggableMask` — islands are its connected components),
`plan.ts` orchestration, T-016-04 kits, `electrical.ts` (wire is trenched
too — it cannot cross concrete either), `stations.ts`/`program.ts`.

## Acceptance Criteria

- `types.ts`: `Yard.taps: Tap[]` with `Tap = { at: Vec2; kind: 'main-tap'
  | 'hose-bib'; flowLpm: number; pressureKPa: number }`; existing
  single-tap yards migrate (their tap = `taps[0]`, kind main-tap) with a
  back-compat accessor so untouched fixtures stay byte-for-byte.
- Export `islands(grid, yard)`: connected components (4-neighbor) of the
  diggable mask, plus each zone's and each tap's island id; a zone
  spanning two islands splits per island portion (each portion its own
  plan-level zone entry, named plainly: "Herb bed — west patch").
- `buildPlan` plans PER ISLAND: zones are served only by taps on their
  island (cross-island supply impossible by construction, asserted); each
  island with drip gets its own step-down kit at its bib (T-016-04 holds
  per island); stations/program pack per controller, and an island out of
  wire-reach of the main controller gets a battery hose-end timer instead
  (add the device to `components.ts` with a real spec; the note says
  why: "wire can't cross the slab").
- An island with zones but NO tap refuses with a plain note naming the
  nearest tap and the straight-line distance ("no water on this patch —
  nearest bib is 9 m away across the slab"); the analysis shows it
  unwatered rather than pretending.
- Tests: a constructed two-island yard ships two fully independent
  systems, each validator-, pressure-domain-, and audit-green ALONE;
  blast-radius (T-023-02) reports per island; all existing single-tap
  fixtures byte-for-byte unchanged (regression gate).
- Standard verification: `pnpm vitest --project=server --run` fully
  green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new
  errors; prettier-formatted (tabs). No new npm dependencies.
