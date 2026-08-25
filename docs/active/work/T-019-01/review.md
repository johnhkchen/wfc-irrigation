# T-019-01 — route-in-the-open

## What changed

Supply topology is now chosen in continuous space over ground that may be dug, and
the grid is asked afterwards as a validator rather than as a router.

### New

- **`src/lib/irrigation/freespace.ts`** — the open ground of one yard and the
  shortest way across it.
  - `TRENCH_WIDTH_M = 0.15`, `TRENCH_CLEARANCE_M = 0.075` (half a trench),
    `EDGE_FOLLOW_FACTOR = 0.9`, `EDGE_OFFSET_M`, `CURVE_NODE_SPACING_M`.
  - `freeAt` / `freeSightline`: a point is routable when the ground is
    `isDiggable` and at least half a trench clear of anything that is not.
    Segments are sampled at `cellM / 2`. The inside test reads exactly the rings
    `isDiggable` consults (`keepOutRings`, also exported); a test walks the whole
    crescent yard at 0.25 m and pins that `freeAt` never contradicts `isDiggable`.
  - `buildFreeSpace` / `freeSpaceFor` (cached per yard + parameters): a visibility
    graph over inflated obstacle corners (rings simplified first, so a densified
    circle is not a hundred nodes) plus points along every plot boundary's offset
    curve at one trench's offset.
  - `freePath` / `freeCost` / `freeLength`: deterministic obstacle-aware Euclidean
    shortest path. Consecutive points on one offset curve cost
    `EDGE_FOLLOW_FACTOR` of their meters; `costM` is what the router chooses by,
    `lengthM` is always the true meters.
  - `relaxJunction` (Weiszfeld, fixed 32 iterations) and `meetAnglesDeg`.
  - `offsetCurve`, exported so a reader can measure "did this run follow the path
    edge?" against the same curve the discount is applied to.

- **`src/lib/irrigation/open-tree.ts`** — the tree itself.
  - Greedy Steiner insertion measured with the free-space metric, attaching either
    at a point the tree has or by splitting a leg where the new run meets it;
    then delete-and-reroute sweeps; then three-way junctions relaxed toward the
    ~120° meet. Two refine-then-settle rounds, fixed.
  - `routeOpen` rasterizes each continuous leg back onto the routing grid as the
    4-connected chain of passable cells that hugs it (Dijkstra priced a cell a
    step plus how far off the leg it sits, corridor widened until a chain fits),
    hangs those cells off the tree in leg order, and emits a `DripNetwork` that
    `validateNetwork` checks. The portal gate (`portals.ts`) is enforced during
    that trace, so a gated run can still be planned in the open.

- **`freespace.test.ts`** (11 tests) and **`route-in-the-open.test.ts`** (15 tests).

### Changed

- `types.ts` — new `DripRoute`, and `DripNetwork.routes?: DripRoute[]`: the
  continuous runs a network was planned as, keyed by the cells their ends fall in.
- `taut.ts` — `plannedRun` / `runPolyline` / `networkPolylines`. This is the one
  place that decides whether a run reads as its planned route or as its taut
  corridor pull; `tautNetworkM` and `selfParallelStretches` go through it.
- `materialize.ts` — a planned run is laid as its own polyline (no string pull);
  cells map to legs by nearest leg. Rigid pipe still snaps to 22.5/45/90.
- `wfc.ts` — `tallyNetwork` counts elbows and staircase kink pairs off the
  planned polylines (via `classifyTautCorners`) when a network carries routes, so
  `installerScore` prices the pipe that gets dug rather than the cells under it.
  A grid route is tallied exactly as before.
- `drip-path.ts` — draws the planned route where there is one.
- `steiner.ts` — `SupplyRouteOptions.yard` turns open planning on;
  `SupplyRouteOptions.openRoute` (default true) turns it off for a control.
  `layRun` lays both and ships the one that is cheaper to dig: fresh (un-shared)
  meters first, total meters second, so trench sharing is not regressed.
- `manifold.ts` / `laterals.ts` / `plan.ts` — pass the yard through, and thread
  `openRoute` for the control.

## How it is tested

