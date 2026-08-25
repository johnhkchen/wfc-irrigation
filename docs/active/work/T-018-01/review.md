# T-018-01 — paint before planning

The page now paints the ground, the whole of the chrome and a busy chip before
anything is solved, and the plan then arrives a layer at a time with the main
thread handed back between every stage.

## What changed

**`src/lib/irrigation/plan.ts`** — `buildPlan`'s body became a generator,
`planSteps`, that `yield`s at the seams `profile.ts` already names. `buildPlan`
is now a four-line driver that drains it. This is the load-bearing decision:
"chunked" and "one-shot" are not two implementations to keep in step, they are
one run of one piece of code stopped in different places, so determinism is
true by construction rather than by test. Seams carrying a `PlanCommit` (heads,
pipes, drip, the finished plan) are the ones worth painting; the rest are
per-zone breathing room. Nothing here is async and nothing reads a clock.

**`src/lib/hydrate.ts`** (new) — the orchestrator. Drives `planSteps` one step
at a time, calling back with each commit and awaiting a `breathe()` that
arrives from outside, the way `profile.ts` takes its clock. Framework-free and
DOM-free: the tests run it in node with `() => Promise.resolve()`. Also holds
`HydrationStage` (`ground → heads → pipes → water → plants → settled`).

**`src/lib/planner.svelte.ts`** — `requestRebuild` now starts a staged
hydration instead of calling `buildPlan`. Additions:

- `stage`, and `whenSettled()` for callers that want the whole plan.
- `#breathe()` goes round a `MessageChannel`, not a timer. This matters: a
  nested `setTimeout(0)` is clamped to 4 ms and to a whole second in a tab
  nobody is looking at, which made a twenty-seam plan take twenty seconds in a
  headless browser. This was found the hard way — see "what bit me" below.
- `#hydration`, a counter: a re-lay asked for mid-flight overtakes the run
  under way, which commits nothing more.
- `series`, `heatmap` and `planting` hold their last value until their own
  stage lands, so a re-lay never blanks the plan and the fortnight is not
  simulated once per stage. A page that has never had a plan on it draws no
  heatmap at all rather than an all-zero one over fresh ground.
- `oneShotRequested()` / `?plan=one-shot` — the control the staged path is
  measured against: same generator, same plan, no thread handed back.

**`src/lib/components/PlanView.svelte`** — the busy chip is now "⏳ Planning
the pipes…" (icon + word, plain English) instead of "Laying pipe…", and the
heads / pipes / water layers carry `data-testid` hooks.

**`playwright.config.ts`** — the web server is `npm run dev`, not
`npm run build && npm run preview`. See "known limitations".

**`vite.config.ts`** — `testTimeout` for the client project.

Tests: `src/lib/hydrate.test.ts` (new, 11), `src/routes/paint-before-planning.e2e.ts`
(new, 5), plus a `paint before planning` block in `planner.svelte.test.ts`.
`planner.svelte.test.ts` and `PlanView.svelte.test.ts` had their frame-counting
`laid()` helpers repointed at `whenSettled()`.

## How it is tested

| Criterion | Evidence |
| --- | --- |
| First paint free of `buildPlan` | `planner.svelte.test.ts` → "mounts with nothing solved": after `new Planner()` returns, `stage` is `ground`, every layer is empty, the yard and zones are there. That state *is* the first render. |
| First paint carries ground, chrome, chip; no plan layers | e2e "paints the ground and the chrome before it plans anything" — reads the whole page in ONE turn of its own event loop (`firstPaint`), so nothing can land mid-assertion. |
| Staged hydration, layers as they land | e2e "fills the plan in: heads, then pipes, then the water"; `hydrate.test.ts` "commits the layers in the order the screen fills" and "walks the stages forwards, never back". |
| Consistent snapshots | `hydrate.test.ts` "hands out whole snapshots" — each commit equals the finished plan's own layer. |
| Interactivity during hydration | e2e "answers a layer chip while the plan is still going in": the click and the read happen in one task, so the response provably beat the next stage. Plus "puts the chip back up for a re-lay, and keeps answering". |
| Determinism unchanged | `hydrate.test.ts`: staged final state `toEqual` `buildPlan`'s, on the sample yard and the Madrona house, across seeds. |
| ≤ 1.15× one-shot | e2e "staging costs no perceptible time": **1.10×** (staged 4824 ms, one-shot 4389 ms), min-of-two after a warm-up. The number is written into the run's annotations. |

