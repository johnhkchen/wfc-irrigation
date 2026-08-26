---
id: T-025-02
story: S-025
title: the-hose-zone
type: task
status: done
priority: high
phase: done
depends_on: [T-025-01]
---

## Context

Below buried pipe there is a service tier the planner doesn't know: the
hose. A hose crosses concrete because it travels overland and hangs back
on its hook — so a small patch beyond any trench can still be honestly
served by a bib within hose reach, a hose-end battery timer, and a drip
kit staked into the patch. The planner should propose it wherever pipe
is impossible or plainly not worth it.

Read first: T-025-01 islands + taps, `freespace.ts` (path search — hose
reach needs a WALKABLE passability: everything but buildings and walls,
concrete included), `components.ts` devices, the soil clock + regimen
(T-006), `analysis.ts`, the refusal-note patterns.

## Acceptance Criteria

- Exported `HOSE_LENGTH_M = 7.6` (25 ft, cited as the default garden
  hose) — a per-yard override on `Yard` for other hose lengths. Hose
  reach from a bib = shortest WALKABLE path (crosses concrete and lawn,
  never buildings/walls; same clearance sampling as free space), not
  straight-line.
- **When the hose tier applies**, decided per island (and noted with the
  arithmetic): an island with no tap but inside hose reach of a bib; or
  an island whose total demand is under an exported smallness threshold
  (suggest ≤ 8 m² and ≤ 60 L/week) where a kit beats trenching on the
  T-022-01/T-024-01 cost model. Islands failing both stay refused as in
  T-025-01.
- A hose zone ships as a real plan object, not a shrug: BOM lines (hose
  length rounded up to the sold size, hose-end timer, drip kit sized to
  the patch's plants or area), a schedule from the same soil clock
  ("water Tuesdays and Fridays, 25 minutes on the kit"), analysis
  depositing its water honestly, and station/program views listing it
  under its bib ("east bib — hose zone, manual hookup").
- Rendering: the hose path draws overland as light dotted linework from
  bib to patch (visibly NOT buried pipe; legend: "hose run — not
  buried"), Plan view included since it is how the yard actually works;
  the patch's coverage renders as usual.
- Tests: constructed island-with-no-tap within reach → hose zone with
  the full object (BOM, schedule, heatmap painted); same island past
  7.6 m → refusal note unchanged from T-025-01; smallness rule: a tiny
  bib-owning island chooses the kit over trenching with the cost
  arithmetic in its note; hose paths never pass through buildings
  (sampled assertion); single-tap fixtures still byte-for-byte.
- Standard verification: `pnpm vitest --project=server --run` fully
  green; `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new
  errors; prettier-formatted (tabs). No new npm dependencies.
