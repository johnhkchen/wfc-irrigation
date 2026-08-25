# T-010-04 — heads respect keep-outs

## What changed

**`src/lib/irrigation/heads.ts`** — placement now consults `isDiggable`.

Two regions are computed per lawn:

- **placement region** = lawn ∩ `isDiggable` (keep-out.ts, still the only
  authority). Every candidate position comes from here.
- **demand region** = the lawn itself. A `keepOuts` ring or a `keepOut` flag
  over grass means "don't dig", not "don't water", so that grass stays in
  demand and must be reached from outside.

Two paths:

- **Fast path (unchanged behaviour).** `placeInFrame` runs exactly as before;
  if every point it produces is diggable, the layout — positions, radii, arcs,
  flows and the plot note — is byte-for-byte what it was.
- **Re-plan path.** Otherwise the lawn is re-planned, not patched, per the
  operator direction:
  1. the lawn is sampled at 0.15 m into `demand` / `placeable` rasters;
  2. `placeable` is split into 4-connected **pieces** (a keep-out that bisects
     a lawn yields two), each piece's box snapped to the cell edges;
  3. the lattice **interval fitting is re-run per piece** — its own `kx/ky`,
     its own throw, its own snapped nozzle — and each piece walks the lawn's
     perimeter with its own subdivision;
  4. a candidate still landing in a keep-out **slides along its own row/edge**
     (5 cm steps) to the nearest diggable point that stays within one throw of
     BOTH the neighbours it was spaced against. Lattice points try their row
     and then their column; perimeter points ride their edge;
  5. anything that cannot slide is dropped and named:
     `1 head dropped: keep-out at (x, y)` (suppressed when another piece's walk
     already filled that spot — a vertex is offered by two edges);
  6. **coverage fill**: whatever demand is still outside every head's throw is
     filled greedily by the diggable spot that covers the most of it, at that
     piece's throw and nozzle;
  7. demand nothing can reach is refused in words, with its area in m²; a lawn
     with no diggable ground at all, and a zone whose lawns all refuse, each
     get their own refusal note in the shape the drip routers use.

Displaced and filled heads go through the same `assignArc` probing, and flow
is still `fullCircleFlowLpm · (r/R)² · arc/360`, so matched precipitation holds
(head precipitation rate is `flow / (π r² arc/360)`, which is independent of
`r` and `arc` — mixing per-piece nozzles does not spread it).

Determinism: row-major component labelling, fixed candidate order, fixed slide
order (row before column, + before −), ties broken by first-seen. No
`Math.random`. No new dependencies.

**`src/lib/irrigation/heads.test.ts`** — new keep-out block:

- `isDiggable` invariant over every spray zone of sample, hilly and madrona;
  and again with a keep-out ring added.
- byte-for-byte regression gate on the four keep-out-free zones (hilly
  `z-upper-lawn`, madrona `z-front-lawn` / `z-courtyard` / `z-back-lawn`):
  head count plus an FNV-1a digest of every position, radius, arc and flow,
  plus the assertion that the plain-lattice note was written.
- the teeth test: a 0.6 m `keepOuts` square over the pinned head at (8.7, 3.5)
  — no head in the ring, head count within 1, every head within a throw of a
  neighbour, **every point of grass under the ring still watered (0 dry)**, and
  `z-front` DU_LQ still ≥ `MIN_DU_LQ` and within 0.01 of the keep-out-free run.
- a 1.6 m band bisecting front-lawn-w: two pieces, two distinct nozzles, all
  heads diggable, 0 dry samples in the band.
- a lawn entirely inside a keep-out: no heads, both refusal notes.
- determinism with keep-outs in play.
- every placed head resolves to a lateral feed, or its run says so (routed
  through `buildStations` → `lateralStations` → `routeLaterals`).

**`src/lib/irrigation/stations.test.ts`** — one pinned flow band widened
(70–72 → 67–69 Lpm) for the head the sample yard loses; see below.

## Behaviour change worth a reviewer's eye

The sample yard was **already** violating the invariant before this ticket:
`front-lawn-w`'s east edge is `x = 15.4`, which is also the front walk's west
edge, and `pointInRing` puts that boundary inside the paving. Three heads sat
there, plus one back-lawn head on the patio corner at (16, 14.6).

After the fix: the two east **corner** heads slide 5 cm west along the top and
bottom edges; the back-lawn head slides 5 cm west along its edge; the **mid-edge
head at (15.4, 3.5) has nowhere on its own edge to go** — the walk runs the full
height of the lawn — so it is dropped and named. Coverage fill adds nothing back
because the two corner heads already cover that strip.

Consequences, all deliberate:

- `front-lawn-w` is 14 heads, not the pinned 15. Columns (5) and rows (3) are
  unchanged; the pinned test now asserts 14 and the drop note.
- The corner-arc test's "is this a vertex?" tolerance went from 1e-6 to 0.1 m,
  because two corners are now 5 cm off their vertices. Corners 4, edges 7
  (was 8), interior 3.
- `z-front` draws ~68 Lpm instead of ~71, so the `stations.test.ts` band moved.
  Station count is unchanged (still 3).
- Back-lawn coverage is still pinned at 0 misses.

The ticket's "byte-for-byte unchanged" gate is read as applying to yards with
no keep-out over a lawn — hilly and madrona — and is enforced by digest there.
The sample yard's front lawn *does* have paving over its edge, which is the bug.

## Concerns

- **Boundary ties.** The three sample-yard heads above are a zero-width
  overlap: the head is exactly on the shared edge, and `pointInRing`'s
  arbitrary tie-break is what calls it un-diggable. Honouring `isDiggable`
  literally is what the ticket asks for, but if a future ticket wants "a head
  may sit on the line", that belongs in `keep-out.ts`, not here.
- **Fill uses a full disc, not the arc.** Coverage-fill scoring ignores the arc
  (which is assigned afterwards). The directions an arc cuts off are the ones
  pointing off the lawn, so this is conservative in practice, but a
  pathological concave lawn could see the fill over-count.
- **Cost.** The re-plan path samples at 0.15 m and calls `isDiggable` per cell:
  ~10 ms for front-lawn-w. Only lawns that keep-outs actually touch pay it; the
  full server suite went 21.9 s → 16.1 s (noise), so nothing measurable.
- **The literal "1 head dropped" note is now rare** by design — the operator
  direction makes drops the floor, not the mechanism. It still fires (and is
  asserted) on the sample yard.

## Verification

- `pnpm vitest --project=server --run` — 43 files, **628 tests, all green**.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` — no new errors; the
  only `src/` errors are the pre-existing scaffold ones (better-auth, drizzle,
  `$app/env/private`, the `worker-configuration.d.ts` / tsconfig `types`
  complaint CLAUDE.md documents). Nothing under `src/lib/irrigation/`.
- `pnpm exec prettier --check` on all three files — clean, tabs.
- `pnpm exec eslint` on the changed sources — clean.
