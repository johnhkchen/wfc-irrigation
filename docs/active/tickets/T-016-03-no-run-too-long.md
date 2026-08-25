---
id: T-016-03
story: S-016
title: no-run-too-long
type: task
status: done
priority: high
phase: done
depends_on: [T-016-02]
---

## Context

Today a hydraulically failing layout ships with a red audit row. A
technician doesn't hand over a failing plan — they fix it: re-feed the run,
fatten the pipe, or split the zone. Close the loop: route, audit, remediate,
repeat; ship only what passes, or refuse with a note that says what the
yard actually needs.

Read first: `hydraulic-audit.ts` (violation kinds), `plan.ts` (`buildPlan`
orchestration), `laterals.ts` (`LATERAL_MAX_RUN_M`, pipe classes),
`stations.ts` (zone/station split), T-016-02's `worstPathLossKPa`.

## Acceptance Criteria

- **Remediation ladder** in `buildPlan`, applied per failing network in
  order, re-auditing after each rung (each attempt recorded in `notes`):
  1. Re-feed: re-run T-016-02's feed-point choice with the failing device's
     path weighted.
  2. Upsize: promote the trunk spine one pipe class (the classes and their
     friction curves exist in `components.ts`) — BOM reflects it.
  3. Split: divide the zone's network at its hydraulic midpoint into two
     stations (a second portal, the justification T-016-01 reserved) —
     station count, program packing (T-003-03), and electrical (T-003-04)
     all recompute.
- **Refusal with a usable note**: if the ladder exhausts, the zone ships
  unwatered with a plain-English note naming the constraint and the fix
  the plan can't make itself ("this zone needs a second supply line from
  the tap — the run is 84 m and 19 mm pipe can't hold 20% at that flow").
  Never a shipped network that fails the audit.
- **Hard rail in routing**: paths whose cumulative worst-case loss at
  routing-time flow already exceeds the zone's whole budget are pruned in
  the router itself (same mechanism family as `maxBands`), so the ladder
  starts from plausible trees, not fantasies.
- Tests: a constructed long-skinny zone triggers rung 1 and passes; a
  constructed higher-flow variant reaches rung 2 (BOM shows the upsized
  class); a constructed extreme reaches rung 3 (two stations, both green)
  and a truly impossible one refuses with the note. Hilly + madrona +
  crescent yards: every shipped station audit-green, zero refusals.
- Determinism; `validateNetwork` green; the T-016-01 portal-count test
  updated to accept the rung-3 justification note.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
