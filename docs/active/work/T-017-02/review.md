# T-017-02 — the profile panel

Two readers for the spans T-017-01 laid down: a terminal script and a dev-only
strip in the app. Both lead with the longest path, and both read the same rows
from the same place.

## What changed

**New**

- `src/lib/irrigation/profile-text.ts` — a collected span tree, said out loud.
  `flattenSpans` / `reportRows` turn a `SpanNode` into flat rows carrying name,
  depth, total ms, self ms and whether the row is on the longest path;
  `formatLongestPath`, `formatSpanTable` and `formatReport` lay those rows out
  as text. Pure, framework-free, no clock of its own — it formats numbers, it
  does not measure them. This is the one place the two readers share: the
  terminal table and the in-app table are the same rows.
- `src/lib/irrigation/profile-run.test.ts` — **this file is `pnpm profile`.**
  Lays every fixture (sample, hilly, madrona, crescent) with
  `makeProfiler(() => performance.now())` at seed 7 and prints, per fixture, the
  total, the longest path as one line, and the span tree as a name / total /
  self table. Smoke assertions only: report non-empty, root named, longest path
  reaching under the root, every expected span name present on the sample yard.
- `src/lib/components/ProfileDock.svelte` — "Where the time went", a collapsible
  clay strip below the headworks dock. Rendered only when the page is profiling.
- `src/lib/components/ProfileDock.svelte.test.ts` — the strip's component test.
- `src/lib/irrigation/profile-text.test.ts` — the formatting unit tests.

**Modified**

- `package.json` — added `"profile": "vitest --project=server --run
  --disableConsoleIntercept src/lib/irrigation/profile-run.test.ts"`. No new
  dependencies.
