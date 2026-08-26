# T-026-01 — settle the new ground

The working tree arrived carrying a session of operator-built engine changes,
uncommitted, with 38 server tests red. The tests now pin what that code does,
and the code itself is sealed into history alongside them.

**`pnpm vitest --project=server --run` → 77 files, 1340 tests, all green.**
No test deleted, none skipped. `pnpm exec tsc --noEmit` reports exactly the
baseline set of pre-existing scaffold errors and not one more. Everything is
prettier-clean (tabs). No new npm dependencies.

## What changed

### Deleted (session scratch, as the ticket asked)

`zz-spurs.test.ts`, `zz-wiggle.test.ts`, `zz-notes.test.ts`. There was no
`zz-scratch.test.ts` in the tree.

### Engine (two files, both minimal)

- **`laying.ts`** — removed `nearOrInside`, dead since the session took the
  sleeve band off hard standing, and the two imports that went with it. It was
  a hard `eslint` error (`no-unused-vars`). Also rewrote rule 2 of
  `layingContext`'s doc, which still said "hard standing means a sleeve" over
  code that returns `surface`. No behavior change.
- Everything else in `src/lib/irrigation/` is the operator's session code,
  committed unchanged.

### The three operator decisions

1. **Straight beats curve-hugging** — `route-in-the-open.test.ts`'s crescent
   walk pair is rewritten. "Stays within a trench width of the walk's offset
   curve for 70% of its length" is gone; in its place, the shipped run's
   `installerScore` ≤ the curve-hugging control's, and zero right-angle kink
   pairs.
2. **Drip on layable ground** — every "stays on ground that may be dug"
   assertion over a DRIP network now asks `isLayable(p, yard, true)`:
   `deterministic-supply.test.ts` (split by `drip` flag so pressurized nets
   keep `isDiggable` verbatim), `steiner.test.ts` (asks each input's own
   `surfaceCross`), `straight-through.test.ts`, `fixtures/madrona-yard.test.ts`
   (split into a pressurized loop and a drip loop).
3. **Remote boxes still pay somewhere** — every board fixture's drip zone
   flipped to the headworks once near-slab meters stopped being sleeved, so
   `tap-in`, `manifold`, `tap` and `deterministic-supply` are re-pinned to
   that, and **a constructed `farLawn` fixture was added to
   `tap-in.test.ts`**: 40 m of plain lawn, tap at one end, three tree wells at
   the other, a shed in the middle for the main to go round, **no paving
   anywhere**. Its zone tees in at ~37 m along the mainline — well past the 25 m
   floor the ticket set — and beats the headworks by more than the assembly
   costs, with the arithmetic in its note. It also carries the "a box over a tee
   is a station like any other" suite, which no longer had a remote box on the
   sample yard to inspect.

### The rest of the re-pins

Each carries a one-line comment naming the session change that moved it.

| File | What moved |
| --- | --- |
| `laying.test.ts` | new context table: low-pressure inside hardscape = `surface`, lawn = `sleeve`, pressurized = `dig` unchanged (split into its own test) |
| `wfc.test.ts` | drip mask is `layableMask`; differences are exactly paving cells within `SURFACE_CROSS_REACH_M` of an edge; validator says "no line may cross"; sampling budget 24 → 48 |
| `the-trident.test.ts` | the straightened tree takes every sample front lawn; **added a `hilly` upper-lawn describe**, the one board where a trident still wins |
| `one-way-in.test.ts` | `z-back-s3` stopped moving; no shape-change exemptions left |
| `when-a-tree-falls.test.ts` | install-cost band 8% → 11%; nothing pays the 1.6× "knowingly" any more |
| `no-run-too-long.test.ts` | the rung-3 split now strands one valve (see concerns) |
| `taut.test.ts` | materialized meters exact → within 5 mm over 80 m |
| `the-last-eighteen-inches.test.ts` | zigzag control 4 corners → 2 |
| `grain.test.ts` | all four plan digests, repointed **once, at the end**, with a paragraph naming the four session changes behind them |

## How it is tested

The suite is the test. Beyond re-pinning, four claims were strengthened rather
than softened:

- the new drip mask is checked cell by cell against `isLayable`, and every cell
  where it differs from the old kind-only mask is proved to be paving inside
  `SURFACE_CROSS_REACH_M` of its own edge — structures are re-checked as still
  impassable;