`pnpm vitest --project=server --run` over `src/lib/irrigation` is fully green:
**829 passed**. `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no
new errors (only the pre-existing scaffold complaints in `hooks.server.ts`,
`src/lib/server/**` and the demo routes). Everything is prettier-formatted with
tabs. No new npm dependencies.

Against the acceptance criteria:

- **Kidney-lawn supply** (`route-in-the-open.test.ts`): every head the layout puts
  on the crescent yard's kidney lawn as terminals, source at the tap, control
  routed with `openRoute: false` in the test. Shipped **40.40 m** against the
  control's **45.00 m** — ratio **0.898**, inside the 0.9 gate. Zero pairs of
  right-angle fittings within a meter of each other. Both networks
  `validateNetwork`-green.
- **120° meet**: a bare 30×30 yard, three terminals at (5,5) (source), (25,5),
  (15,22). Exactly one junction, and all three meets within 5° of 120°. The
  emitted network validates and lays less than the three arms straight.
- **Walkpath**: a run down the west side of the crescent yard's front walk,
  terminals 0.6 m clear of the centerline at the top and at the verge end. The
  shipped run stays within one trench width of the walk's offset curve for
  **100%** of its length (gate: 70%), and lays 19.5 m against the grid control's
  25.0 m.
- **Determinism**: `routeSupply` twice gives byte-identical cells and routes, and
  changing the seed changes nothing. `buildOpenTree` twice gives an identical
  tree.
- **Hydraulic audit**: the crescent yard's laterals audit clean off a 400 kPa
  valve. The sample yard's audit tests were already in the suite and stay green.
- **Fence bed unchanged**: `z-bed` carries no `routes`, still names
  header-and-strips as its router, and its cells are byte-identical to the
  `openRoute: false` control.

Two existing tests were updated rather than left asserting the old router:

- `deterministic-supply.test.ts` — "ties, and only ties, once the sampler is
  handed the same open ground" now stands its control up with `openRoute: false`.
  The sampler cannot plan in the open, so leaving it on compared two routers
  rather than two ways of choosing between one router's trees.
- `one-way-in.test.ts` — "the sample yard, network by network" now expects five
  station runs to move under the portal rule rather than three: a run planned on
  true distances cuts the corner of a lawn where a rectilinear one stepped round
  it, so the rule has more to hold. Every station run that moves still gets
  dearer, and still stays inside a third. The drip zones are excluded with a
  comment — they move only because the shared trench moved under them.

## What still concerns me

1. **The 0.9 gate has 0.2% of margin.** The kidney lawn measures 0.898 against
   0.9. It is a real win (4.6 m on 45), but any future tweak to the greedy
   insertion, the relaxation or the rasterizer could push it over. The same run
   split into its two real stations measures 0.860 and 0.877, so the headroom is
   there in general; it is the fourteen-terminal single run that is tightest.
2. **A gated run gets the open plan only if the trace can honour the gate.** The
   plan is made without knowing where a zone's edge is and the portal rule is
   kept when the run is traced back onto the raster. Where no gated chain follows
   the planned shape, `routeOpen` returns null and the grid router lays the run —
   correct, but it means the improvement is not available everywhere.
3. **`installerScore` is now read two ways.** A network with routes is priced off
   its polylines; a grid network is priced off its cells, as before. That was the
   contained change — pricing every network off its polylines would have moved
   scores the whole suite pins. It does mean the two arms of a comparison are
   measured slightly differently, and the honest long-term fix is to price both
   off `networkPolylines`.
4. **`buildFreeSpace` costs ~0.3 s per yard** (visibility graph over ~190 nodes)
   and is cached per yard object in a `WeakMap`. A caller that rebuilds its yard
   object per call pays it every time. No fixture does.
5. **The crescent bed's emitter field got longer** (72.8 m → 78.4 m) in the full
   crescent plan, not because it is routed in the open — it is not, it is a
   solver field — but because the trench the yard shares moved under it when the
   supply above it changed. Within the plan's own tolerances and every audit is
   green, but it is a real second-order effect of re-routing supply.
6. **`src/lib/solve.test.ts` failed once mid-run** during a full-suite pass. That
   file belongs to a concurrent thread and was being written at that moment; it
   passes on its own and on the next run. Nothing in this ticket touches it.
