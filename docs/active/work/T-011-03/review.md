# T-011-03 — shared trenches

## What changed

**New: `src/lib/irrigation/trenches.ts`.** The yard's memory of ground already
opened. It holds, on the trench raster, which cells and which edges have pipe
in them and *whose* — and answers two questions with it:

- `openGroundMask(ground, grid)` → what the next solve is told: `OPEN_TRENCH`
  (2) where a trench runs through a cell, `BESIDE_TRENCH` (1) within one cell
  of one, 0 on fresh ground. Works across rasters (a drip zone solving at
  0.4 m still sees the 0.5 m mainline corridor) by looking cells up in world
  coordinates.
- `trenchLedger(ground)` → meters of ground opened counted ONCE, how much of
  it carries two or more runs, and every distinct sharing group;
  `trenchSharingNote` says it in words.

**`wfc.ts`** — `DripInput.openGround`, `SHARED_TRENCH_WEIGHT = 2.5`,
`sharedGroundWeights()`. The boost is composed onto trunk bias and slope
shaping (copies, never substitutes). `scoreNetwork` gained an optional
`openGround` argument: meters laid in ground already open come off the tubing
term, so the score stops being "pipe laid" and becomes "ground this run
opens". With `openGround` in hand the deterministic Steiner tree is judged on
that same shared-aware score against the best sample and ships when it wins.

**`steiner.ts`** — `SHARED_COST = 2` (against `OPEN_COST = 10`,
`ADJACENT_COST = 9`): routing through a cell somebody already opened is the
cheapest ground on the grid, so the greedy trunk chases open trenches. This
is the mechanism that actually collapses the runs; the sampling weight shapes
which of the remaining layouts turn up.

**`plan.ts`** — one routing sequence: mainline → sprinkler valves by
descending flow → drip zones, all against one `OpenGround`. Drip zones are
solved twice: once cold (the valves have to be cut and boxed before anything
can route, and a drip zone's valves are cut off its own network), then again
over shared ground. If the second pass would change the valve cut,
`sameValveCut` ships the cold networks instead, because the manifold in hand
was placed for those valves.

**`laterals.ts`** — `lateralOrder` / `stationFlowLpm`; `routeLaterals` digs
thirstiest-first and records each run, and still returns the list in the
caller's order. **`manifold.ts`** — `ManifoldOptions.openGround`, leg-to-leg
sharing, `MAINLINE_LABEL` / `WIRE_LABEL`; `sharedTrenchM` now delegates to the
ledger (same number, one implementation). **`bom.ts`** — `trenchAccount()`
builds the labeled ledger (mainline, the wire riding in the mainline's own
trench, each station, each drip line) and the trench line names the sharing.
**`index.ts`** — the new public surface.

## How it is tested

- `src/lib/irrigation/trenches.test.ts` (20 cases): the ledger and the mask on
  an 8×8 raster you can count by hand; weight composition; and the sample yard
  dug twice — the control run (same seed, same valves, same boxes, sharing
  off) is in the test.
- Sample yard: **204.5 m → 136.0 m of trench, 33.5% less** (AC asks ≥15%).
  Every lateral re-validates with `validateNetwork` against a freshly built
  input, and `auditLateral` runs on every station with every violation named —
  T-009-02's criteria.
- Madrona smoke (`fixtures/madrona-yard.test.ts`): routes, sharing visible in
  the runs' own notes, ledger total below the pipe laid in it, and the wire in
  the mainline's trench. Madrona's clay puts the drip on the trench raster, so
  its sharing sentence names drip lines: "21.5 m shared by z-front-lawn-s1 and
  the z-west-bed drip line…". Its trench came down 18.4%.
- `pnpm vitest --project=server --run`: **569 passed, 40 files, green.**
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: no new errors in
  `src/lib/irrigation/`; the remaining ones are the pre-existing scaffold
  complaints (`hooks.server.ts`, `server/auth.ts`, `worker-configuration.d.ts`).
- Prettier-formatted (tabs), eslint clean on every file this ticket touched.
  No new dependencies.

## What still concerns me

- **A drip zone on a different raster contributes no trench meters.** A
  0.4 m cell is not a 0.5 m cell and I would not pretend otherwise, so on
  loam/sand yards the drip line reads the corridor and follows it but is not
  named in the sharing sentence (on clay it is, as Madrona shows). The
  pre-existing convention — "dripline in a bed is not trench" — is unchanged.
- **The drip zones are solved twice** on every `buildPlan`. Sample yard went
  from ~1.4 s to ~2.1 s. The alternative was cutting drip valves off an
  unrouted input, which would have been a subtler lie. `sameValveCut` guards
  the case where sharing moves the cut; I have not seen it trip on either
  fixture, and it is the one branch here with no direct test.
- **The greedy tree ships more often now** on runs that have open ground to
  follow — that is the point (it is the router that chases shared ground), but
  it does mean the WFC's tidier layouts win less often once a corridor exists.
  The contest is on the full score, turns and staircases included, so a sample
  that opens no more ground still wins.
- `wfc.ts` has a **pre-existing** eslint error (`nonEmitter` assigned but never
  used, in `extract`) that predates this ticket; I left it alone rather than
  widen the diff.
- The `client` vitest project has failures in `PlanView.svelte.test.ts` and
  `planner.svelte.test.ts`. Those files were being edited by concurrently
  running tickets while I worked (T-012-02/T-012-03); nothing in this ticket
  touches a component. The `server` project — the one this repo's conventions
  put the pure irrigation code under — is fully green.
