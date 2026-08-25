# T-015-01 — crescent-yard

## What changed

| File | |
|---|---|
| `src/lib/irrigation/geometry.ts` | **modified** — added `arcRing` and `ribbonRing` |
| `src/lib/irrigation/geometry.test.ts` | **new** — unit tests for those two helpers |
| `src/lib/irrigation/fixtures/crescent-yard.ts` | **new** — the fixture |
| `src/lib/irrigation/fixtures/crescent-yard.test.ts` | **new** — the smoke test |
| `src/lib/index.ts` | **modified** — one export line |
| `src/lib/planner.svelte.ts` | **modified** — one `DEMO_YARDS` entry |

Committed as `9502c34` through `lisa commit-ticket`.

### `arcRing(center, r, startDeg, arcDeg, segments)`

Points along a circular arc, y-down/clockwise-on-screen like the rest of the
module. A partial sweep returns `segments + 1` points — **both ends included** —
which is what makes two of them joinable nose-to-tail into a crescent. A full
360° sweep drops the repeat and matches `circleRing` exactly. Negative sweeps
run backwards. Pure and deterministic.

### `ribbonRing(centerline, widthM)`

Polygon buffer of a polyline, both ends **squared** (cap perpendicular to the
end segment, no rounding). The offset normal at each point comes from the chord
through its neighbours, so gentle corners round off instead of spiking. This is
the same algorithm `madrona-yard.ts` carries privately as `pathRing` — see
"Concerns" below.

### The crescent yard (30 × 22 m, `crescentYard(): Yard`)

- **House** across the top (x 4–22, y 0.5–6.0); tap on the east wall at
  `[22.4, 3]`.
- **Front walk** — an S from the door at `[19, 6]` to the street: two tangent
  circular bends (r 5 turning one way, r 7 the other) plus a straight tangent
  tail. Centerline **19.85 m**, width **1.2 m**, `paving` + `keepOut: true`.
  It stops at y = 20, leaving 2 m of verge — the only way round it other than
  the west end of the house.
- **Three tree wells** (r 0.9) tangent to the house's south wall: centre y is
  exactly `6.0 + 0.9`, so bark meets stucco with no gap at all. Neighbours are
  3 m apart, so there is 1.2 m between trunks but nothing between trunk and
  wall.
- **Firepit** r 0.6 (`paving`) at the fat middle of the lawn, with a 1.5 m
  build-around recorded as a standalone `Yard.keepOuts` ring.
- **Kidney lawn** — a sausage bent along an r 8 arc with a tapered half-width
  (max 3.2 m). **65.2 m²**, genuinely concave: the inner side follows the
  smaller radius, so the ring has a waist, not an oval.
- **Crescent bed** (`bed`, drip) — an annular sector concentric with the walk's
  lower bend, 0.3 m off its **outer** edge, 1.7 m deep, 15.6 m².
- Every ring is densified to a **max edge of 0.35 m** (house walls included, not
  only the curves), and circles are sampled on a multiple of four segments so
  the compass points are real vertices — that is what lets a well land exactly
  on the wall rather than a sagitta off it.
- Gentle 0.9 m fall to the street, loam, 36 Lpm.
- Three zones: spray on the kidney lawn, drip on the crescent bed, drip on the
  three wall trees.

## How it is tested

`src/lib/irrigation/fixtures/crescent-yard.test.ts` — 13 tests, ~3.2 s, built on
the `madrona-yard.test.ts` pattern (same `crosses`/`selfIntersects` helpers):

- size, plots inside bounds, rings with area and no self-intersection;
- **every ring's longest edge ≤ 0.4 m**, plots and standalone keep-outs alike;
- the walk: start at the door, end at the verge, ≥ 14 m, area ≈ length × width,
  turns **both ways** (an S, not a C), un-diggable along it, verge open;
- the wells: tangency asserted exactly, no vertex crossing the wall, trunk gaps
  between 0.5 and 2 m;
