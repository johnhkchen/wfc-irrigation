# T-001-03 — bill of materials

## What changed

Two new files, both committed through `lisa commit-ticket` (commit `0e8756f`):

- **`src/lib/irrigation/bom.ts`** (new) — pure, framework-free TS. Exports
  `BomLine`, `billOfMaterials(plan, systems)`, plus the two helpers the tests
  pin the arithmetic on: `arcBand(arcDeg)` and `pipeQuantityM(totalM)`, and the
  named constants `PIPE_WASTE_FACTOR` (1.1) and `PIPE_ROLL_INCREMENT_M` (5).
- **`src/lib/irrigation/bom.test.ts`** (new) — vitest `server` project.

No existing file was touched — not `src/lib/index.ts`, not `components.ts`, not
`types.ts` — so T-001-04 can run on the same branch without a collision.
Consumers import from `./bom` directly, as the ticket specifies. No new npm
dependencies.

## How it works

- **Heads** group by `(modelId, radiusM rounded to 0.1 m, arc band)`; the group
  key *is* the `item` string (`spray-15 3.7m H`), which keeps `item` unique
  inside the category and makes the item-ascending sort total.
- **Arc bands** are encoded exactly as written: `arcDeg <= 135 → Q`,
  `<= 225 → H`, `< 360 → F`, else `360`. The two open boundaries (135 and 225)
  resolve downward, matching the inclusive `≤ 135` the ticket states for `Q`.
- **Pipe** totals come off `DripSystem` segment lengths per class, then
  `Math.ceil((totalM * 1.1) / 5) * 5`. One line per class actually present.
- **Fittings / devices** are one line per kind present, counted off the
  systems' `fittings` / `devices` arrays.
- **Control zone** is a single line, quantity `systems.length`, suppressed
  entirely when there are no systems (a zero-quantity line would violate the
  "all quantities > 0" property).
- **Order** is `CATEGORY_ORDER.flatMap(...)` with a code-unit (not locale)
  `item` comparison, so the order is identical on every machine.

## Tests

`pnpm vitest --project=server --run` — **87 passed / 10 files**, fully green,
including the 6 new cases.

End-to-end over `buildPlan(sampleYard, sampleZones, { seed: 1 })` with each
drip net materialized:

- head-line quantities sum to the head count across `plan.sprinklers`;
- the `lateral-13mm` line equals `ceil((Σ lateral segment lengths * 1.1) / 5) * 5`
  (materialize.ts guarantees those sum to `net.tubingM`);
- all five categories present, every quantity > 0;
- the control-zone line equals the drip-system count;
- two calls are deeply equal, order included;
- a separate case asserts category rank is non-decreasing and `item` is
  ascending within each category.

Micro-fixture (hand-built plan + one hand-built `DripSystem`):

- arc bands at 90 → `Q`, 180 → `H`, 270 → `F`, 360 → `360`, plus the exact
  boundaries 135 → `Q`, 225 → `H`, 359.9 → `F`;
- four bands produce four separate head lines;
- rounding: 4.5 m → 5 m, 46 m → 55 m, both through `pipeQuantityM` and through
  a full `billOfMaterials` call.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces no new errors.
The 9 errors it reports are all pre-existing scaffold complaints in
`src/hooks.server.ts`, `src/lib/server/auth.ts`, `src/lib/server/db/index.ts`
and the `demo/better-auth` routes — the unused drizzle/better-auth scaffolding
CLAUDE.md says to leave alone. Nothing under `src/lib/irrigation/` reports.

Both files are prettier-formatted with the project config (tabs).

## Concerns

- **`spec` strings are unspecified by the ticket**, so I chose them: pipe
  carries its inner diameter and the laid metres before waste, devices carry
  compensating/non-compensating plus wetted radius, fittings carry port count,
  the kit carries its stage list. Nothing asserts their text, so a UI that
  wants different wording can change them without breaking a test. If they are
  meant to be display-stable, they need pinning in a follow-up.
- **Heads whose nozzles differ by less than 0.05 m merge**, by design — the
  0.1 m rounding is what makes the line shoppable. The `spec` therefore shows
  the rounded nozzle, not any one head's dialed `radiusM`.
- **Multi-style kits collapse to one line.** The ticket mandates a single
  control-zone line, so if a plan ever mixes `tape` and `point-emitter` kits
  the `spec` lists both settings joined with `/` rather than splitting the
  line. The sample yard is all point-emitter today, so this path is not
  exercised by a test.
- **Pipe waste is applied per class, not per roll purchased.** Buying 55 m of
  mainline as one roll versus two shorter ones is a shopping decision this list
  does not model.

## Disposition

Pass. Every acceptance criterion is met and verified.
