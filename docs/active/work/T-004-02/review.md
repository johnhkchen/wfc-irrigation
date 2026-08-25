# T-004-02 — hydraulic audit

## What changed

Two new files, both committed through `lisa commit-ticket` (d9f6d38):

- **`src/lib/irrigation/hydraulic-audit.ts`** (new) — pure, framework-free.
  - `HydraulicViolation`, `HydraulicAudit` exactly as the ticket specifies.
  - `auditDrip(system, yard, staticKPa)` — breadth-first walk of the
    `DripSystem` tree from the control-zone kit. Per segment it subtracts
    Hazen-Williams friction at the flow **T-001-04's `checkFlows` already
    accumulated** (demand is never recomputed here) and applies elevation head
    from `yard.terrain` via `elevationAt` at the segment's two endpoints.
    Fittings and devices read the pressure of whatever feeds them.
  - `auditSprinklers(layout, yard, staticKPa)` — per head, the straight POC →
    head run carrying that head's discharge plus every head farther from the
    POC (a suffix sum over distance-ordered heads). The simplification and why
    it is pessimistic near the POC / honest far from it is written out in the
    JSDoc.
  - Exported helpers `frictionLossKPa` and `elevationHeadKPa` so the tests can
    pin the two physical terms independently of the tree walk.
  - Constants inline with their `docs/knowledge/irrigation-numbers.md`
    citation: `KPA_PER_M_HEAD = 9.8`, the Hazen-Williams coefficient/exponents
    (C and inner diameter read from the segment's `PipeClass`),
    `TAPE_MIN_KPA = 28`, `POINT_EMITTER_MIN_KPA = 103`,
    `ZONE_VARIATION_FRACTION = 0.2`.
- **`src/lib/irrigation/hydraulic-audit.test.ts`** (new) — 17 tests, well over
  the ≥ 8 assertions asked for.

No existing file was touched; no new npm dependency.

## How it is tested

- **The hand computation.** A 3-segment `lateral-13mm` run (10 m each, 600 /
  400 / 200 Lph from the rollup, 1.5 m of rise) is worked out line by line in a
  comment at the top of the test file — `(100/140)^1.852`, `d^4.866`, each
  segment's `hf` in ft/100 ft, each converted to kPa, then the 14.7 kPa of
  elevation. The audit lands at 163.13 kPa from a 200 kPa tap, asserted both
  with `toBeCloseTo(…, 1)` and with an explicit `< 1 kPa` absolute check. Each
  segment's individual drop is also asserted against its hand figure.
- **Flat means exactly flat.** The same system with no `terrain` and with an
  all-zeros terrain produce identical `nodePressures` entries and an identical
  `worstPath` — `elevationHeadKPa` returns literal `0` on a terrain-less yard,
  not a rounded one.
- **Hilly fixture.** `z-bank` is solved (`solveDrip`, seed 7) and materialized,
  then audited at the pressure the zone actually runs on — its tape kit's
  55 kPa regulator outlet. It comes back with at least one violation, every one
  naming `z-bank`. A second test pins the physics direction: running *down* the
  3.2 m bank the devices gain head, so the maximum device pressure sits above
  the inlet pressure.
- Both violation kinds are exercised in each direction (flagged and not
  flagged), the tape floor and the emitter floor are checked to quote different
  numbers, and `auditSprinklers` is checked for its flow rollup, its worst
  path, its elevation term, and an empty layout.

Green: `pnpm vitest --project=server --run` → **19 files, 189 tests, all
passing**. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports zero
errors under `src/lib/irrigation/` (the 4772 it does report are the
pre-existing scaffold complaints CLAUDE.md names — `.svelte-kit/output`,
`hooks.server.ts`, the better-auth demo). `pnpm exec eslint` clean on both new
files; `prettier --check` clean (tabs).

## What still concerns me

1. **The sprinkler path is a genuine approximation, not a detail.** A
   `SprinklerLayout` records placed heads, not routed pipe, so there is no real
   lateral to walk. Straight POC → head at the zone's accumulated downstream
   flow is defensible and documented, but it will read low for heads near the
   POC (they are charged with the whole zone's flow over their whole distance)
   and it ignores the manifold entirely. If a later ticket routes sprinkler
   pipe, this function should switch to walking it.
2. **Bubblers and micro-sprays have no end-of-run floor.**
   `irrigation-numbers.md` states floors for tape (4 psi) and point emitters
   (15 psi) only, so those two device kinds are deliberately unchecked. That is
   faithful to the source but means a starved bubbler passes silently.
3. **`staticKPa` is the caller's to choose, and it matters a lot.** The audit
   reports raw pipe physics and deliberately does *not* apply the kit's
   regulator, so whether a zone trips `zone-variation` depends entirely on what
   pressure the caller feeds it — the same 30 kPa spread is fine at 220 kPa and
   a violation at 55 kPa. The hilly test makes this explicit by passing
   `system.kit.regulatorKPa`. Whatever UI ticket consumes this should make the
   same choice rather than passing the tap's static pressure straight through.
4. **`worstPath` on a device-less zone** returns `{ nodeId: '', kPa: staticKPa,
   lengthM: 0 }`. The ticket does not say what should happen there; the empty
   `nodeId` is a sentinel a caller has to notice.
5. **Violation ordering** is `zone-variation` first, then `end-of-run` in
   `system.devices` order. The ticket does not specify an order; this one is
   deterministic and documented in the code, but it is a choice.
