# T-026-04 — count the bearings

## What changed

**`src/lib/irrigation/passes.ts`** — the term itself.

- `BEARING_FAMILY_COST = 3` and `FREE_BEARING_FAMILIES = 2`, each with the
  arithmetic for why: a re-sight is cheaper than a setup (the setup happens
  anyway) and a long way under a tee, and the orthogonal pair every yard lays
  pipe in is free because charging it would move no comparison.
- `bearingFamilies(passes, toleranceDeg = PASS_BEARING_TOLERANCE_DEG)` →
  `BearingFamily[]` (`bearingDeg`, `passes`). Each pass is read by its chord,
  folded mod 180, sorted, then swept: a bearing joins the family in hand while
  it stays within the tolerance of that family's **first** member, which is the
  same anti-creep guard `splitPieces` puts on a pass and makes every family span
  no more than the tolerance. The 0/180 wrap is closed at the end by merging the
  last family into the first where their union still fits inside the tolerance.
- `bearingFamilyCostM(passes, familyCost, free, toleranceDeg)` — the price,
  shaped like `passCostM`.
- `digDayNote` now ends the trench-run line with `, every cut on two bearings`,
  so the T-024-01 dig-day lines (audit report, parts list, `digDayLines` per
  island) say it in plain words.

**`src/lib/irrigation/wfc.ts`** — wiring.

- `PriceList` gains `bearingFamily`; `INSTALLER_PRICES` charges
  `BEARING_FAMILY_COST`, `SURVEYOR_PRICES` charges 0.
- `passPrice` → `machinePrice`: it now cuts the passes **once** and reads both
  the setups and the families off that one list, so the two can never disagree
  and the score costs no extra pass decomposition. Same yard gate as before —
  no yard, no charge.
- `scoreTerms` names the term when it is nonzero, as the ticket asks. See the
  concern below.
- The `installerScore` doc carries the new paragraph; four stale `passPrice`
  references in comments were renamed with it.

**`src/lib/irrigation/count-the-bearings.test.ts`** — new, 17 tests.

## One judgement call worth reading

**A pass too short to machine carries no bearing.** A cut under
`MIN_MACHINE_PASS_M` is priced as hand work already (`SHORT_PASS_FACTOR`), and
nobody drives two pegs and pulls a string for twenty centimeters of trench.

This is not decoration. Charged over every pass, the term read the hilly yard's
trident — a clean spine with square branches — as **thirteen** directions,
because a run traced onto a raster ends in jogs of 0.19 m, 0.25 m, 0.33 m each
on a bearing of its own. It priced that trident 38.78 m-equivalent dearer and
the shape stopped shipping. Counting only the cuts a machine is actually aimed
along, the same trident reads two families and ships exactly as before.

It is documented at length on `bearingFamilies` and covered by a test
(`does not call a stub somebody digs by hand a bearing`).

## How it is tested

`src/lib/irrigation/count-the-bearings.test.ts`:

- **The shape**, on constructed pass lists: the tolerance is the pass
  tolerance; a pull and its reverse are one family; the 0/180 wrap closes at 2°
  and does not at 15°; a fan of `[0, 10, 20, 30]` is two families and not one;
  the answer does not depend on arrival order; a bearingless cut is left out.
- **The price**: the constants and their ordering against `PASS_SETUP_COST` and
  `TEE_COST`, the per-list values, the free pair, and `scoreTerms` naming it on
  one list and not the other.
- **The calibration, proven**: every lateral the sample yard ships uses ≤ 3
  bearing families (all six are on 2, so all six are charged nothing).
- **The near-tie, twice.** Two `DripNetwork`s planned in the open serve the same
  three points — a valve and two ends — differing only in where the tee is put.
  Both are three machinable passes, one tee, no crosses, nothing parallel, and
  the same deepest band, so only the meters and the bearings can separate them.
  - *Square* (two bearings, 18.00 m) vs *splayed* (three bearings, 17.27 m):
    the splayed layout is genuinely cheaper before the term, by 2.19 — under one
    family's price — and the charge flips it by 0.81.
  - Stretched so the splayed layout saves 5.14 m (15.4 m-equivalent, more than
    a whole `TEE_COST`): the third bearing is charged and the comparison does
    not budge. The term nudges; it does not overrule hardware.
