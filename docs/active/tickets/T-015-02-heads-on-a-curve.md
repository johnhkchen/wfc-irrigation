---
id: T-015-02
story: S-015
title: heads-on-a-curve
type: task
status: done
priority: high
phase: done
depends_on: [T-015-01, T-010-04]
---

## Context

`layoutSprinklerZone` places heads on a rectangular lattice fitted to the
zone's frame — on a kidney lawn that strands corners dry and pushes heads
outside the boundary. Curved practice: walk the perimeter placing heads at
equal arc-length spacing (head-to-head measured ALONG the curve), aim each
arc inward, then fill the interior with the existing lattice only where a
lattice still fits.

Read first: `heads.ts` (`layoutSprinklerZone`, the perimeter-first order,
the 72-direction arc aiming), `analysis.ts` DU computation, the audit
thresholds from T-007-01.

## Acceptance Criteria

- Perimeter placement generalizes: heads sit ON the zone boundary at equal
  arc-length steps chosen so consecutive spacing ≤ the snapped nozzle throw
  (head-to-head along the curve), corners of high curvature get a head at
  the apex; interior fill keeps the current lattice, thinned where perimeter
  throws already reach (matched precipitation preserved — flow ∝ r²·arc/360
  as today). Rectangular zones must come out EXACTLY as today: the existing
  lattice tests (sample yard counts, corner/edge/interior split) stay green
  unmodified — that is the regression gate.
- Narrow ground refuses spray: a zone (or lobe) whose inscribed width is
  under 2× the smallest nozzle throw gets flagged `tooNarrowForSpray` in the
  layout result with a note, instead of a row of overspraying heads (the
  crescent bed is drip anyway; this is for future narrow lawns).
- Arc aiming: on the kidney lawn every head's arc stays inside the zone to
  the audit's overspray tolerance; arcs are free degrees (the probing
  already supports it) — no snapping to 90/180/270.
- Crescent-yard tests: kidney lawn DU_LQ meets the same audit bar the
  rectangular lawns are held to; no head lands outside its zone ring; no
  head's throw crosses the firepit's build-around ring by more than the
  audit's overspray tolerance; head count is within ±1 of the theoretical
  arc-length count (perimeter length / spacing).
- Determinism: same yard, same layout, byte-for-byte.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
