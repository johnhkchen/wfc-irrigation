# T-017-01 — spans in the engine

## What this attempt found, and did

The ticket arrived already in Review, so the first job was to read what was
committed. `fa542f4` had landed `profile.ts` — the module itself, well shaped
and complete — and nothing else. None of the rest of the acceptance criteria
was in the tree: `buildPlan` took no profiler, nothing was spanned, `#lib` did
not re-export the surface, and there were no tests at all. That is a real
defect against the ticket rather than a matter of taste, so this attempt
implemented the remaining work rather than passing an empty Review.

`profile.ts` itself was left exactly as committed; nothing in it needed
changing.

## Files

**Created**

- `src/lib/irrigation/profile.test.ts` — 12 tests (below).

**Modified**

- `src/lib/irrigation/plan.ts` — `PlanOptions.profiler`, defaulting to
  `NOOP_PROFILER`, and the spans `buildPlan` drives directly: `lay heads: <zone>`
  per sprinkler zone, `route, first look: <zone>` for the cold drip pass,
  `route: <zone>` for the shared-ground pass, `cut the valves`,
  `place the boxes and route the mainline`, `lay the laterals`,
  `walk the ladder: <stationId>` per station, and `the water report` around
  `analyze`. A small `zoneLabels` helper turns `z-bed` into `fence bed` and
  disambiguates two zones that share a name by appending the zone id, so a span
  name is unique per zone as the ticket asks.
- `src/lib/irrigation/remediate.ts` — an optional `profiler` on both ladder
  option shapes. Each rung is its own span (`rung: re-feed`, `rung: upsize`,
  `rung: split the valve`), with `materialize the parts` and `hydraulic audit`
  underneath them.
- `src/lib/irrigation/materialize.ts` — `MaterializeOptions.profiler`, wrapping
  the taut/snap block as `pull the runs taut`. Repeated siblings merge, so the
  run loop reads as one row rather than hundreds.
- `src/lib/irrigation/laterals.ts` — `materializeLaterals` takes an optional
  profiler and hands it down to `materialize`.
- `src/lib/irrigation/bom.ts` — `billOfMaterials` takes an optional trailing
  profiler; one span, `the bill of materials`.
- `src/lib/irrigation/biomes.ts` — optional trailing profiler on
  `buildSuitability` and `collapseBiomes`; spans
  `what grows where: the suitability field` and
  `what grows where: collapse the mosaic`.
- `src/lib/index.ts` — `#lib` re-exports `NOOP_PROFILER`, `ROOT_SPAN`,
  `makeProfiler`, `report` and the five types.

**Deleted** — none.

## How the spans are placed

The rule the ticket sets is that solvers do not read a clock; they get wrapped.
That holds: no solver takes a profiler as an ingredient in any decision, and the
only functions that gained one are the orchestration seams — `buildPlan`, the
remediation ladder, materialization, the BOM, and the biome pass. Every one
defaults to `NOOP_PROFILER`, whose `start` returns a single shared frozen thunk,
so an unprofiled run costs a property read and no allocation per span.

Two notes on judgment calls a reviewer may want to check:

- **BOM and biome inference are not reachable from `buildPlan`.** They are
  driven by `planner.svelte.ts`, which T-017-02 owns. Rather than leave those
  two stages unspannable, they take an optional profiler of their own, so
  T-017-02 can hand the same profiler to all of them and get one tree. That is
  the only way both this ticket's span list and that ticket's UI can be true at
  once without this attempt editing files T-017-02 is going to rewrite.
- **The taut pass is spanned where materialization runs it.** `withTautMeters`
  is also called inside `wfc.ts`, `strips.ts` and `steiner.ts` while they price
  candidates; those calls are inside the `route: <zone>` span's own time rather
  than named separately. Naming them would mean handing a profiler to three
  solvers, which is what the ticket says not to do.

## Tests

`src/lib/irrigation/profile.test.ts`, 12 tests:

- **Span tree** — nesting by call order; siblings sharing a name add up (21 ms
  over three laps of a 7 ms fake clock); `selfMs` + children == `totalMs` at
  every node, and `selfMs` never negative; a span ended twice is counted once;
  a span still open reports the time it has run so far.
- **`report`** — the longest path is the dearest root-to-leaf chain, not the
  deepest one (hand-built tree, so the answer is known rather than timed); a
  bare root answers with itself.
- **`NOOP_PROFILER`** — `start` returns the identical thunk every call (the
  no-allocation guarantee, asserted by identity), and the object is frozen.
- **Purity** — a grep over every non-test `.ts` under `src/lib/irrigation/`
  asserting no `performance` or `Date` token outside `profile.ts`, plus a
  second test that strips comments from `profile.ts` and asserts the words
  appear only in prose.
- **Determinism** — `buildPlan` on the sample yard with `NOOP_PROFILER` versus
  a counting fake clock, compared as serialized JSON: byte-for-byte identical.
  The same test then asserts the expected span names really were collected and
  that `longestPath` has depth, so a green run cannot mean "nothing was
  measured".

## Verification

- `pnpm vitest --project=server --run` — 807 passed, 3 failed, all three
  wall-clock timeouts (`laterals.test.ts`, `one-way-in.test.ts`,
  `plan.test.ts`) on a loaded machine running 54 files in parallel. Re-run in
  isolation, those three files pass: 3 files, 55 tests, 38.9 s. No assertion
  failed anywhere in the suite.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no errors in
  `src/lib/irrigation/**` or `src/lib/index.ts`. The remaining output is the
  pre-existing scaffold noise CLAUDE.md documents (the unused auth/db/demo
  scaffolding and typechecked `.svelte-kit` build output).
- `pnpm exec prettier` — all touched files formatted, tabs.
- No new npm dependencies.

## Open concerns

1. **The suite's timing headroom is thin.** Those three tests carry 30–60 s
   budgets and time out when the box is busy; they are not new, this change does
   not touch their code paths, and the added `profile.test.ts` plans the sample
   yard twice, which adds load of its own. Nothing here is a correctness
   problem, but a reviewer running the suite alongside anything else should
   expect the same three names. If it becomes a nuisance the honest fix is a
   larger budget or fewer parallel workers, not a faster solver.
2. **`report`'s longest path adds the root's own `totalMs` into every chain's
   sum.** That is a constant across chains so it never changes which chain wins,
   and the root is reported as the first step by design — worth knowing before
   anyone reads the number as "the cost of this chain".
3. **T-017-02 inherits three entry points, not one.** `buildPlan`,
   `billOfMaterials` and the biome pair each take their own profiler. That is
   deliberate (see above) but it means the panel has to hand the same instance
   to all of them to get a single tree.

Nothing here needs human attention before completion.
