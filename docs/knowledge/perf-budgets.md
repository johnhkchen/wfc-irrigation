# How long a yard may take to plan

What `pnpm run profile --budget` holds the planner to, yard by yard. The number
is the **longest path** — the slowest chain of stages in the run, added up, the
root left off — because that is the number a regression shows up in and the one
worth optimizing against. The whole-run total is printed beside it and is not
budgeted.

The command fails when a yard's longest path exceeds its budget. The server
suite runs the same check on the sample yard alone, so an ordinary `pnpm test`
catches the solver crawling back onto a slow path without spending the better
part of a minute on every fixture.

Every budget here is **2× the measured value** at the time it was set. That is
deliberately loose: what is being caught is a stage that got several times more
expensive, not the noise between two runs on the same laptop, and a gate that
flakes is a gate people learn to ignore.

| yard     | budget (ms) |
| -------- | ----------- |
| sample   | 2400        |
| hilly    | 1250        |
| madrona  | 3650        |
| crescent | 4650        |

## Where these came from

Measured 2026-08-25 on the T-018-02 branch, seed 7, `pnpm run profile` on an
Apple-silicon laptop, two consecutive runs agreeing inside 7%. The longest
paths measured (kept as a list, not a table — the parser reads tables):

- **sample** 1194.5 ms — lay the laterals
- **hilly** 622.3 ms — route: lower bed and shrubs → walk the ladder → hydraulic audit
- **madrona** 1808.8 ms — lay the laterals
- **crescent** 2310.8 ms — route, first look: wall trees → walk the ladder → …

Re-measured 2026-08-26 on T-026-02, which adds a third router (row-lines.ts —
one straight pull down each row of heads, with a header joining their ends) and
so is exactly the kind of change this note asks to be re-measured for. Same
laptop, same command, same seed. Every yard came in FASTER than the numbers
above were set from, because a comb is cheap to build and the shape it ships
gives the passes downstream less to chew on:

- **sample** 809.7 ms — lay the laterals
- **hilly** 314.5 ms — route: lower bed and shrubs → walk the ladder → …
- **madrona** 1598.5 ms — lay the laterals
- **crescent** 1426.4 ms — lay the laterals

Re-measured 2026-08-26 on T-026-03, which gives the open planner the yard's
already-opened trenches as corridors (freespace.ts `TRENCH_FOLLOW_FACTOR`) — a
wider search, and exactly the kind of change this note asks to be re-measured
for. Same laptop, same command, same seed. Every yard got dearer, because a
yard's opened ground GROWS as it is laid and the free space has to be cut again
for each station rather than once for the yard:

- **sample** 1121.1 ms — lay the laterals
- **hilly** 319.5 ms — route: lower bed and shrubs → walk the ladder → …
- **madrona** 2100.5 ms — lay the laterals
- **crescent** 1455.4 ms — lay the laterals

The corners are cut ONCE per yard and the corridors added to a copy
(freespace.ts `withTrenchCorridors`), and the corridor nodes stand two meters
apart rather than one (`TRENCH_NODE_SPACING_M`). Without those two the same
change measured madrona at 3849.6 ms, which is over its budget — the numbers
above are what the mechanism costs when it is built the way it should be.

The budgets are LEFT WHERE THEY ARE rather than halved to match. They are meant
to catch a stage getting several times dearer, and the server suite runs the
sample yard's check alongside seventy-odd other files on the same cores — a
budget cut to twice a quiet-laptop reading would fail on contention and teach
people to ignore it.

Re-measure and re-record when the solver's shape changes on purpose — a new
router, a wider search — rather than raising a number to make a red run go
green.
