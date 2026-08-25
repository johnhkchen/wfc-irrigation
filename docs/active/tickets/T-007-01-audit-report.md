---
id: T-007-01
story: S-007
title: audit-report
type: task
status: done
priority: low
phase: done
depends_on: [T-003-02]
---

## Context

The CLIA move: grade the system the way a professional auditor walks it —
station by station, finding by finding — and say what to fix in plain words.
All the raw material exists: `analyze` computes DU_LQ and per-cell depth,
heads carry arcs and flows, T-003-02 gave the plan its station structure.
This ticket folds them into a findings list plus a readable report.

Read first: `src/lib/irrigation/analysis.ts` (`ZoneStats.duLq`, rasters,
`sprinklerRateAt`), `src/lib/irrigation/types.ts` (`SprinklerHead` arc
fields, `PlotKind` — structure/paving are the non-plantable kinds),
the station model produced by T-003-02 (read that ticket in
`docs/active/tickets/` and the module it created — findings are keyed to its
stations), and irrigation-numbers.md § Scheduling & audit (DU_LQ, RTM) and
§ Hydraulics (20% variation rule).

## Acceptance Criteria

- New file `src/lib/irrigation/audit.ts`, pure framework-free TS (no DOM, no
  Svelte, no `Math.random`), exporting:
  - `AuditFindingKind`: `'low-uniformity' | 'overspray' | 'unmatched-precip'
    | 'over-capacity'`.
  - `AuditFinding`: `{ stationId: string; kind: AuditFindingKind;
    message: string; data: Record<string, number> }` — `data` carries the
    numbers behind the sentence (e.g. `{ duLq, rtm }`).
  - `auditPlan(plan: IrrigationPlan, /* + the T-003-02 station structure */)
    → AuditFinding[]` and `renderAuditReport(findings) → string` (markdown).
- The four findings, thresholds as exported named constants with JSDoc
  sources:
  - **Low uniformity**: any station whose DU_LQ < 0.70 (the "good for
    sprinklers" floor already documented on `ZoneStats.duLq`). The finding
    computes the run-time multiplier **RTM = 1 / (0.4 + 0.6 × DU_LQ)**
    (irrigation-numbers.md § Scheduling & audit; DU 0.70 → ×1.22) and the
    message suggests it plainly ("run about a fifth longer to cover the dry
    patches").
  - **Overspray**: any head whose watered arc lands on non-plantable ground
    (`structure` / `paving` plots) over more than **10%** of its thrown arc
    area (sample the arc sector at ≤ 0.25 m steps; a cell is overspray when
    its center sits in a non-plantable plot). Message names the head and a
    concrete nudge ("Station 3 waters the driveway a little — swivel the
    corner head 10° south.").
  - **Unmatched precipitation**: a station mixing head radii whose per-head
    precipitation rates disagree — flow per thrown area, `flowLpm /
    (π·radiusM²·arcDeg/360)` — with spread `(max − min) / mean` beyond
    **20%** (the ≤ 20% variation rule, irrigation-numbers.md § Hydraulics).
  - **Over capacity**: station's summed `flowLpm` exceeds `yard.supplyLpm`.
- `renderAuditReport`: a markdown string with one section per station and one
  line per finding, in plain kitchen-table voice — "waters the driveway",
  "these heads rain at different speeds", never "DU_LQ" or "precipitation
  spread" in the prose (numbers may appear in parentheses). Stations with no
  findings get a clean-bill line.
- Deterministic; findings ordered by station then kind.
- `audit.test.ts` (vitest server project):
  - Four constructed layouts, each engineered to trigger exactly one finding
    kind exactly once (assert both kind and count).
  - A clean constructed layout → `[]`.
  - RTM math spot-check: DU_LQ 0.70 → RTM within ±0.01 of 1.22.
  - `renderAuditReport` output contains every finding's message; clean plan
    renders the clean-bill line.
  - ≥ 10 assertions total.
- `pnpm vitest --project=server --run` fully green; `pnpm exec svelte-kit sync
  && pnpm exec tsc --noEmit` introduces no new errors; prettier-formatted (tabs).
- No new npm dependencies. No changes to existing files except (optionally)
  re-exports from `src/lib/index.ts`.
