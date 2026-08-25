---
id: T-017-02
story: S-017
title: the-profile-panel
type: task
status: done
priority: medium
phase: done
depends_on: [T-017-01]
---

## Context

Spans exist; give them two readers — a script for the terminal and a
dev-only panel in the app — both leading with the longest path, because
that's the only number that decides what to optimize next.

Read first: `profile.ts` (T-017-01), `planner.svelte.ts` (where recompute
runs), the clay-strip pattern from the headworks dock (T-012-02),
`package.json` scripts.

## Acceptance Criteria

- `pnpm profile`: a script (vitest-runnable node entry or plain tsx-free
  node script — no new dependencies) that runs `buildPlan` with
  `makeProfiler(performance.now)` over every fixture (sample, hilly,
  madrona, crescent), printing per fixture: a span-tree table (name,
  total ms, self ms) and the longest path as one line ("longest: route:
  fence bed 212 ms → taut 48 ms → audit 31 ms"). Exit code 0 always —
  budgets are T-018-02's job.
- In-app: when the URL has `?profile`, the planner passes a real profiler
  into every recompute and a collapsible clay strip below the headworks
  dock ("Where the time went") shows the same tree for the LAST recompute,
  longest path pinned at top, times in ms. Absent the flag: `NOOP_PROFILER`,
  no strip rendered, zero overhead.
- The strip follows house UI rules: clay kit styling, plain-English copy,
  icon + word status, keyboard reachable, and it participates in the
  one-card/dock discipline from S-012 (never overlays the yard).
- Tests: the script runs green in CI as part of the server suite (smoke:
  report non-empty, longest path present, every expected span name seen for
  the sample yard); a component test or svelte-check for the strip.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