- the `farLawn` fixture asserts the tee-in wins by more than `TEE_IN_ASSEMBLY`,
  not merely that a box exists;
- `tap.test.ts` now pins that the tee-in pass is a **no-op** on the sample yard
  (wire identical with the pass off) rather than just comparing two numbers;
- the madrona/crescent smoke test now requires the arithmetic to have been
  written down for *every* drip zone, whichever way it landed.

## What still concerns me

Four things, in the order I would look at them.

1. **A valve ships with no run at all.** `no-run-too-long.test.ts` rung 3: the
   pressure ladder's split lands `z-strip-s2` with a single head standing on
   its own valve box's cell. The router is asked to join a cell to itself, has
   no two cells to make a tree from, and returns `null`; the lateral records
   "No run from the valve reaches…". The plan audits green around it. I pinned
   this precisely — one stranded valve, one head, head cell equals box cell —
   rather than soften the test, but **a plan that hands somebody a valve with no
   pipe on it is a plan with a hole in it**, and no criterion named it so I did
   not touch the engine. Worth a ticket.
2. **Two sample drip zones now shadow the mainline.** `z-bed` and `z-trees`
   both leave the headworks, and the first ~6 m out of the headworks is the
   corridor the mainline itself takes, so each sits within a meter of the line
   past the 3 m `SHADOW_RUN_M` threshold. I added them to the same documented
   exception madrona's `z-trees` already had, with the refused-tee arithmetic
   quoted (124.7 vs 122.4 and 49.4 vs 29.2). The shadow check still has teeth —
   the test below it hands the checker a mainline laid along a supply and it
   fires — but three of the board's exceptions is more than one, and the rule is
   drifting toward "except where it happens".
3. **The trident almost never wins now.** Across all four board fixtures
   exactly one lateral still ships as a trident (`hilly z-upper-lawn-s2`). The
   honest junction settle straightened the free-space tree that much. That may
   be the right answer, but T-024-02's shape is now nearly dead code on real
   yards, and that is a product decision rather than a test one.
4. **Two small numeric drifts I widened rather than chased.**
   - `the-trident.test.ts` "costs no more than the Steiner-only control" went
     from strict to within the 1% tie band. Cause is real and traced:
     `routeLaterals` runs the feed-point pass *after* the shape duel, through
     the same `route` options, so the trident-enabled arm can settle on a
     different feed point and land ~1 m of grid tubing apart from the control on
     identical taut geometry (317.59 vs 316.89 on `z-front-s1`). The duel itself
     still never ships the dearer of its two shapes.
   - `taut.test.ts` "bills the same meters" went from exact to within 5 mm over
     80 m. The new `plannedRun` chains a cell-run across several planned legs
     and folds hairpin stubs; the fold leaves the fence bed's header and strips
     meeting about a millimeter off the run's own corners.
   Neither is large. Both are places where an invariant stopped being an
   identity, which is the kind of thing that only ever gets looser.

Two smaller notes: `when-a-tree-falls`'s madrona note reads
`z-back-lawn-s1 goes round plum … for 41.0 m more trench` to save 2.4 m under a
tree — the "more trench" figure is measured against the risk-blind *grid*
route, so it is mostly an open-vs-grid difference wearing a tree-risk label. And
`src/lib/irrigation/analysis.test.ts` is untracked, green, and named by neither
the ticket nor the scratch list, so I left it alone; it may want committing by
whoever added it.

`pnpm lint` has 10 pre-existing `no-unused-vars` errors in files this ticket
does not own (`plan.ts`, `strips.ts`, `steiner.ts`, `open-tree.ts`, `wfc.ts`,
and three test files). I fixed only the one the session itself created, in
`laying.ts`.

## Commits

Nine, all through `lisa commit-ticket`:

```
15778a6  seal the session's engine
0e390d8  the four plan digests, repointed once at the end
5b19bcf  the trees, re-priced
03d5317  the honest junction settle, followed through
9489aac  the straightened tree takes the front lawns
1c99ed3  the drip mask lets a line across the paving
8b89fa1  beside the crescent walk, straight beats hugging
840d685  the new laying table
6cf6ace  drip answers isLayable, and the tee-in that still pays gets a yard
```

The engine seal is last on purpose: the tests describing that code are already
in history above it, so nothing in the branch describes behaviour that is not
also recorded.
