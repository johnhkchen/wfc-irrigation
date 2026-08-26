---
id: T-022-02
story: S-022
title: tap-in-where-it-pays
type: task
status: done
priority: high
phase: done
depends_on: [T-022-01]
---

## Context

With meters priced honestly (T-022-01), the remote-station decision is
arithmetic: for each drip zone, tee into the pressurized mainline near the
zone (spend `TEE_IN_ASSEMBLY`, put the valve box + filter/reducer kit
there, run drip short) or keep the headworks manifold origin (no new
assembly, run drip long). Today only the second exists — hence the render's
long diagonal 19 mm run from the tap that shadows the mainline and appears
to rejoin it.

Read first: the mainline route + portal machinery (T-009-02, T-016-01),
`components.ts` control-zone kits + `CONTROL_ZONE_KITS`, T-016-04
`validatePressureDomains`, `electrical.ts` (wire runs, the 18 AWG length
limit from docs/knowledge/irrigation-numbers.md), `stations.ts`, the
headworks dock UI (T-012-02).

## Acceptance Criteria

- **Origin choice per drip zone**: candidates = the headworks manifold
  plus tap-in points sampled along the mainline's taut polyline (every
  ≤ 2 m, diggable, outside keep-outs). Each candidate costed with
  T-022-01 pricing: (tee-in assembly if remote) + downstream supply
  install by laying context + wire cost to the valve; hydraulically
  checked (pressurized to the kit, audit green downstream). The cheapest
  valid candidate wins; the choice and its arithmetic land in the
  network's notes ("teed the mainline at 14.2 m: 61 vs 88
  meter-equivalents from the headworks").
- **Remote stations are real stations**: valve box + kit glyphs render at
  the tap-in (existing glyph set), the headworks dock lists remote boxes
  under their own line, station diagrams and program packing (T-003-03/05)
  treat them identically, and the solenoid wire routes along existing
  trenches (T-011-03 sharing) with total run within the 18 AWG limit the
  knowledge doc states — over-limit candidates are invalid, and if ALL
  remote candidates are invalid the zone falls back to headworks with a
  note.
- **The pathology outlawed**: a zone's supply meets the mainline at
  exactly one point (its tap-in or the headworks — T-016-01's portal
  count already guards the zone boundary; this adds the mainline-contact
  test), and no zone supply segment runs parallel to the mainline within
  1 m for more than 3 m (taut-geometry test on every fixture; trench-
  sharing wire is exempt).
- Sample-yard teeth: the back/fence bed zone chooses a mainline tap-in
  (assert remote, and total plan install cost strictly below the all-
  headworks control, same seeds); front-lawn spray stations are unchanged
  (they were never drip). `validatePressureDomains` green everywhere —
  still exactly one step-down per path, now sometimes mid-yard.
- Determinism; all fixtures validator- and audit-green; madrona + crescent
  smoke: at least one remote station appears where beds sit far from the
  tap (note if none does, with the arithmetic).
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
