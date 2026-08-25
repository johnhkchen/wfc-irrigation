# T-004-03 — slope-aware solver

## What changed

**`src/lib/irrigation/wfc.ts`** (modified)

- `DripInput` gains two optional fields:
  - `perCellWeight?: Float32Array`, length `cols * rows * 4`, indexed
    `(r * cols + c) * 4 + dir` with dir 0..3 in `DIR_BITS` order (N, E, S, W).
  - `cellElevationM?: Float32Array`, ground height at each cell center — read
    only to size the elevation-band note (the note needs elevations inside
    `solveDrip`, which otherwise has no route to the terrain).
- Observation (`collapseCell`) multiplies a pipe tile's shape weight by
  `slopeFactor(cell, mask)` — the product of the factor of every direction in
  the tile's connection mask. With `perCellWeight` absent the factor is the
  literal `1`, so the weight arithmetic is bit-identical to before and the
  solver's output for a given seed is unchanged.
- Exported constants: `CONTOUR_GRADE = tan 8° ≈ 0.1405`, `STEEP_WEIGHT = 0.15`,
  `ZONE_ELEVATION_SPAN_M = 3`. Both numbers are stated in code comments with
  their source (Rain Bird slope rule via irrigation-numbers.md).
- `buildDripInput` fills both arrays when `yard.terrain` is set: for each cell
  and direction it samples `elevationAt` at the two cell centers, and where
  `|Δelev| / cellM > CONTOUR_GRADE` writes `STEEP_WEIGHT`. Off-grid and
  impassable neighbors keep the neutral `1.0`.
- `solveDrip` appends two notes: one recording that slope shaping is on, and —
  when the zone's emitter cells span ≥ 3 m — the plain-English recommendation
  to give the bottom third its own zone.
- **`validateNetwork` has no diff.** No hard rule reads the new fields; this is
  sampling weight only.

**`src/lib/irrigation/slope.ts`** (new)

`applySlopeFittings(system, terrain)` returns a new `DripSystem` with hillside
fittings added and the input untouched. It rebuilds a node graph from the
lateral segments (keyed by endpoint position, so a run through several elbows
reads as one continuous descent; `feeder-6mm` emitter stubs are skipped), then
walks it downstream from the kit:

- **Check valve** where the fall since the source or the last check valve
  reaches `CHECK_VALVE_DROP_M = 1 m`, then the count restarts from there.
  "Fall" is measured from the highest ground seen since the last reset, not
  from the source elevation, so a lateral that climbs and then descends is
  counted from the top of the climb rather than netting out to zero.
- **Air relief** at each local summit: ground at least as high as the upstream
  and every downstream neighbor, **and strictly higher than one of them**. The
  strictness is a deliberate reading of the criterion's "≥ both": a plain `≥`
  makes every interior node of a flat lateral a summit, which contradicts the
  criterion's own flat-lateral case. A plateau therefore gets relief at its
  ends, not along its length.

Fittings get fresh non-colliding `fit-N` ids and an edge onto the segment that
feeds them, so the "follow `parent` to reach the kit" invariant holds.

**`src/lib/irrigation/components.ts`** (modified) — `FittingKind` extended with
`'check-valve' | 'air-relief'`, both added to `FITTING_KINDS` and
`FITTING_PORTS` (2 and 1 ports). Purely additive; `bom.ts` and `materialize.ts`
compile and behave unchanged.

**`src/lib/irrigation/components.test.ts`** (modified) — the fitting-kind count
assertion moved 6 → 8. Not a wfc/plan test; nothing else needed touching.

**Tests** — `wfc.test.ts` +5 tests, `slope.test.ts` (new) +5 tests, well over
the 8 new assertions asked for.

## How it is tested

`pnpm vitest --project=server --run` — **20 files, 207 tests, all green** (was
189). Every pre-existing test passes unmodified except the fitting-count line
noted above.

- *No weights → no change*: the sample-yard bed at seed 1 is pinned to its
  pre-ticket `tubingM 198.4`, `{elbows:103, tees:19, crosses:2}`, 497 cells.
- *Weights are shaped where the ground is steep*: east/west (along the
  contour) is `1.0` everywhere on the hilly fixture; the 1.5° benches are
  `1.0`; north/south on the ~23° bank is `0.15`; off-grid stays `1.0`.
- *Contour preference, statistically*: over seeds 1, 2, 3 on the bank zone, mean
  |elevation change per pipe segment| is **0.060 m shaped vs 0.083 m unshaped**,
  and shaped is lower on every individual seed too. All six solves return zero
  messages from `validateNetwork`.
- *Elevation-band note*: present for the bank zone ("3.2 m top to bottom"),
  absent for the same zone re-solved on a flat terrain (which also confirms the
  weights are all `1.0` there — so the note tests the 3 m threshold, not merely
  the absence of terrain).
- *Fittings*: straight lateral falling 2.5 m → exactly 2 check valves at the
  expected positions, 0 air reliefs; a 1-node peak → exactly 1 air relief at
  that node, 0 check valves; a flat lateral → zero of both and no note; the
  input system is byte-identical afterwards and every added fitting hangs off a
  real segment; and a real materialized bank-zone system picks up check valves
  that the same system on flat ground does not.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces **no new
errors** — `grep '^src/lib/irrigation/'` over the output is empty; what remains
is the pre-existing scaffold noise CLAUDE.md documents (`worker-configuration`,
better-auth/drizzle demo, `.svelte-kit/output`). `prettier --check
src/lib/irrigation/` is clean (tabs). No new npm dependencies.

## Concerns

1. **A concurrent ticket swept up one of my files.** My `components.ts` and
   `components.test.ts` edits landed in commit `8be550a`
   ("raised beds are a number now…"), which the T-005-01 thread committed while
   I was working — it `--include`d `components.ts` and picked up my working-tree
   edits with its own. The content is correct and committed, but the two changes
   are now entangled in one commit under the wrong ticket. This is the missing
   dependency edge the workflow doc warns about: T-004-03 and T-005-01 both own
   `components.ts`. My own two commits (`03f8e86`, `3df2bf6`) carry `wfc.ts`,
   `wfc.test.ts`, `slope.ts`, `slope.test.ts` and nothing else. Nothing to fix
   in the tree; worth an edge on the board next time these two areas overlap.

2. **`applySlopeFittings` has no caller yet.** It is a standalone pass over a
   materialized `DripSystem`, exactly as the ticket specifies. Nothing in
   `plan.ts` or the UI calls it, so its fittings do not yet reach the BOM. That
   wiring belongs to whichever ticket owns the plan pipeline; flagging it so it
   is not mistaken for finished plumbing.

3. **The summit rule reads "≥" as "≥ both and > one."** Explained above and
   commented in the source. If a reviewer wants the literal `≥`, the
   flat-lateral criterion has to give way — they cannot both hold.

4. **The statistical test is a mean over 3 seeds, not a proof.** The measured
   gap (0.060 vs 0.083) is comfortable and holds per-seed on this fixture, but
   it is a sampling preference, so a different fixture or seed set could in
   principle come out flat. Each solve runs in ~30 ms, so widening the seed set
   later is cheap if it ever looks marginal.