- **The words**: the dig-day note says `every cut on N bearings`, spelled the
  way it is spoken, singular for one, and the per-island lines carry it.

Full verification, all from the repo root:

- `pnpm vitest --project=server --run` — **1417 passed, 0 failed** (80 files).
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — 11 errors, all
  pre-existing scaffold noise (`hooks.server.ts`, `lib/server/auth`,
  `routes/demo/*`, two `.svelte.test.ts` files). None in `src/lib/irrigation`.
- Prettier-formatted with tabs. No new npm dependencies. No `Math.random`.

## Pinned scores re-pointed, and why

Five assertions moved, all traceable to **one flip**: on the sample yard,
`z-back-s3`'s open plan cut that lawn on **five** bearings against the grid
comb's two. It led by 2.81 m-equivalent before this term (24.06 m laid against
28.00 m) and trails by 6.19 after. That is a genuine near-tie broken toward
fewer directions — the exact behaviour the ticket specifies — but it is also the
one thing in this change a human should look at, because two of the five
assertions are earlier tickets' *property* gates rather than pinned numbers:

1. `one-trench-many-pipes.test.ts` — "comes in under what T-026-02 left them
   at": **315.5 → 319.5 m**. The 3.9 m T-026-03 won on the sample yard came from
   this one valve, and it bought them with three extra string lines. Priced
   whole, this term says that was the wrong trade. The bound still points the
   same way; what moved is what a meter is weighed against.
2. `one-trench-many-pipes.test.ts` — "ships continuous runs where a
   shape-carrying router will take the ground": floor **2 → 1**. Still a floor,
   not an equality; the shape-carrying router now has to lay its meters on few
   enough bearings to keep them.
3. `one-way-in.test.ts` — the set of stations the portal moves loses
   `z-back-s3` (a comb comes onto its lawn once by construction, so the rule
   costs it nothing).
4. `one-way-in.test.ts` — the run that comes out *cheaper* for being held is
   `z-front-s1` rather than `z-back-s3`.
5. `grain.test.ts` — all four byte-for-byte plan digests, with the usual
   paragraph naming the one cause.

Each carries its one-line why at the assertion.

## What still concerns me

- **(1) and (2) above are the real question for a reviewer.** They are not
  pinned numbers being re-measured; they are gates T-026-02 and T-026-03 set to
  say "the laterals dig less trench" and "the shape-carrying router keeps
  ground". This ticket's term, applied honestly, takes a piece of both back on
  the sample yard. I believe that is correct — four meters of pipe against three
  string lines is a trade an installer would refuse, and the numbers say the
  comparison was inside one family's price either way — but it is a
  cross-ticket judgement, not an arithmetic one, and I am flagging it rather
  than burying it in a comment. Nothing here weakens `validateNetwork`, and no
  yard lost a route.
- **`scoreTerms` names a term its own number does not contain.** The ticket asks
  for the term to be named when nonzero; the existing comment right below
  explains why the pass setups are deliberately *not* named — every caller that
  writes that line into a plan note is a router selecting without a yard, so the
  note's number charges neither term. I followed the ticket and hedged the
  wording (`where a yard says which meters are trenched`), and left the setups
  unnamed rather than widen the change. The two halves of one machine term are
  now described inconsistently in plan notes. Worth settling in a later ticket,
  one way or the other.
- **The tolerance is the pass tolerance, as instructed, and it is tight.**
  `z-back-s3`'s open plan had families at 53.1° and 68.9° — 15.8° apart, so two
  string lines by this rule. A person might sight one line and crab the boom.
  If the flip in (1)/(2) is judged wrong, widening the family tolerance above
  `PASS_BEARING_TOLERANCE_DEG` is the knob I would reach for first, ahead of
  cutting `BEARING_FAMILY_COST`.
- The dig-day note spells counts up to ten and falls back to digits past that.
  No shipped fixture gets near it.
