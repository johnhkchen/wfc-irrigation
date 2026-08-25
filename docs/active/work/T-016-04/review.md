# T-016-04 — step-down-once

## What changed

Three commits, all on `main`.

**`b0c5888` — the domain, and the rule.**

- `src/lib/irrigation/components.ts` — new `PressureDomain` type; `PipeSpec`
  gains a required `pressureDomain`. `mainline` and `lateral-19mm` are
  `pressurized`; `lateral-13mm`, `feeder-6mm` and `drip-tape` are `low`. Two
  helpers beside it: `pressureDomainOf(cls)`, and `coarserInDomain(cls)` — the
  walk up `PIPE_CLASS_ORDER` that stops at the regulator.
- `src/lib/irrigation/pressure.ts` (new) — `validatePressureDomains(system,
  opts?)` and `stepDowns(system)`. It reads a finished `DripSystem` back from
  first principles, the way `validateNetwork` reads a solved network back from
  its input, and returns one plain-English line per fault:
  - walking every source-to-emitter path, pressurized → low happens exactly
    once, and only at the node carrying the control-zone kit;
  - low → pressurized never happens;
  - a path ending at a `sprinkler-head` crosses no step-down and its system is
    not asked for a kit;
  - the kit matches the zone's style and its regulator setting
    (`TAPE_REGULATOR_KPA` / `POINT_EMITTER_REGULATOR_KPA`), and is plumbed in
    `CONTROL_ZONE_STAGE_ORDER` with a backflow stage in it;
  - given a `Headworks`, the zone's kit sits downstream of the strip's backflow
    glyph (T-003-08).
- `src/lib/irrigation/remediate.ts` — rung 2 now upsizes with
  `coarserInDomain` instead of `coarserClass`. `coarserClass` itself is
  unchanged and still exported; it is now documented as the raw list walk.
- `src/lib/index.ts` — exports the new surface.

**`3521b9e` — the economy.**

- `src/lib/irrigation/bom.ts` — the control-zone line is now one kit per drip
  **valve** rather than one per drip system, counted off `plan.stations`. A
  plan handed over without stations still buys each system its one kit, so
  hand-built fixtures are unaffected. A zone on more than one valve says so in
  the `spec` ("`z-bed` runs off 2 valves"). `CONTROL_ZONE_ITEM` moved here and
  is re-exported from `headworks.ts`, so the two modules share one string
  rather than keeping two that have to agree.
- `src/lib/irrigation/headworks.ts` — `planHeadworks` hangs a kit off **every**
  drip valve, not just each zone's first. Ids stay `kit-<zoneId>` for the
  ordinary one-valve zone and become `kit-<zoneId>-1`, `-2` where a zone was
  cut in two.
- `src/lib/components/PlanView.svelte` — the kit is now drawn on the plan, at
  the zone's one way in (the band-0 source, where the mainline hop from the
  valve box ends and the dripline begins), wearing the **valve** glyph
  `HEADWORKS_GLYPHS.valve` with the word "Filter + reducer". Clicking it rings
  that zone's kit in the headworks dock, like the other gear glyphs.

**`a5f9add` — the tests.**

- `src/lib/irrigation/step-down-once.test.ts` (new, 35 tests).
- `src/lib/irrigation/no-run-too-long.test.ts` — one T-016-03 test rewritten;
  see "What moved" below.

## How it is tested

`src/lib/irrigation/step-down-once.test.ts`:

- the spec itself — every class has a domain, the list crosses the regulator
  once coarse-to-fine, and `coarserInDomain` refuses to promote a drip lateral
  into pressurized pipe;
- the validator against hand-built systems that break one rule at a time: a
  clean drip run, a clean sprinkler run, drip tubing hung straight off a
  mainline, pressurized pipe below the regulator, a sprinkler fed through a
  step-down, the wrong regulator for the zone style, a kit plumbed out of its
  safety order;
