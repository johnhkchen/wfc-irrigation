---
id: T-022-01
story: S-022
title: what-a-meter-costs
type: task
status: done
priority: high
phase: done
depends_on: [T-021-02]
---

## Context

`installerScore` prices tubing meters as if all meters are equal. They are
not: pressurized pipe is trenched (dig every meter), drip poly inside a bed
lies on grade under mulch (minutes of work), and a run crossing lawn or
hardscape must be sleeved and buried (the dearest meter there is). Until
the score knows this, it cannot weigh "tube overland" against "manifold in
the trench" — which is the next ticket's decision.

Read first: `installerScore` and its constants, `bom.ts`, `bends.ts` /
`components.ts` pipe classes + pressure domains (T-016-04), how the taut
polylines know which plot they cross (`pointInRing` sampling), T-011-03
shared-trench accounting.

## Acceptance Criteria

- New exported constants (meters-equivalent of plain tubing-laying, each
  with a one-line installer justification in the comment):
  `DIG_COST_PER_M = 3` (trench, lay, backfill), `SLEEVE_COST_PER_M = 6`
  (trench + conduit + pull), `SURFACE_COST_PER_M = 0.3` (uncoil, staple,
  mulch), `TEE_IN_ASSEMBLY = 25` (cut the main, tee, valve box, kit
  plumbing — the lump T-022-02 will spend).
- **Laying context per segment**, derived from geometry + domain:
  pressurized classes are always `dig`; low-pressure segments are
  `surface` inside bed/planted plots, `sleeve` where they cross lawn,
  paths, or within a cell of hardscape edges, `dig` otherwise. Exported as
  `layingContext(segment, yard)` so score, BOM, and tests share one
  definition.
- `installerScore` prices each taut meter by its context (base meter ×
  context cost); shared-trench meters (T-011-03) charge the dig ONCE with
  the sharing named, as today.
- BOM speaks installer: per network and per plan, "dig 34 m, sleeve 6 m,
  lay 28 m on grade" alongside the existing meters-by-class; totals
  reconcile exactly with the taut polylines (test sums both ways).
- Inert to layouts this ticket: routing/selection still runs on the
  pre-existing score inputs plus the new meter pricing — expect layouts to
  shift only where surface-vs-dig genuinely reorders candidates; every
  fixture stays validator- and audit-green, and any network whose shipped
  shape changes gets a note naming the meter pricing as the cause.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