- the firepit: pit and the 1.5 m ring both un-diggable at six bearings, ordinary
  lawn again at 1.75 m, and the whole build-around inside the grass;
- the lawn: ≥ 60 m² and concave (corners turn both ways — a convex ring cannot);
- the bed: no vertex on the walk, every vertex within 2.3 m of it, on the outer
  side of the bend;
- `unroutablePlots` is empty; `buildPlan` succeeds (~0.8 s); every drip net and
  every lateral re-validates with `validateNetwork` against a freshly built
  input; **every pipe cell** (drip, laterals, and the mainline runs) is
  `isDiggable`, off the walk ring, outside the 1.5 m firepit clearance, and more
  than 0.3 m from each trunk-to-wall tangency point;
- emitters land in the bed (> 20) and in all three wells;
- the report is finite and positive for all three zones;
- the **hydraulic audit runs**: each drip zone is materialized and passed to
  `auditDrip` at its kit's regulator pressure, the lawn to `auditSprinklers`,
  and the resulting pressures/worst path are checked for shape;
- same seed, same plan.

`src/lib/irrigation/geometry.test.ts` — 9 tests covering arc endpoints, the
y-down sense of a positive sweep, the 360° = `circleRing` identity, negative
sweeps, two arcs joined into a crescent of the right area, ribbon area for
straight and bent centerlines, squared ends, the one-point degenerate case, and
determinism for both.

### Verification run

- `pnpm vitest --project=server --run` — **43 files, 618 tests, all green**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors. The
  count *fell* (4579 → 4525 with the change applied vs stashed); everything
  reported is the pre-existing `worker-configuration.d.ts` / better-auth /
  drizzle scaffold noise CLAUDE.md calls out. None of the six touched files
  appears in the output.
- `pnpm exec prettier --write` on all six files (tabs, project config).
- No new npm dependencies. No `Math.random`.
- `pnpm vitest --project=client --run` has 2 pre-existing failures in
  `planner.svelte.test.ts` ("moving the tap" timeouts). Confirmed identical with
  my two shared-file edits stashed, so they are not from this ticket.

## Concerns

1. **Picker label reads "Crescent", not "The crescent yard".** The acceptance
   criterion quotes the latter. The yard's own `name` **is** exactly
   `'The crescent yard'`; the header chip uses `'Crescent'` to sit beside
   `'Sample'` and `'Madrona'`, per the brand-voice rule that a name is a short
   grab-able thing rather than a sentence. One word in `DEMO_YARDS` if you would
   rather it read literally.

2. **The build-around is recorded as a disc, not a slit annulus.** `Ring` has no
   holes, so a literal annulus would need a degenerate radial slit that
   `pointInRing` handles badly. Instead the pit is its own `paving` keep-out and
   the standalone `Yard.keepOuts` ring is the full 1.5 m disc — the union is
   identical, and the ground actually left for the planner to route around *is*
   the annulus between the two radii. `isDiggable` cannot tell the difference.

3. **`madrona-yard.ts` still carries its private `pathRing`.** `ribbonRing` is
   the same algorithm lifted into `geometry.ts`. I left Madrona alone rather
   than touch a file this ticket does not own while other threads are on the
   branch. Worth a one-line follow-up to delete the duplicate.

4. **The walk nearly bisects the lot on purpose.** Supply to the wells and the
   crescent bed has to take the long way — down past the walk's end through the
   2 m verge, or round the west end of the house. That is the point of the
   fixture, but it means the routed runs here are long, and if a later ticket
   narrows that verge the yard becomes unroutable rather than merely awkward.
   The `unroutablePlots` assertion is the tripwire.

5. **Placement quality is not judged.** Per the ticket, this is the fixture
   only. Heads on a bean-shaped lawn and drip in an annular bed currently lay
   out on a rectilinear lattice and it shows; later tickets own that.
