# T-024-02 — the trident — Review

## What this attempt did

Generation 1 wrote and committed the whole implementation, then died before it
could write Review. Nothing in the tree was left half-finished: the three
commits below are complete units and the working tree carries no uncommitted
ticket-owned change. This generation's job was therefore verification, not
authoring — confirm the committed work meets the acceptance criteria, and
produce the handoff. No source file was changed in generation 2.

Commits on the branch for this ticket:

- `7179665` — the open plan's rasterizer, exported so a constructed shape can use it
- `82b0ee9` — the trident router itself
- `2f009bd` — the duel, the repointed tests, and the trident's own test file

## Files

**Created**

- `src/lib/irrigation/trident.ts` (1131 lines) — `routeTrident(input, opts):
  DripNetwork | null`, pure and rng-free. Spine along the zone's principal
  bearing through the T-016-02 feed point, branches square off it on the head
  lattice spacing, each branch extended only as far as its last swing-reachable
  head, empty branches pruned, one spine per rectangular limb on L-shaped
  ground joined once. Also exports `teeSpacingCov` (the tie-break statistic)
  and the tuning constants `BRANCH_COLUMN_TOLERANCE_M`, `SPINE_REACH_M`,
  `TRIDENT_CONFIRMED`, `TRIDENT_ATTEMPTS`, `TRIDENT_ROWS`.
- `src/lib/irrigation/the-trident.test.ts` (565 lines, 36 tests) — the ticket's
  own teeth.

**Modified**

- `src/lib/irrigation/steiner.ts` — new `bestOfShapes()` runs the duel and
  `SupplyRouteOptions.trident` opts a caller into it; the router note now names
  the trident when it ships. Both scores and the winner land in `notes`.
- `src/lib/irrigation/laterals.ts` — `LateralOptions.trident` (default true);
  every station's lateral run offers the second shape.
- `src/lib/irrigation/plan.ts` — drip supply spines pass `trident: true`.
- `src/lib/irrigation/open-tree.ts` — the free-space rasterizer exported so a
  constructed shape can be validated on the same grid.
- `src/lib/irrigation/{deterministic-supply,grain,one-way-in,route-in-the-open,the-last-eighteen-inches}.test.ts`
  — repointed for the new note text and the extra candidate.

**Deleted** — none.

## Acceptance criteria against evidence

- **`routeTrident` shape and refusals** — `the-trident.test.ts` covers the tree
  shape, per-head swing reach, spine-plus-square-branches geometry, pass count
  ≤ branches + 1 per limb, even tee spacing from the lattice, seedless
  reproducibility, the split-by-a-walk L case (one spine per limb, joined once,
  no pipe on the walk), and the three refusals (no ground, nothing to water,
  undiggable source). Distances are asserted to come from `SWING_PIPE_MAX_M`
  and nowhere else.
- **Selection** — trenched laterals and trenched drip spines choose best-of by
  the pass-aware `installerScore`; winner and both scores are in `notes`.
- **Tie-break only** — `SHAPE_TIE_BAND = 0.01` in `steiner.ts:1481` quotes the
  T-021-02 operator ruling verbatim in its doc comment and spends it on
  nothing but which of two near-equal bills ships. Outside the band the bill
  decides and the coefficient of variation is written down as information only.
  A test pins that the band is used as a tie-break and nothing more.
- **Sample yard teeth** — front lawns ship tridents, cost no more than the
  Steiner-only control station by station, lay as spine plus straight parallel
  branches, fall their tees more evenly than the tree they beat, and swing
  every head in. Where Steiner legitimately wins a zone the test pins that
  zone's reason from the notes instead, as the ticket allows.
- **Kidney lawn** — stays free-form: the test asserts the trident candidate is
  built, loses, and that the note says by how much.
- **Hydraulics** — the parameterized yard suite re-runs audits, step-down,
  portal count, mainline contact, junction spacing (T-023-02) and per-seed
  determinism across the sample yards with the trident on.
- **Rendering / copy** — no renderer change; the shipped note reads "one spine
  down the grain of this ground with straight branches square off it".

## Verification actually run

- `pnpm vitest --project=server --run --maxWorkers=4` — **74 files, 1233 tests,
  all passing**, 137 s. Output kept at
  `/private/tmp/claude-501/.../scratchpad/full-run.txt`.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — exit 0. The only
  complaint is the pre-existing scaffold one CLAUDE.md documents
  (`"types" was overwritten. It must include "$app/types"`).
- `pnpm exec prettier --check` on all six changed/created source files — clean,
  tabs.
- No new npm dependencies; `package.json` is untouched by all three commits.

**One thing a human should know about the test run.** An unbounded
`pnpm vitest --project=server --run` on this machine did not finish honestly:
it took 4.9 hours, never scheduled 9 of the 74 files, and reported 54 failures
that were all `[vitest-pool]: Failed to start forks worker` / `Timeout waiting
for worker to respond` — worker startup starving under a default fork count on
a loaded box, not assertions. Capping at `--maxWorkers=4` runs the same suite
green in 137 seconds. This is a pre-existing property of the suite's size, not
something T-024-02 introduced, but it is a real trap for the next person and
for CI: **run this project's server suite with a bounded worker count.**

## Concerns for the reviewer

1. **The `doublesBack` veto is a rule the ticket did not ask for.**
   `bestOfShapes` refuses a trident that runs beside itself for more meters
   than the Steiner tree it is challenging, "whatever it prices". The reasoning
   in the comment is sound — `PARALLEL_RUN_PENALTY` charges by the pair of
   cells, so a constructed layout can lay a long branch one cell off the spine
   for a handful of penalty and price well while being a shape nobody digs. But
   it is a third selection criterion beside cost and the tie-break, and it is
   not in the acceptance criteria. If the operator wants selection to be cost
   plus the T-021-02 tie-break and nothing else, this is the line to argue
   about.
2. **`trident.ts` is 1131 lines and carries five tuning constants**
   (`TRIDENT_CONFIRMED`, `TRIDENT_ATTEMPTS`, `TRIDENT_ROWS`,
   `BRANCH_COLUMN_TOLERANCE_M`, `SPINE_REACH_M`). They are documented at their
   definitions, but they are search knobs, and search knobs picked against the
   sample yards are the usual place a constructed router turns out to be
   overfitted. Any new yard shape is worth watching.
3. **The approach walk is borrowed, not planned.** The trident reuses the
   Steiner run's approach from the source to the spine on purpose (so the duel
   is fought over the ground actually in dispute, and so trench sharing is not
   thrown away). It means the trident is never evaluated with an approach of
   its own; on a zone where a different approach would suit a spine better,
   this understates the trident. Deliberate and documented, but a real
   limitation.
4. **Generation 2 authored no code.** The verification above is this
   generation's contribution. A reviewer wanting a second pair of eyes on
   generation 1's design decisions should read `trident.ts` directly — it is
   heavily commented and the comments carry the reasoning.

No TODOs, no dead code, and no ticket-owned file left staged, modified, or
untracked.
