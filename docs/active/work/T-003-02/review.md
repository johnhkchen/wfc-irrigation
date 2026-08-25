# T-003-02 — zoning to capacity

## What changed

Two new files, both committed through `lisa commit-ticket` (`a3aa308`):

- **`src/lib/irrigation/stations.ts`** (new) — pure, framework-free TS.
  - `Station` — `{ id, zoneId, headIds?, emitterCells?, flowLpm }`. Sprinkler
    stations carry `headIds`, drip stations carry `emitterCells`.
  - `stationCount(zoneFlowLpm, capacityLpm)` — `ceil(flow / capacity)`, the
    Hunter Step E rule on its own so callers and tests can state it.
  - `buildStations(sprinklers, dripNets, capacityLpm, seed = 1)` — one pass per
    zone, never merging zones.
- **`src/lib/irrigation/stations.test.ts`** (new) — vitest `server` project, 11
  tests against `buildPlan(sampleYard, sampleZones, { seed: 1 })`.

Nothing existing was modified. No new npm dependencies.

## How it works

Zone flow is Σ head `flowLpm` for a sprinkler layout, and
`emitterCount × emitterLph / 60` for a drip network. Station count is
`ceil(zoneFlow / capacityLpm)`.

Splitting is greedy nearest-neighbor clustering over head positions (drip: pipe
cell centers, `origin + (col+0.5, row+0.5) * cellM`). The first seed comes from
`makeRng(seed)`; the remaining seeds are farthest-point picks from the ones
already chosen. Each cluster then absorbs the nearest unassigned item (Euclidean,
ties by id) until it carries `zoneFlow / count`; the remainder goes to the last
cluster. Stations are then sorted by cluster centroid, x ascending then y, and
labelled `${zoneId}-s1`, `-s2`, … so numbering reads west-to-east.

No `Math.random` anywhere — same seed, same stations.

### Two deliberate deviations from the ticket's sketch

The ticket says the how is guidance and the invariants are the contract; these
are the two places I took it up on that.

1. **A cluster never absorbs an item that would push it over `capacityLpm`.**
   Pure "grow until you reach the share" overshoots by up to one head's flow,
   and the back lawn's largest head is 10.02 Lpm against a 26.53 Lpm share —
   that would have produced a 36.5 Lpm station and broken the `≤ 30` invariant
   outright. With the cap in place, every earlier cluster still reaches at least
   its share, so what falls to the last one is at most one share, which is at
   most the capacity.
2. **Farthest-point seeding rather than purely random seeds.** Random seeds can
   land next to each other and hand one cluster most of the lawn. The first seed
   is still drawn from `makeRng(seed)`, so seeding remains seed-driven and
   reproducible.

Also: a zone with items but zero flow gets one station rather than
`ceil(0 / capacity) = 0`, so the partition invariant holds for a drip network
with pipe but no emitters. Every zone in the fixture has positive flow, so this
does not affect the `ceil` assertions.

## What the split actually comes out as (sample yard, capacity 30 Lpm)

```
z-front-s1  26.24 Lpm   7 heads
z-front-s2  20.65 Lpm   6 heads
z-front-s3  24.01 Lpm  11 heads
z-back-s1   26.65 Lpm   5 heads
z-back-s2   23.06 Lpm   4 heads
z-back-s3   29.87 Lpm   5 heads
z-bed-s1     9.00 Lpm  497 cells
z-trees-s1   1.33 Lpm  212 cells
```

## Testing

`pnpm vitest --project=server --run` — **15 files, 142 tests, all green** (11 of
them new). The new tests cover:

- `z-front` yields exactly 3 stations, asserted both against
  `ceil(runtime flow / 30)` and against the literal 3, with the runtime flow
  bracketed to 70–72 Lpm so a drift in `heads.ts` is visible rather than silent.
- Every zone's count equals `stationCount(runtime zone flow, 30)`; `z-bed` and
  `z-trees` each yield exactly 1.
- Every station `flowLpm ≤ 30 + 1e-6`.
- Partition, both directions: the union of a zone's `headIds` (or
  `emitterCells`) equals its heads (or pipe cells), with no duplicates across
  stations.
- Station flows sum back to the zone flow.
- No station spans zones; ids are `-s1..-sn` contiguous per zone.
- Determinism: two calls with seed 7 are deeply equal.
- A non-positive capacity throws.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` introduces no new errors —
the 4523 reported are the pre-existing scaffold complaints (`.svelte-kit/output`,
`hooks.server.ts`, the better-auth/drizzle demo); `grep -i stations` over the
output is empty. Prettier reports both files unchanged.

## Concerns

- **`z-back-s3` lands at 29.87 Lpm — 0.4% under the cap.** It is legal and the
  invariant holds, but it leaves no headroom for a nozzle change. Nothing in
  this ticket asks for a balance target beyond "within capacity", so I left it;
  if T-003-03's program packing wants slack, the place to add it is the growth
  cap in `cluster()`.
- **Contiguity is not asserted, only aimed at.** The ticket asks for spatially
  contiguous splits and the clustering delivers them in practice, but "the
  remainder goes to the last cluster" can in principle leave that last cluster
  in two pieces if the earlier ones grew around it. I did not write a test for
  it because there is no contiguity predicate in the contract to test against,
  and inventing one here would fix a definition that T-003-04 (electrical, which
  cares about trench runs) is better placed to set.
- **`emitterCells` holds every pipe cell, not only emitter-bearing ones.** That
  is what the acceptance criteria ask for ("every pipe cell of the network"),
  and it is what a valve actually feeds, but the field name reads the other way.
  Worth a rename if T-003-03 or T-003-04 trips on it.
- The cap guard means a pathological zone — one head drawing more than the whole
  capacity — would produce a station over capacity, because that head has to go
  somewhere. No such head exists in the catalog at any realistic capacity, and
  no test covers it.
