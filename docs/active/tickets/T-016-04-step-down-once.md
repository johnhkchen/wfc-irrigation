---
id: T-016-04
story: S-016
title: step-down-once
type: task
status: done
priority: high
phase: done
depends_on: [T-016-03]
---

## Context

Pipe has no pressure domain, so the system happily runs PVC straight into
drip tubing anywhere along a route. In the ground that junction is an
assembly, not a fitting: valve → filter → pressure regulator → adapter (the
control-zone kit `components.ts` already sells, `CONTROL_ZONE_KITS`), with
backflow protected at the headworks. Assemblies are the expensive thing you
economize — one per drip zone, at its valve, not scattered mid-yard.

Read first: `components.ts` (`PIPE_CLASSES`, `CONTROL_ZONE_KITS`,
`CONTROL_ZONE_STAGE_ORDER`, `TAPE_REGULATOR_KPA`,
`POINT_EMITTER_REGULATOR_KPA`), `materialize.ts`, `bom.ts`, the T-003-08
headworks nodes, T-016-01's portal rule.

## Acceptance Criteria

- **Domain on the spec**: `PipeSpec` gains `pressureDomain: 'pressurized' |
  'low'` — `mainline` and `lateral-19mm` pressurized; `lateral-13mm`,
  `feeder-6mm`, `drip-tape` low. `types.ts` extended deliberately, not
  forked.
- **The validator rule** (new `validatePressureDomains(system)` beside the
  existing system checks, run wherever `validateNetwork` family runs on
  materialized systems): walking every source-to-emitter path,
  - pressurized → low happens EXACTLY ONCE, and only at a node carrying a
    control-zone kit (the kit for that zone's `DripZoneStyle`, regulated to
    its `TAPE_REGULATOR_KPA` / `POINT_EMITTER_REGULATOR_KPA`);
  - low → pressurized never happens;
  - sprinkler-only paths (spray/rotor laterals) cross no step-down and are
    exempt from kits;
  - every step-down sits downstream of the headworks backflow node
    (T-003-08).
  Tests trust this validator the way they trust `validateNetwork` — don't
  weaken either.
- **Economy**: kit count in the BOM equals drip station count exactly —
  one per drip valve, placed AT the zone's portal (T-016-01), rendered
  with the valve glyph. A T-016-03 rung-3 split adds its second kit
  honestly (BOM line + note). Assert on the sample yard: kit count == drip
  station count == the headworks strip's summary count.
- **No free adapters**: a pipe-class change WITHIN a domain (19 mm → 13 mm
  is not one — that's a domain crossing; e.g. mainline → lateral-19mm)
  remains an ordinary counted fitting; the BOM never shows drip tubing
  connected to pressurized pipe without a kit between them, on any fixture
  (sample, hilly, madrona, crescent).
- All fixtures re-validate green under the new rule — where they don't,
  the plan (not the validator) is wrong: fix routing/materialization so
  every drip zone steps down once at its valve, and note what moved.
- Standard verification: `pnpm vitest --project=server --run` fully green;
  `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` no new errors;
  prettier-formatted (tabs). No new npm dependencies.
