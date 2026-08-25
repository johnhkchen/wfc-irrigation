# T-007-01 — audit-report

## What changed

Two new files, nothing else touched (no re-export added to `src/lib/index.ts`;
`stations.ts` is not exported there either, so audit stays consistent with it).

- **`src/lib/irrigation/audit.ts`** — pure, framework-free. Exports
  `AuditFindingKind`, `AuditFinding`, `auditPlan(plan, stations)`,
  `renderAuditReport(findings, stationIds?)`, the thresholds
  `MIN_DU_LQ` (0.70), `MAX_OVERSPRAY_FRACTION` (0.10), `MAX_PRECIP_SPREAD`
  (0.20), `OVERSPRAY_SAMPLE_M` (0.25), the helpers `runTimeMultiplier`
  (RTM = 1 / (0.4 + 0.6 × DU_LQ)) and `headPrecipMmPerHr`, plus the two
  clean-bill lines so tests and UI can quote them instead of re-typing them.
  Every threshold carries a JSDoc source (irrigation-numbers.md §"Scheduling &
  audit" / §"Hydraulics", `ZoneStats.duLq`).
- **`src/lib/irrigation/audit.test.ts`** — 11 tests, ~30 assertions.

## How the four findings are measured

- **low-uniformity** — the station's zone `duLq` from `plan.report` against
  0.70, only for stations that hold heads and only when the zone actually got
  water (`avgMm > 0`). The message quotes the stretched run time in percent
  and as a multiplier.
- **overspray** — a square lattice of sample points at 0.25 m over the head's
  throw circle, kept when inside the watered arc; a sample is waste when its
  center sits inside a `structure`/`paving` ring. Equal-area samples, so the
  count is the area share. The message names the plot taking the most of it and
  a compass nudge computed from the wasted water's bearing (y-down aware).
  One finding per offending head.
- **unmatched-precip** — `flowLpm / (π·r²·arcDeg/360)`, converted to mm/hr, over
  the station's heads; `(max − min) / mean > 0.20`.
- **over-capacity** — station `flowLpm` against `yard.supplyLpm`.

Findings come back in station order (as given) then kind order; `auditPlan`
reads only, and repeated calls are deeply equal (asserted).

## Tests

`pnpm vitest --project=server --run` — 26 files, 272 tests, green.

Four hand-built yards, each engineered to trip exactly one kind exactly once,
plus a clean one returning `[]`. They share a shape: a 1 × 1 m lawn patch in
the middle of a 20 × 20 yard with full-circle heads either side, so the patch
sits where two throws overlap flatly and coverage stays even (DU ≈ 0.98) unless
a fixture deliberately breaks it — which is what lets the overspray, mismatch
and capacity fixtures be tested without the evenness finding firing alongside.
Also covered: RTM at DU 0.70 → 1.22 (±0.01), matched precipitation (a quarter
arc at a quarter flow rains at the same rate), report contains every message
and the station headings, clean plan gets both clean-bill lines, and the prose
carries no "DU_LQ" or "precipitation".

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no errors under
`src/lib/irrigation`; the remaining output is the pre-existing scaffold noise
(`worker-configuration.d.ts`, better-auth/drizzle demo, `.svelte-kit` output).
`prettier --check` clean (tabs), `eslint` clean, no new dependencies.

Smoke-checked against the real sample yard (`buildPlan` + `buildStations(…, 30)`):
eight stations, one finding — `z-back-s2` throws ~21% of head `z-back-h11` onto
the patio, with a "swivel it roughly 10° south-west" nudge. That reads right for
that layout.

## What still concerns me

- **DU is per zone, not per station.** `ZoneStats.duLq` is the only evenness
  number the plan carries, so every station of a split zone gets the same
  verdict — a zone divided into three stations reports the finding three times.
  Honest given the input, but a per-station DU (raster masked to the station's
  own heads) would be sharper if the UI ends up showing one line per valve.
- **The 10° nudge is a fixed phrase**, not a computed swivel; the direction is
  computed, the angle is not. Turning it into a real "rotate the arc by N°"
  suggestion needs an arc-trimming pass this ticket does not have.
- **Overspray only sees plots**, so water landing on the neighbour's yard or
  off the property edge is not counted — only `structure`/`paving` rings are.
- Untracked `src/lib/irrigation/.svelte-kit/` exists in the tree; it predates
  this attempt and is not ticket-owned, so I left it alone.
