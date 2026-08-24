# T-001-01 — component-catalog — review

## What changed

- **`src/lib/irrigation/components.ts`** (new, 300 lines, pure framework-free TS).
  The typed hardware taxonomy T-001-02/03/04 build on:
  - `PipeClass` + `PIPE_CLASSES: Record<PipeClass, PipeSpec>` — `mainline`,
    `lateral-13mm`, `feeder-6mm`, `drip-tape`, each with
    `{ innerDiameterMm, maxFlowLph, maxRunM, hazenWilliamsC }`. All poly, C = 140.
    ½″ lateral capped at 60 m (matches `catalog.ts` `MAX_RUN_M`); tape at 150 m,
    1100 Lph — which is exactly 500 outlets × 2.2 Lph at 0.3 m spacing.
    `PIPE_CLASS_ORDER` + `pipeSpec()` lookup (throws like `headModel()`).
  - `FittingKind` + `FITTING_KINDS` + `FITTING_PORTS` (elbow 2 / tee 3 / cross 4 /
    coupler 2 / valve 2 / flush-end 1) so a solved cell's N/E/S/W connection count
    maps straight onto a fitting.
  - `DeviceKind` + `DEVICE_CATALOG: Record<DeviceKind, DeviceSpec>` with
    `{ flowLphAtPressure: FlowPoint[], pressureCompensating, wettedRadiusM? }`.
    PC emitter 4 Lph flat 100–350 kPa; bubbler 30 Lph flat; basic emitter,
    flag emitter and micro-spray non-PC on a q ∝ √P curve; inline tape 2.2 Lph
    at the 55 kPa nominal, curve spanning tape's 4–15 psi window.
    `DEVICE_KINDS`, `deviceSpec()`, `TAPE_EMITTER_SPACING_M`.
  - `SourceSpec { at, facingDeg, staticKPa, maxFlowLpm }` — `facingDeg` documented
    as the constraint on which way the first segment may leave the bib.
  - Control zone: `ControlZoneStage`, `CONTROL_ZONE_STAGE_ORDER`
    (`backflow → valve → filter → regulator → header`), a discriminated
    `ControlZoneComponent` carrying mesh / kPa / header pipe, `ControlZoneKit`,
    `DripZoneStyle` (`tape` | `point-emitter`), `CONTROL_ZONE_KITS` and
    `controlZoneKit()`. Defaults: 150-mesh filter both kits, 55 kPa regulator for
    tape, 170 kPa for point emitters.
  - JSDoc on every export names its source (irrigation-numbers.md line, Rain Bird /
    Rivulis / NRCS / Colorado State), in `catalog.ts` style.
- **`src/lib/irrigation/components.test.ts`** (new) — 19 tests, 52 `expect(...)`
  assertions (AC asks for ≥ 8).
- **`src/lib/index.ts`** — one added line, `export * from './irrigation/components';`
  (the optional re-export the AC allows). No other existing file touched.

Committed as `0813f9a` through `lisa commit-ticket`.

## How it is tested

`pnpm vitest --project=server --run` → **6 files, 50 tests, all passing** (was 4
files / 31 tests before this ticket; the 19 new ones are components.test.ts).

Coverage against the AC's named cases:
- **Catalog completeness** — `PIPE_CLASS_ORDER` and `DEVICE_KINDS` are asserted to
  be exactly the key sets of their records, and every spec's numbers are checked
  positive (so adding a class without a spec, or a spec without a listing, fails).
  Same for `FITTING_KINDS` vs `FITTING_PORTS`.
- **Monotonic flow-vs-pressure for non-PC devices** — asserted strictly increasing
  for *every* non-PC device, not just `emitter-basic`, with the test also asserting
  `emitter-basic` is in that set (so flipping its flag can't vacuously pass).
- **PC flat within range** — asserted for every PC device, plus a specific check
  that `emitter-pc` is 4 Lph across exactly 100–350 kPa. Same anti-vacuity guard.
- **Kit ordering fixed** — both kits' component stages must equal
  `CONTROL_ZONE_STAGE_ORDER`, and the filter is separately asserted to sit upstream
  of the regulator (that ordering is the safety property, not a preference).
- Extras: pipe classes get coarser upstream; tape's 1100 Lph cap is derived and
  cross-checked against the tape outlet's 2.2 Lph; both lookup helpers throw on
  unknown keys; every flow curve is ascending in kPa.

Typecheck: `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports 9 errors,
**all pre-existing scaffold errors** in `src/hooks.server.ts`, `src/lib/server/auth.ts`,
`src/lib/server/db/index.ts` and the `demo/better-auth` routes — the unused
drizzle/better-auth generator scaffolding CLAUDE.md says to leave alone. Nothing in
`src/lib/irrigation/` or `src/lib/index.ts` errors.

Formatting: `pnpm exec prettier --check` clean on all three files (tabs).

## Concerns and limitations

1. **Some catalog numbers are interpolations, not quoted spec-sheet rows.**
   irrigation-numbers.md gives tape at 0.2–1.0 gpm/100 ft; the ticket's mandated
   2.2 Lph per outlet at 0.3 m spacing works out to ~0.97 gpm/100 ft — the top of
   that band. I encoded the ticket's number, and derived tape's 1100 Lph cap from
   it so the two stay consistent, but a real tape product at 150 m would more
   typically be nearer 0.34–0.45 gpm/100 ft. Worth a second look if T-001-04's
   flow checks start reporting tape zones as oversized.
2. **Non-PC curves are modelled, not measured.** `emitter-basic`, `flag-emitter`
   and `micro-spray` follow q = k√P anchored at one nominal point, rounded to one
   decimal. They're the right shape and the right magnitude for planning; they are
   not any specific product's published table.
3. **`feeder-6mm` numbers are the softest.** 120 Lph / 9 m come from the common
   "≤ 8 emitters, keep it under 30 ft" ¼″ micro-tubing rule of thumb rather than a
   line in irrigation-numbers.md. Flagging it because T-001-04 will lean on it.
4. **No hydraulic math here on purpose.** `hazenWilliamsC` is carried but no head-loss
   function is exported — that belongs to T-001-04. Likewise `SourceSpec.facingDeg`
   is documented as a routing constraint but nothing enforces it yet (T-001-02).
5. **`FITTING_PORTS` is beyond the letter of the AC** (which only required the
   `FittingKind` union). I added it because the materialization ticket needs to turn
   a connection bitmask into a fitting and it is one obvious table; it is additive
   and separately tested.
