---
id: T-018-02
story: S-018
title: solve-off-the-thread
type: task
status: done
priority: medium
phase: done
depends_on: [T-018-01, T-017-02]
---

## Context

Chunking keeps the page breathing; a worker makes it unstoppable. The
engine is pure framework-free TS over plain-data types — exactly what
`Worker` + `postMessage` wants. Move solving off the main thread, keep the
sync path for tests, and turn the profiler into a regression gate.

Read first: the T-018-01 staged orchestrator, `types.ts` (everything
crossing the boundary must survive structured clone — no functions, no
class instances), `vite.config.ts` (worker bundling is built into Vite:
`new Worker(new URL('./plan.worker.ts', import.meta.url), { type:
'module' })` — still no new dependencies), the `pnpm profile` script
(T-017-02).

## Acceptance Criteria

- `plan.worker.ts`: receives {yard, seeds, options}, runs the staged
  pipeline, posts each stage's snapshot back (same stage grain as
  T-018-01); the planner consumes worker messages through the SAME staged
  commit path, so worker vs sync is invisible above the orchestrator.
  Feature-detect: no `Worker` (vitest server, SSR) → the T-018-01 sync
  staged path. One implementation of stage logic — the worker wraps it,
  never forks it.
- Identical results: server-side test runs the message protocol against
  the sync path — final plans byte-for-byte equal, per fixture. Every
  payload crossing the boundary is structured-clone-safe (test:
  `structuredClone(snapshot)` round-trips deep-equal).
- Main-thread guarantee (Playwright, chromium): from navigation through
  full hydration of the sample yard, no main-thread long task exceeds
  120 ms (PerformanceObserver `longtask` buffered entries) — generous so
  CI never flakes, tight enough to catch a solver leaking back onto the
  thread. A worker error falls back to the sync staged path with the plan
  still arriving (test by injecting a throwing worker stub).
- Perf gate: `pnpm profile` gains `--budget`: per fixture, longest-path
  total must stay under a stored budget (`docs/knowledge/perf-budgets.md`,
  generous: 2× the current measured value, values recorded in the ticket's
  completion note); exceeding fails the command; the server suite runs it
  in budget mode for the sample yard only.
- The `?profile` strip (T-017-02) labels which side did the work
  ("solved in a worker" / "solved inline"), icon + word.
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
