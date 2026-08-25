---
id: T-017-01
story: S-017
title: spans-in-the-engine
type: task
status: done
priority: high
phase: done
depends_on: [T-016-04]
---

## Context

The pipeline's cost is a rumor. Thread spans through it — without breaking
the engine's purity: no `performance.now` or `Date` reads inside
`src/lib/irrigation/`; time arrives as an injected interface and the
default is a shared no-op.

Read first: `plan.ts` (`buildPlan` and every stage it calls), the S-016
remediation ladder's loop, `types.ts` extension conventions.

## Acceptance Criteria

- New module `profile.ts` (pure) exporting:
  - `interface Profiler { start(name: string): () => void }` (returned
    thunk ends the span; nesting from call order),
  - `NOOP_PROFILER` (shared frozen instance),
  - `makeProfiler(now: () => number)` collecting a span tree,
  - `interface SpanNode { name, totalMs, selfMs, children }`,
  - `report(root): ProfileReport` where the report includes `longestPath`:
    the root-to-leaf chain with the greatest cumulative `totalMs`, as
    names + ms.
- `buildPlan` (and the orchestration layer only — pure solvers don't read
  time, they get WRAPPED) takes an optional `profiler` defaulting to
  `NOOP_PROFILER`. Spans cover at minimum: per-zone head layout, per-zone
  routing (named per zone: "route: fence bed"), the taut pass, hydraulic
  audit, each remediation rung, materialize, BOM, analysis grid, biome
  inference. Span names are plain English, stable, and unique per zone.
- Purity holds: grep-level test asserting no `performance`/`Date` token in
  `src/lib/irrigation/` outside `profile.ts`'s doc comments; determinism
  test: `buildPlan` output with `NOOP_PROFILER` is byte-for-byte identical
  to output with a counting fake clock (profiling never changes the plan).
- Unit tests with a fake clock (`let t = 0; () => t += 7`): span tree nests
  correctly, `selfMs` + children == `totalMs`, `longestPath` picks the
  known chain; empty-profiler overhead path allocates nothing per span
  (the no-op returns one shared thunk).
- `#lib` re-exports the profiler surface.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
