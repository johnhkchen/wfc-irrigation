---
id: T-016-02
story: S-016
title: feed-the-middle
type: task
status: done
priority: high
phase: done
depends_on: [T-016-01]
---

## Context

An end-fed run of k heads pushes full flow down its whole length; the last
head sees every meter of friction. The plumber's move is a **T into the
middle**: each side carries ~half the heads over ~half the length, and since
loss ≈ flow^1.852 × length (`frictionLossKPa`), worst-path variation drops
roughly four-fold — one added tee, hugely earned. `installerScore` prices
every tee at 8 and can't see the earning side; pressure must enter the
objective.

Read first: `hydraulic-audit.ts` (`frictionLossKPa`,
`ZONE_VARIATION_FRACTION`, the worst-path walk), `laterals.ts`
(`stationFlowLpm`, feed/valve attachment), `wfc.ts` `installerScore`.

## Acceptance Criteria

- Export `worstPathLossKPa(net, flows): number` (module of implementer's
  choice beside the audit): friction loss from the network's source to its
  hydraulically worst device, using each segment's actual carried flow
  (already derivable from the tree + per-device flows).
- **Feed-point choice**: when attaching a zone's internal network to its
  portal/valve, evaluate candidate feed points (at minimum: each cell of the
  network's trunk spine) and choose the one minimizing `worstPathLossKPa` —
  the middle of a long run beats its end. Deterministic tie-break.
- **Pressure in the objective**: `installerScore` gains a term —
  `PRESSURE_PENALTY` (exported, suggest 1.5) × the kPa by which the
  network's worst-path spread exceeds `ZONE_VARIATION_FRACTION` × its
  device average, and 0 when inside the band. A tee that pays for itself in
  pressure now wins on score; gratuitous tees still lose.
- Test with teeth (constructed fixture): a straight 8-head lateral, source
  beside one end — the chosen layout tees into the run's interior, worst
  path loss ≤ 0.5× the end-fed control's (same geometry, feed forced to
  the end), tee count exactly one higher.
- Sample yard: every station's pressure spread lands inside the 20% band
  (assert via the audit, per station); total `installerScore` per network ≤
  control except where the pressure term justifies the change (note the
  trade in `notes`: "tee added at mid-run: spread 41 kPa → 12 kPa").
- Determinism per seed; `validateNetwork` green; existing pinned tests
  repointed only where feeds moved — note criteria disputes per the Lisa
  flow.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