- every fixture — **sample, hilly, madrona, crescent** — planned end to end and
  re-asked, six ways each: every drip system validates green and steps down
  only at its kit; every sprinkler lateral validates green and steps down
  nowhere; the BOM's kit count equals the drip valve count equals the headworks
  strip's summary count; no low-pressure pipe on the list without a kit above
  it; every kit sits downstream of the strip's backflow; no drip cell carries
  pressurized pipe;
- a drip zone cut onto two valves by hand (the shape rung 3 hands back) buys
  two kits, draws two on the strip, and says so on the line.

Verification run: `pnpm vitest --project=server --run` — **798 passed, 53
files, 0 failed**. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — 11
errors, all pre-existing scaffold (`hooks.server.ts`, the better-auth demo,
two `.svelte.test.ts` argument types); none in `src/lib/irrigation` or
`PlanView.svelte`. `svelte-check` reports nothing new for `PlanView.svelte`.
Prettier-clean (tabs) and eslint-clean on every touched file. No new npm
dependencies.

## What moved, and what concerns me

**One T-016-03 guarantee changed, deliberately.**
`no-run-too-long.test.ts` had a synthetic yard (`z-wells`: nine tree wells
strung 46 m off a 200 kPa tap) whose drip spine was rescued by rung 2 running
it in `lateral-19mm`. Under this ticket's table that is pipe from the other
side of the regulator, so a 19 mm → 13 mm junction halfway down the yard is a
step-down with no kit at it — precisely the free adapter the ticket bans, and
not something a plan can fix by buying an assembly per tree. The ticket's
instruction where a plan and the new rule disagree is that the plan is wrong,
so `coarserInDomain` now stops at the domain edge and that zone **refuses**
instead: it ships unwatered with the existing plain-English note naming the
fix (its own supply line, or two zones on two valves). The test was rewritten
to assert exactly that — the ladder tried the coarser spine, said `lateral-13mm
is already the coarsest pipe on its side of the regulator`, and nothing failing
shipped. The four real fixtures never reached rung 2 for drip, before or after,
so none of their plans moved.

That is the concern worth a human's eye: **rung 2 is now a no-op for drip
zones.** `lateral-13mm` is the coarsest low-pressure class there is, so a drip
zone that cannot be fixed by re-feeding now goes straight to refused. If that
capability is wanted back, the honest way is a drip rung 3 — cut the zone's
valve in two, which the ticket already anticipates ("a rung-3 split adds its
second kit honestly") and which the BOM and headworks changes here already
support. That is a separate ticket; I did not invent it.

**One reading I had to make.** The criterion says the kit is "placed AT the
zone's portal (T-016-01)". `PortalGate.portalOf` is a cell of the zone's own
ground, chosen after the source; the drip net's band-0 source (where the kit
actually sits) is the diggable cell nearest the tap, usually outside the zone's
plots. Moving the kit onto the portal cell would mean re-rooting every drip
network, which is far outside this ticket. I read "the zone's portal" as
T-016-01's *idea* — the single point a zone's supply crosses in — and the
band-0 source is exactly that for the plumbing: one way in, one parent, band 0.
The kit is drawn there, with the valve glyph, and the validator's messages name
its coordinates. Worth a sentence from whoever wrote the criterion if a
different placement was meant.

**Smaller notes.**

- `stepDowns` counts EDGES, not paths: a kit whose header splits two ways
  (madrona's `z-trees`) leaves two crossings, both at the same assembly. The
  per-path "exactly once" check lives in `validatePressureDomains`, which is
  where the criterion's wording belongs. Documented on both.
- `materialize` still puts a `kit` on a sprinkler lateral system, because
  `DripSystem.kit` is not optional and unpicking that touches `hydraulic-audit`
  and every lateral caller. Nothing buys it — `billOfMaterials` counts kits off
  `systems` (drip) only, never `supply.lateralSystems` — and the validator
  ignores a kit on a system with no regulated device. Making the field optional
  is a tidy-up for another ticket.
- `validatePressureDomains` is a validator, not a gate: nothing in `plan.ts`
  calls it, exactly as nothing calls `validateNetwork`. It runs in tests, which
  is where the `validateNetwork` family runs today.
