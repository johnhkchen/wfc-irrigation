---
id: T-018-01
story: S-018
title: paint-before-planning
type: task
status: done
priority: high
phase: done
depends_on: [T-017-01]
---

## Context

Mounting the page runs the full `buildPlan` synchronously before first
render — the user stares at nothing while every zone solves. Paint first:
ground, chrome, busy chip. Then hydrate the plan in stages, yielding at the
span boundaries T-017-01 created so the main thread breathes between
stages.

Read first: `+page.svelte` / `+page.ts` (mount path), `planner.svelte.ts`
(recompute), `PlanView.svelte` layer rendering, the busy chip from S-012,
`profile.ts` span placement in `plan.ts`.

## Acceptance Criteria

- First paint carries: yard ground (plots, keep-out hatching, house/drive),
  full chrome (toolbar, layer chips, zone list skeleton), and the busy chip
  ("Planning the pipes…" — plain English, icon + word). NO plan layers yet.
  This must not wait on any solver: assert by making the initial render
  path free of `buildPlan` calls (unit-level), and by a Playwright test
  that sees the ground SVG and busy chip while the plan is still absent.
- Staged hydration: the orchestrator (UI side — the engine stays sync and
  pure) runs `buildPlan` stages chunked, yielding to the event loop between
  zones/stages (the span seams), committing layers to the planner state as
  they land: heads appear, then pipes, then heatmap/analysis, then biome
  suggestions. Each commit is a consistent snapshot — no half-routed zone
  ever renders.
- Interactivity during hydration: layer chips, pan/zoom, and the zone list
  respond while later stages are still computing (Playwright: toggle a
  chip mid-hydration and observe the response before the heatmap arrives).
  Recompute (tap move, keep-out edit) uses the same staged path with the
  busy chip up.
- Determinism unchanged: the staged plan equals the one-shot plan
  byte-for-byte for the same yard + seeds (server-side test comparing the
  chunked orchestrator's final state to `buildPlan`'s).
- No perceptible regression in total time: staged total ≤ 1.15× one-shot
  on the sample yard (measured in the Playwright run, generous by design).
- `pnpm check` and `pnpm build` introduce no new errors; prettier-formatted
  (tabs). No new npm dependencies. Use the svelte MCP tools if available.
