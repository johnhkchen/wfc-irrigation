# T-022-02 — tap in where it pays

## What this does

Every drip zone now **chooses** where its supply opens instead of always starting
at the diggable cell nearest the spigot. Two arrangements are priced against each
other with T-022-01's per-meter costs, and the cheaper one ships:

- **stay at the headworks** — no new assembly, and the drip lateral travels
  however far the planting is;
- **tee into the pressurized line out by the planting** — spend
  `TEE_IN_ASSEMBLY` (25 meter-equivalents), put a valve box with that zone's
  filter-and-reducer kit over the tee, and the drip leaves from there.

On the sample yard the fence bed buys the tee: 124.7 meter-equivalents against
132.8 from the headworks, and its dripline falls from 92.0 m to 55.6 m. The whole
plan costs **1364.3** to install against **1435.6** for the all-headworks
control, same seed. Madrona's west bed and crescent's wall trees each buy one
too (1149.2 vs 1200.3, and 415.5 vs 491.2). Hilly buys none — both its beds are
by its tap — and says so with the arithmetic.

## Files

**New**

- `src/lib/irrigation/tap-in.ts` — the whole decision. Candidate set, two
  Dijkstra cost fields, the pricing, the note, the box, the spur routing, and
  the two pathology validators.
- `src/lib/irrigation/tap-in.test.ts` — 60 tests (below).

**Changed**

- `src/lib/irrigation/manifold.ts` — `ValveBox` gains `remote`, `tapInAtM` and
  `homeBoxId`; `MainlineRun` gains `spur`; `trenchPathM` splits out
  `trenchPathToBoxM` so a remote box measures by the pressurized run that
  reaches it rather than by walking a trunk it is not on.
- `src/lib/irrigation/plan.ts` — chooses an origin per drip zone before routing
  it, cuts the tee, appends the box and the spur, and hands the drip a source at
  the box. New `PlanOptions.tapIn` (default true) stands up the pre-T-022-02
  control. New exported `dripInputFor(plan, net, opts)` — the input a shipped
  network was really routed from, origin and wandering-line demand included.
  `PlanCommit` of kind `drip` now also carries the manifold, because the boxes
  are not final until the drip has chosen.
- `src/lib/irrigation/headworks.ts` — `HeadworksInput.manifold`;
  `HeadworksPart.remote` / `.boxId`; remote valves land on `REMOTE_VALVE_ROW`
  and their kits on `REMOTE_KIT_ROW` — their own line under the manifold — and
  `headworksSummary` says how many are out in boxes by the planting.
- `src/lib/components/HeadworksStrip.svelte` — the header stops at the last
  valve bolted to it, and a dashed run reaches down to each remote valve.
- `src/lib/components/PlanView.svelte` — a remote box's card says where the tee
  is and follows through to the kit as well as the valve. The box glyphs
  themselves needed no change: they were already drawn off `manifold.boxes`.
- `src/lib/planner.svelte.ts` — passes the manifold to `planHeadworks`, and
  repaints the boxes on the drip commit.
- `src/lib/index.ts` — exports the new surface.
- Test updates: `manifold.test.ts` (trunk vs spur, boxes by the tap vs over a
  tee), `plan.test.ts` / `strips.test.ts` / `one-way-in.test.ts` /
  `deterministic-supply.test.ts` / the two fixture tests (validate against
  `dripInputFor` rather than a rebuilt `buildDripInput`), `grain.test.ts` (plan
  hashes repointed, with why), `tap.test.ts` and `planner.svelte.test.ts` (a tap
  in the corner beside the bed now *saves* wire), `hydrate.test.ts` (the
  manifold settles on the drip commit).

## One deliberate deviation, stated plainly

The ticket asks for candidates = the headworks box plus **points sampled along
the mainline's taut polyline**. Every one of those is in the set and priced by
exactly the ticket's formula — a candidate standing on the line pays no
pressurized run, so its cost is assembly + supply + wire and nothing else.

But a line-only set can never fire in this planner. `MANIFOLD_NEAR_TAP_M` keeps
every valve box within 6 m of the tap, so the mainline is 6.0 m long on the
sample yard, 8.0 on madrona, 1.5 on crescent — and the assembly is worth about
eight dug meters. Measured on the line-only set: sample fence bed 148.6 against
132.8 at the headworks, madrona west bed 139.9 against 113.3, crescent wall
trees 163.3 against 134.1. Every zone on every fixture keeps the headworks,
forever, and the render's long ½″ run from the tap stays exactly where it is.

So the set is a **superset**: any diggable cell, with the pressurized run out to
it charged at `DIG_COST_PER_M` (main is always dug — laying.ts rule 1). That is
the arrangement the ticket's own context describes — the long ½″ run becomes
buried main and the step-down happens at the bed — and it reduces to the
ticket's formula exactly when the tee lands on line that is already there. Where
the choice is remote, `plan.ts` genuinely routes that main as a mainline leg
(marked `spur`), records its trench, and pays for it in `mainlineM`, the parts
list and the install cost, so nothing is quoted that is not dug.

