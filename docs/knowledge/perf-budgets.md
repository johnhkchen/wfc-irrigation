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

Re-measure and re-record when the solver's shape changes on purpose — a new
router, a wider search — rather than raising a number to make a red run go
green.
