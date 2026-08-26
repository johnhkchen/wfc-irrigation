---
id: T-026-02
story: S-026
title: the-rows-are-the-pipe
type: feature
status: done
priority: high
phase: done
depends_on: [T-026-01]
---

## Context

`layoutSprinklerZone` (heads.ts) places heads IN ROWS, and routing then
forgets that and treats them as loose terminals — which is where the
mid-lawn connectors that split a row come from. John's hand drawings run
one line THROUGH each head row and a header along an edge; the trident
(trident.ts) is the right instinct but re-derives structure the head
layout already knows.

Read first: heads.ts (where rows are born — surface the row structure as
data rather than re-inferring it), trident.ts `routeTrident` (the
constructed-candidate pattern to copy: spine + branches, `emitOpenTree`),
steiner.ts `bestOfShapes` (where candidates duel), open-tree.ts
`anchorFor`/`traceLegWidening`, the T-023-01 swing-pipe relaxation
(`SWING_PIPE_MAX_M` disks — a row line holds straight through them).

## Acceptance Criteria

- `layoutSprinklerZone` returns its rows: exported `HeadRow[]` on the
  layout (`{ heads: index[], bearingDeg }`), pinned by a test against the
  sample front lawn — no consumer re-clusters head positions to find them.
- New exported `routeRowLines(input, opts)` (new file `row-lines.ts`,
  pure TS): one straight line per head row — held through the heads' swing
  disks, so a row a hand's width off true is ONE pull — plus a header
  joining the row ends, chosen from the row-end sides by `installerScore`
  (edge-following corridors already price the cheap side). Emits through
  `emitOpenTree` like the trident; `validateNetwork` green; null where
  rows don't cover the zone's heads or ground refuses a line.
- `bestOfShapes` becomes best of THREE: Steiner, trident, row-lines — all
  priced by the same pass-aware `installerScore`, same tie band, same
  doubles-back guard. Notes name all three scores whichever ships.
- **Teeth, from the hand drawings:** on the sample yard AND madrona front
  lawns, the shipped lateral leaves every head row unsplit — for each
  `HeadRow`, the heads of that row lie on ONE run of the shipped network
  (no interior connector tees into a row between two of its heads) — and
  ≥ 80% of shipped lateral meters bear within ±10° of a row bearing or
  its perpendicular. Assert via the row data, not hand-pinned meters.
- Rectilinear regression: madrona byte-identical WHERE row-lines loses,
  and every yard's laterals audit green off a 400 kPa valve.
- Determinism per seed; standard verification: `pnpm vitest
  --project=server --run` fully green; `pnpm exec svelte-kit sync && pnpm
  exec tsc --noEmit` no new errors; prettier-formatted (tabs). No new npm
  dependencies.