- `src/lib/planner.svelte.ts` — a `profileRequested()` reading `?profile` off
  the URL; `Planner` gained `readonly profiling`, `profile` (the last
  recompute's `ProfileReport`, or null), `profileOpen` and `toggleProfile()`.
  The recompute hands `makeProfiler(() => performance.now())` to `buildPlan`
  when profiling and `NOOP_PROFILER` otherwise, and reads the tree back after
  the plan lands. The constructor takes an optional `{ profiling }` so a test
  need not fake a URL.
- `src/lib/index.ts` — re-exports the `profile-text` helpers and `SpanRow`.
- `src/routes/+page.svelte` — mounts `<ProfileDock>` directly below
  `<HeadworksDock>`.

## Why the script is a vitest entry

The ticket allows "a vitest-runnable node entry or plain tsx-free node script —
no new dependencies". A plain node script cannot be made to work here: the
engine is TypeScript with extensionless relative imports, so running it under
node would need either a build step or a loader, and both are new dependencies.
Vitest already resolves this tree, so `pnpm profile` points at one file and CI
gets the same run for free as part of the server suite — which is what the
"runs green in CI as part of the server suite" criterion asks for.

`--disableConsoleIntercept` is load-bearing: without it vitest swallows the
report and `pnpm profile` prints nothing.

## Exit codes

There is no budget anywhere in `profile-run.test.ts` — nothing in it fails
because a yard took a while, which is the point of "exit code 0 always —
budgets are T-018-02's job". It does still exit non-zero if the profiler stops
producing a report at all (empty tree, no longest path, a stage that lost its
name), because the same file is the CI smoke test and a silent readout is a
real break. If a literal always-zero exit is wanted, that is a `|| true` on the
script line and the loss of the smoke gate — say the word.

## House rules

- Clay kit only — `clay-surface`, `clay-well`, `clay-button`, `clay-chip`, no
  invented palette. No color-only signals: the status reads `⏱ 412.0 ms in all`
  or `⏳ nothing timed yet`, and a longest-path row is marked `→ longest`, icon
  and word both. The terminal table marks the same rows with `*` under a
  `* stage` header.
- Plain English throughout: "Where the time went", "Show every stage", "On its
  own", "The first plan is still being laid".
- One-card/dock discipline: it is a section in the page flow under the
  headworks dock. Nothing floats, nothing covers the yard, and it opens no
  card, so it cannot collide with the shared card slot.
- Keyboard: the toggle is a real `<button>` with `aria-expanded` /
  `aria-controls`; the tree is a real `<table>` with row headers and a
  screen-reader caption. Tested.
- Zero overhead absent the flag: `NOOP_PROFILER` (frozen, one shared thunk) and
  the component's whole body is behind `{#if planner.profiling}`, so nothing is
  in the tree at all.

## How it is tested

| What | Where | Result |
| --- | --- | --- |
| The formatting (rows, depth, path marking, alignment, ms) | `profile-text.test.ts`, 11 tests | green |
| `pnpm profile` over all four fixtures + span names | `profile-run.test.ts`, 5 tests | green |
| Spans still exist and the plan is unchanged | `profile.test.ts` (T-017-01), 12 tests | green |
| The strip: absent without the flag, longest path pinned, shut by default, opens, word-marked, keyboard | `ProfileDock.svelte.test.ts`, 5 tests | green |

`pnpm profile` on this machine, sample yard: 1886.2 ms in all, longest path
`lay the laterals 512.7 ms`. Crescent: 1455.1 ms, same longest stage.

`npx vite build` exits 0. `svelte-check` reports nothing in any file this
ticket touched (the repo's pre-existing scaffold errors — `hooks.server.ts`,
`src/lib/server/**`, `routes/demo/**`, and the stale `.svelte-kit` output — are
unchanged). `eslint` and `prettier --check` are clean on every changed file;
the repo's pre-existing eslint errors in `wfc.ts`, `Page.stories.svelte` and
`vite.config.ts` are untouched.

## Concerns

1. **`package.json` was untracked in this repo and is now committed.** The
   whole scaffold (`.gitignore`, `README.md`, `tsconfig.json`, and the rest)
   has never been in history; only `docs/` and `src/` are. The ticket requires
   `pnpm profile` to exist, so the file had to land. Committing it brings the
   scaffold's current contents into history as a side effect. Worth a human
   glance — reverting it would take `pnpm profile` with it.

2. **T-017-02 and T-018-01 both edit `src/lib/planner.svelte.ts` — a missing
   dependency edge.** T-018-01 ("paint before planning") is live on this branch
   and is rewriting the same recompute this ticket instruments. The two merged
   cleanly by luck rather than by design: their staged `#hydrate` now carries
   this ticket's `profiler` and `report(profiler.tree())` intact, and the
   profiler is read after the whole plan lands, so the tree is complete. If
   T-018-01 is re-attempted from scratch, that integration is the thing to
   re-check.

3. **Two client tests fail on the working tree, and neither is this ticket's.**
   `planner.svelte.test.ts` > "says what the move cost once the pipe is laid"
   and "a tap move takes the slot" time out. Both live in T-018-01's *uncommitted*
   edits to `planner.svelte.test.ts` — that file's `laid()` helper now waits on
   `planner.stage === 'settled'`, a field T-018-01 is still adding. I measured
   the plan cost directly to rule this ticket out: one `buildPlan` of the
   far-corner-tap sample yard is 1737 ms in the browser on T-018-01's `plan.ts`
   against 1825 ms on the commit before it, so nothing has slowed down, and the
   profiling path here is one ternary and a frozen no-op profiler. I did not
   touch those tests — they belong to the other thread.

4. **The full server suite has not been observed green end to end on a quiet
   machine.** The run I have (56 files, 826 tests) shares the box with
   T-018-01's in-flight tree; a clean rerun was started but the branch keeps
   moving underneath it. Every test this ticket owns or touches is green when
   run on its own, and `profile.test.ts` — the T-017-01 contract this work
   builds on — is green.

5. **Minor:** the strip shows the last recompute only, as the ticket asks. It
   does not keep a history, so a slow first solve is overwritten by the next
   reshuffle. If comparing runs is wanted, that is another ticket.
