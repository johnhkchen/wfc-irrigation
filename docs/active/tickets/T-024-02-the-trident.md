---
id: T-024-02
story: S-024
title: the-trident
type: task
status: done
priority: high
phase: done
depends_on: [T-024-01]
---

## Context

With passes priced (T-024-01), generate the shape crews actually dig and
let it compete: a straight spine from the zone's feed point, straight
branches teeing off at near-uniform intervals, each branch a machine pass
ending in the heads' swing disks. Free-space Steiner still explores; the
trident is a constructed candidate the same way header-and-strips was for
beds — and it should now win open rectangular ground on arithmetic.

Read first: `strips.ts` (the pattern-candidate precedent), the free-space
router + best-of selection, T-016-02 feed-point choice (the spine takes
the center-feed tee where hydraulics says so), T-023-01 swing disks
(`SWING_PIPE_MAX_M`), `grain.ts` (spine bearing = zone grain — the free
tie-break), `digPasses`.

## Acceptance Criteria

- Export `routeTrident(input): DripNetwork | null` (pure, rng-free): spine
  along the zone's principal bearing through the T-016-02 feed point;
  branch lines perpendicular at intervals chosen from the head lattice
  spacing, extended only as far as their last swing-reachable head; every
  head satisfied within `SWING_PIPE_MAX_M` of a branch or the spine;
  prune empty branches; L-shaped zones get one spine per rectangular
  limb, joined once. Null on the router family's usual refusals.
- Selection: trenched lateral networks (and trenched drip supply spines)
  choose best-of {free-space Steiner, trident} by the pass-aware
  `installerScore`; the winner and both scores land in `notes`.
  **Tie-break only** (per the T-021-02 ruling, quoted in the comment):
  within 1% of equal cost prefer the layout with the LOWER tee-spacing
  coefficient of variation, then the standing tie order.
- Teeth: the sample yard's front lawns ship tridents — spine + straight
  parallel branches, tee-spacing coefficient of variation ≤ 0.2, pass
  count ≤ branches + 1 per limb — and the shipped score is ≤ the
  Steiner-only control's (same seeds; if Steiner legitimately wins a
  zone, the test pins that zone's reason from the notes instead). The
  kidney lawn remains free-form (its grain curves; assert the trident
  candidate exists, loses, and the note says by how much).
- Hydraulics intact: center-feed placement on the spine per T-016-02;
  audits green; `validatePressureDomains`, portal count, mainline-contact,
  junction-spacing (T-023-02) all green; determinism per seed.
- Rendering needs nothing new (straight runs + swing curves exist);
  legend copy stays plain ("straight rows off a spine").
- Standard verification: `pnpm vitest --project=server --run` fully
  green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new
  errors; prettier-formatted (tabs). No new npm dependencies.
