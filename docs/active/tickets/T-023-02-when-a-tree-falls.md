---
id: T-023-02
story: S-023
title: when-a-tree-falls
type: task
status: done
priority: high
phase: done
depends_on: [T-023-01]
---

## Context

Optimal-but-fragile is not a plan a technician signs. Repairs concentrate
where trees are (roots crush pipe; fallen trees land near their trunks),
succeed when the pipe is findable and there is room to work, and stay
small when a break kills one zone instead of the yard. Make those three
things costs and reports, not hopes.

Read first: tree plots / tree wells in fixtures + `types.ts`, the T-022-01
laying-context costs, `freespace.ts` corridor discounts (edge-following),
`materialize.ts` junction placement, `audit.ts` report shape, the BOM
notes machinery.

## Acceptance Criteria

- **Risk ground**: trees project a risk disk — exported
  `TREE_RISK_RADIUS_FACTOR = 2` × the well/canopy radius (comment: root
  plate and likely fall-impact zone). Pressurized-pipe meters inside risk
  disks cost an exported `RISK_COST_FACTOR = 1.6` multiplier on their
  laying cost, so the mainline detours when a detour is cheap and pays
  knowingly when it is not (the choice lands in notes either way). Drip
  tubing is exempt (surface-laid, trivial to mend) — document why.
- **Room to work**: no two junctions (tee/cross/valve tap-in) within an
  exported `MIN_JUNCTION_SPACING_M = 0.6` on the same network — a repair
  coupling needs a shovel's width; enforced in refine/materialize with a
  validator-family check, existing fixtures re-solve to comply.
- **Findability report**: per network, the fraction of taut meters lying
  within one trench width of a feature edge (path, bed, wall — the
  T-019-01 offset corridors); plan-level note in installer words ("the
  mainline follows the walkpath at 0.4 m for 78% of its run"). Assert the
  crescent mainline ≥ 60%; no hard rule elsewhere — it is a report.
- **Blast radius**: export `blastRadius(plan)`: for every pipe segment,
  which stations/zones stop watering if it breaks. Derived truths,
  asserted: any lateral segment kills at most its own zone; the
  tap-to-first-branch mainline meters kill everything (name them "the
  critical meters" in the audit report with their length — shorter is
  better and T-022-02's remote stations already shorten them); the audit
  panel gains one plain-English line per plan ("a break in the first 4.2 m
  takes the whole yard down; past the first valve box, one zone at
  most").
- Sample + madrona teeth: mainline routes around (not under) at least one
  tree risk disk it previously crossed, with the detour's cost delta in
  notes; junction-spacing check green on all fixtures; total plan install
  cost within 8% of the pre-risk control (pragmatism must stay cheap —
  if it exceeds, the note explains which rule spent it).
- Determinism; validators and audits green everywhere.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