Suites: server 837/837, client 80/80, e2e 5/5, `pnpm build` exit 0.

## What bit me, and what I would watch

- **Timer throttling.** The first version breathed on `requestAnimationFrame`
  then `setTimeout(0)`. In vitest's headless browser that stalled hydration for
  minutes. `MessageChannel` is the fix and the comment in `#breathe` says why,
  because the next person will be tempted to "simplify" it back to a timer.

- **The 1.10× is not free, and I know where it goes.** Yielding only at the
  four commits measures 1.01×; yielding at every zone seam measures 1.10×. The
  ~450 ms difference is ~20 extra task boundaries at roughly a frame apiece.
  That is the price of the interactivity criterion, and I chose to pay it. Two
  things to know: the margin to the 1.15× gate is about 4 points, and the
  measurement runs against the **dev** server where the solve takes ~4.4 s. On
  a production build the solve is faster, the fixed per-seam cost is not, and
  the ratio would be worse. **If this gate ever tightens or the e2e moves to a
  built server, the fix is a time-budgeted yield** (skip the seam when little
  time has passed since the last one) rather than removing seams.

- **The mid-hydration e2e was flaky before I made it atomic.** An earlier
  version clicked through Playwright and then asked whether the heatmap had
  arrived; the plan finished during the round-trip. It now clicks and reads
  inside one `page.evaluate`. If that test ever flakes again, that is the
  property to preserve, not the assertion to relax.

## Known limitations

- **Playwright now runs against `vite dev`.** `npm run preview` serves the
  built worker, and the unused drizzle/libsql scaffolding (`src/lib/server/db`)
  throws `URL_SCHEME_NOT_SUPPORTED` on its own `file:` DATABASE_URL inside
  workerd, so **every page of the app returns 500 there** — this is
  pre-existing and unrelated to this ticket, and it is why the app had no e2e
  coverage before. CLAUDE.md says to leave the scaffolding alone, so I pointed
  the test server at `vite dev` instead, which is honest for an app that is
  `ssr = false` and runs every solver in the browser. It does mean the e2e no
  longer exercises the production bundle. Worth a ticket: either fix the
  scaffold's DATABASE_URL under workerd or delete the scaffold.

- **`vite.config.ts` and `playwright.config.ts` are shared config**, touched
  here for test-harness reasons. Both changes are commented in place.

- **Concurrency.** T-017-02 (the profile panel) and T-018-02 were both editing
  this tree during this ticket. T-017-02 shared `planner.svelte.ts` and
  `+page.svelte` with me; I held my commit of `planner.svelte.ts` until
  T-017-02 landed, and the two changes compose (a profiled run still collects
  its span tree, now across the staged path). T-018-02 has in-flight edits to
  `plan.ts`; my `plan.ts` work was committed before theirs began and I have
  deliberately left `plan.ts` out of my later commits so as not to sweep their
  uncommitted line into mine. **Mid-ticket I ran `git checkout -- plan.ts` and
  discarded that line; I noticed immediately and restored it byte-for-byte, and
  verified with `git diff HEAD`.** If T-018-02 reports a lost edit in
  `plan.ts`, that is the window to look at. The DAG is missing edges here:
  T-017-02 and T-018-01 both own `planner.svelte.ts`, and T-018-01 and T-018-02
  both own `plan.ts`.

- **Svelte MCP tools** were not available in this session, so the ticket's
  "use the svelte MCP tools if available" is unmet by absence.

- `pnpm check` still reports the pre-existing scaffold noise (thousands of
  errors under `.svelte-kit/output`, the demo/better-auth routes, and one
  `HTMLButtonElement`-vs-`Response` clash in `planner.svelte.test.ts` that
  predates this ticket). No new error lands in any file this ticket touched.