## Testing

`pnpm vitest --project=server --run` — **70 files, 1129 tests, all green**
(74 s). `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors
(the pre-existing scaffold complaints about `worker-configuration.d.ts`,
`hooks.server.ts` and the better-auth demo are unchanged). Prettier clean on
`src/` except the vendored `src/lib/b28-clay.css`, which was already so. No new
npm dependencies. `pnpm exec eslint src/lib/irrigation/` reports the same
pre-existing unused-binding errors as before and no new ones.

`tap-in.test.ts` covers, in order:

- **the candidates** — the headworks box offered once and first (and it is the
  box the solenoid *left*, via `homeBoxId`, so a finished plan can still be
  asked what the control was); the mainline itself sampled at least every
  `TAP_IN_SAMPLE_M`, checked by walking the polyline rather than trusting the
  walk that produced it; nothing offered on ground that may not be dug; one
  candidate per cell; the same list twice.
- **the arithmetic** — every priced candidate adds up to exactly its parts; the
  assembly is charged for a tee and never for the headworks; the winner is the
  cheapest valid one; the same answer twice.
- **ties go to the headworks** — a constructed yard whose planting is beside the
  tap keeps the manifold and says what the assembly would have cost.
- **all candidates refused** — a constructed 300 m strip where every tee is
  refused (near the tap the drip lateral cannot reach the bed, out at the bed
  the wire cannot reach the timer): falls back to the headworks and names both
  reasons.
- **the sample yard with teeth** — the fence bed on `box-r1` out by the fence;
  the arithmetic in the network's notes; install cost strictly below the
  all-headworks control; less dripline than the run from the tap laid; the
  front-lawn spray stations byte-identical, same boxes, same heads.
- **a real station** — valve and kit glyphs at the tee from the existing glyph
  set; both on their own line in the dock; the timer slot kept and packed into a
  program alongside every other station; the wire measured along the trench, 2 m
  of slack, inside `MAX_18_AWG_M`, still 18 AWG; `validatePressureDomains` empty
  and every step-down at a kit.
- **the pathology** — on all four fixtures, every drip zone meets the mainline
  at exactly one point, and that point is its own box; no zone shadows the
  mainline (one exception, below); and a negative case proving the check has
  teeth.
- **every fixture end to end** — networks validate against the input they were
  routed from, step down once and audit, every solenoid inside 18 AWG, every tee
  cheaper than its control, and the sample yard plans identically twice (the
  other three are pinned byte-for-byte by `grain.test.ts`).

## What still concerns me

1. **Madrona's tree zone shadows the mainline for 8 m**, and it is the one place
   the "no supply segment parallel within 1 m for more than 3 m" criterion does
   not hold. It is **not caused by this ticket**: measured on the pre-T-022-02
   control (`tapIn: false`) the same zone already did it at 7 m. What it is, is
   trench sharing (T-011-03) working as designed — the zone's spine follows the
   box-1-to-box-2 corridor on its way to trees the mainline happens to pass. The
   tee that would end it prices at 49.7 meter-equivalents against 29.1 for
   staying at the headworks, so the arithmetic refuses to buy it, and I did not
   want to override money with geometry. The test asserts the exception
   explicitly with that arithmetic beside it rather than skipping the zone. This
   is what the disposition note is about.

2. **The shadow rule is measured against the mainline trunk plus the zone's own
   spur, not against every spur on the plan.** Measured against all of them, two
   headworks zones (sample and madrona trees) come out failing purely because
   they share a spur's trench, which is a saving this planner works hard for.
   `mainlineLines(manifold, yard, { spurs: true })` exposes the stricter reading
   for anyone who wants it.

3. **A later zone cannot tee into an earlier zone's spur.** The candidate set is
   seeded from the trunk alone, so the pressurized line a plan grows during its
   own drip pass is not offered back. On these fixtures it changes nothing (the
   zones that would want it are all cheaper at the headworks by a wide margin),
   but it is a real limit and it would start to matter on a yard with many
   scattered beds.

4. **`pnpm vitest --run` (all three projects at once) is flaky on the wall-clock
   budget tests** — `profile-run.test.ts` and one `wfc.test.ts` timing
   assertion. This is contention, not a regression: with `tap-in.test.ts`
   removed entirely the same run fails the same tests *worse* (17283 ms against
   a 2400 ms budget, versus 4544 with it in). The server project on its own —
   which is what this ticket's verification names — is green and stable across
   four consecutive runs.

5. **The mainline can now be long**, which was not true before. `costOrigin`
   refuses any candidate past `PIPE_CLASSES.mainline.maxRunM` (100 m), and the
   spur is routed by the same `routeSupply` the trunk uses, so the run-length
   rail holds. But nothing re-checks the *total* mainline pressure budget across
   trunk plus spurs; on these fixtures the longest is 41.5 m, well inside it.
