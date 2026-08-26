---
id: T-026-04
story: S-026
title: count-the-bearings
type: task
status: done
priority: medium
phase: done
depends_on: [T-026-03]
---

## Context

Passes are priced per setup (T-024-01) but bearings are free: six passes
on six bearings cost the same as six on two, and John's hand plans say
they should not — every new bearing FAMILY is a re-sight and one more
thing to hold in your head on dig day. This is a real installer cost, so
it may buy meters the way pass setups do; it is not an alignment
preference (the minimally-spanning rule stands — see the `GRAIN_WEIGHT`
comment for the failure mode to avoid: no length multipliers).

Read first: passes.ts (`digPasses`, `PASS_BEARING_TOLERANCE_DEG` — reuse
the same ±10° so "one bearing family" and "one pass" agree about angles),
wfc.ts `pricedScore`/`PriceList`/`scoreTerms`, the T-024-01 tests (the
pass-pricing pattern to mirror), grain.ts `principalBearingDeg` (fold
bearings mod 180 — a pull and its reverse are one family).

## Acceptance Criteria

- Exported `bearingFamilies(passes, toleranceDeg)` in passes.ts: the
  passes' chord bearings folded mod 180 and greedily clustered within
  ±`PASS_BEARING_TOLERANCE_DEG`, deterministically (sort, then sweep).
  Unit-tested on constructed pass lists, including the wrap at 0/180.
- `PriceList` gains `bearingFamily`; `INSTALLER_PRICES` charges an
  exported `BEARING_FAMILY_COST = 3` for every family past the first two
  (the first two are the orthogonal pair every yard gets for free);
  `SURVEYOR_PRICES` charges 0. Charged only where a yard is in hand, like
  the pass terms, and named by `scoreTerms` when nonzero.
- Calibration is proven, not asserted: a test builds the sample yard and
  shows each lateral's shipped layout uses ≤ 3 bearing families; a second
  constructed fixture shows the charge breaking a genuine near-tie toward
  fewer families WITHOUT flipping any comparison where the many-bearing
  layout is more than one `TEE_COST` cheaper — the term nudges, it never
  overrules real hardware.
- The dig-day report (T-024-01 lines) says the family count per island in
  plain words: "every cut on two bearings".
- Existing pinned scores re-pointed only where the new term moves them,
  each with the one-line why.
- Determinism per seed; standard verification: `pnpm vitest
  --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm
  exec tsc --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
