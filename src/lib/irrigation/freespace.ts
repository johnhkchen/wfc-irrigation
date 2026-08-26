/**
 * Routing in the open: Euclidean shortest paths over ground you may dig.
 *
 * Every route in this planner used to be chosen on the 4-connected grid, so a
 * run that wanted to cut a corner was priced as a staircase and a run that
 * wanted to follow a curve was priced as a flight of 90 degree jogs. The taut
 * pass (taut.ts) softened the picture afterwards, but only INSIDE the corridor
 * the run already occupied — it could straighten a staircase and it could not
 * change which way the run went. Topology chosen on rectilinear distances is
 * how a comb of teeth into a trunk survives a smoothing pass: the teeth were
 * already committed before anything was pulled straight.
 *
 * So the route is planned here first, in continuous space, and the grid is
 * asked afterwards — as a validator, not as a router (see open-tree.ts).
 *
 * What is in here:
 * - **Clearance.** A trench has a width. A path is legal when every point
 *   along it — sampled at no more than half a cell — sits on ground
 *   `isDiggable` allows AND at least {@link TRENCH_CLEARANCE_M} (half a
 *   trench) from anything it does not. `isDiggable` stays the only oracle for
 *   the yes/no; the clearance is measured against the same rings it consults.
 * - **A visibility graph.** Nodes are the corners of every un-diggable ring,
 *   pushed outward clear of it, plus points along the OFFSET CURVES of the
 *   yard's plot boundaries at one trench's offset. Edges are the pairs that
 *   can see each other across diggable ground. The Euclidean shortest path
 *   between two points over open ground is a polyline through those corners,
 *   which is exactly what this graph spells.
 * - **Edge following.** A step from one offset-curve point to the NEXT one
 *   along the same curve costs {@link EDGE_FOLLOW_FACTOR} of its meters,
 *   because one clean trench beside a bed edge or a path edge is how an
 *   installer digs — cheaper to cut, cheaper to backfill, and invisible when
 *   the garden grows in. It is a preference and nothing more: the meters a
 *   route really lays are always its true length.
 * - **Trench following.** The polylines of runs the yard has ALREADY dug
 *   (trenches.ts) come in the same way a plot boundary does: nodes a meter
 *   apart along each opened run, and a step from one to the next along the
 *   same run priced at {@link TRENCH_FOLLOW_FACTOR} of its meters. A trench
 *   somebody has opened is not a feature line to run beside — it is ground
 *   already open, and dropping a second pipe in it costs the laying and none
 *   of the digging. Off by default: a space cut with no
 *   {@link FreeSpaceOptions.trenchLines} is the space that shipped before this.
 * - **The trees.** A run that pays the tree-risk multiplier (risk.ts) is
 *   quoted `RISK_COST_FACTOR` on the meters of it that fall inside a
 *   tree's risk disk, so the mainline sweeps round a trunk where sweeping
 *   round is short and goes under it where it is not. Off by default
 *   ({@link FreeSpaceOptions.riskFactor} is 1): drip tubing is surface-laid
 *   and exempt, and only the callers laying pressurized pipe turn it on.
 * - **The grain.** The grain of the ground (grain.ts) buys **no meters**: the
 *   plan is minimally spanning, and {@link GRAIN_WEIGHT} ships at 0, so every
 *   leg is priced in plain meters exactly as it was before the grain existed.
 *   Its comment carries the arithmetic for why no usable weight exists.
 *
 *   What the grain does here is free: it settles DRAWS. Where two ways to a
 *   node cost exactly the same ({@link TIE_BAND} is zero — see its comment for
 *   why a band is not), the search carries the one running fewer meters off the
 *   grain, and every remaining draw still falls to node index. A route is never
 *   a millimetre longer for it. {@link FreePath.costM} is the quoted price
 *   (`lengthM` where the weight is 0, which is always) and `lengthM` is the
 *   true meters whatever the weight.
 * - **Weiszfeld.** {@link relaxJunction} slides a three-way junction toward
 *   the point that minimises the sum of the distances to its three arms — the
 *   Fermat point, where the three legs meet at 120 degrees on open ground.
 *
 * Deterministic: no rng, no clock, fixed iteration counts, ties broken by
 * index. Pure and framework-free. Units follow types.ts — meters, y down.
 */
import { dist, distToRing, distToSegment, pointInRing, polylineLength } from './geometry';
import { GRAIN_WEIGHT, grainLegCostM, legOffGrain, yardGrainField } from './grain';
import type { GrainField } from './grain';
import { SURFACE_CROSS_REACH_M, isDiggable, plotIsKeepOut } from './keep-out';
import { DIG_COST_PER_M } from './laying';
import { legRiskM, treeRiskDisks } from './risk';
import type { RiskDisk } from './risk';
import type { Ring, Vec2, Yard } from './types';

/** How wide a trench is cut, meters — a mattock's width, not a pipe's. */
export const TRENCH_WIDTH_M = 0.15;

/** How far a pipe stays from ground nobody may dig: half a trench. */
export const TRENCH_CLEARANCE_M = TRENCH_WIDTH_M / 2;

/**
 * What a meter beside a plot boundary costs against a meter through open
 * ground. Below 1: one clean trench along a feature line is worth a small
 * detour to reach.
 */
export const EDGE_FOLLOW_FACTOR = 0.9;

/** How far off a plot boundary its candidate corridor runs, meters. */
export const EDGE_OFFSET_M = TRENCH_WIDTH_M;

/**
 * What a meter along a trench somebody has ALREADY OPENED costs against a
 * meter of fresh ground: `1 / (1 + DIG_COST_PER_M)` — **0.25**.
 *
 * Not a taste. It is the arithmetic of the two bills, taken off laying.ts.
 * Laying a meter of pipe in fresh ground is the tubing (one unit, by
 * definition) plus the digging ({@link DIG_COST_PER_M} of it): `1 +
 * DIG_COST_PER_M` in all. Laying the same meter in a trench a run before it
 * already opened is the tubing alone — the spade work is somebody else's
 * spend, counted once by the ledger (trenches.ts) and never charged twice. So
 * the shared meter costs `1` where the fresh one costs `1 + DIG_COST_PER_M`,
 * and the ratio between them is what a router should be quoted.
 *
 * Well under {@link EDGE_FOLLOW_FACTOR}, and it should be: a bed edge is a
 * nicer place to cut a trench, an open trench is not a place you cut one at
 * all. It stays a PREFERENCE like every other number in here — the meters a
 * run really lays are always its true length, and `installerScore` is where
 * the sharing is actually settled against the bill.
 */
export const TRENCH_FOLLOW_FACTOR = 1 / (1 + DIG_COST_PER_M);

/**
 * How long a trench has to be before it is offered as a corridor, meters:
 * **2** — `MIN_MACHINE_PASS_M` (passes.ts), written out here rather than
 * imported because passes.ts reads the routers and a module the routers read
 * cannot read it back.
 *
 * A run's polylines are cut junction to junction, so a lateral out to eight
 * heads leaves a trunk and eight short stubs. The trunk is a corridor: it is
 * one machine pass, it goes somewhere, and a second pipe in it is the whole
 * point of this. A meter-and-a-half stub off it is not — diverting a run to
 * pick up three discounted meters buys two bends and a second trench setup for
 * ground the trencher never even lowered the machine into. So the corridor
 * offer starts where the machine does.
 */
export const TRENCH_CORRIDOR_MIN_M = 2;

/**
 * How far apart the nodes on a trench corridor stand, meters: **2**, against
 * {@link CURVE_NODE_SPACING_M}'s one on a plot boundary.
 *
 * A yard has a fixed dozen plot boundaries and they are cut into the space
 * once. Its opened trenches are not fixed: there is one more run in them after
 * every station, the space has to be cut again for each, and the visibility
 * graph costs the square of its nodes to build. Spending a node a meter on
 * ground that grows all afternoon is how a planner comes to spend more time
 * thinking about the trench than the trench takes to dig.
 *
 * Two meters is not an arbitrary trim: it is `MIN_MACHINE_PASS_M`, the
 * shortest stretch anybody brings the machine out for (passes.ts). A corridor
 * offering to be joined more finely than that is offering something no trencher
 * does. What a run pays per meter is unchanged — {@link TRENCH_FOLLOW_FACTOR}
 * is a price, not a spacing.
 */
export const TRENCH_NODE_SPACING_M = TRENCH_CORRIDOR_MIN_M;

/** How far apart the points on an offset curve stand, meters. */
export const CURVE_NODE_SPACING_M = 1;

/**
 * How far an obstacle's own corner is pushed out from it before it becomes a
 * node: a whole trench, so a route bending round it is comfortably clear
 * rather than sitting on the clearance limit.
 */
export const CORNER_INFLATE_M = TRENCH_WIDTH_M;

/**
 * How coarsely an un-diggable ring is simplified before its corners become
 * nodes. The fixtures densify every ring to 0.35 m edges, so without this a
 * circle would contribute a hundred nodes that all say the same thing.
 */
export const CORNER_SIMPLIFY_M = 0.25;

/**
 * How close two routes have to be in price before the grain gets to choose
 * between them: **exactly equal**, to within {@link EPS_M}.
 *
 * The grain buys no meters ({@link GRAIN_WEIGHT} ships at 0 — its comment has
 * the arithmetic). What is left for it here is settling DRAWS, and a draw is a
 * draw: two ways to a node that cost the same to the last millimetre, where
 * choosing the one lying with the grain costs the plan nothing at all.
 *
 * **Why not a band.** The operator decision behind T-021-02 offered the grain
 * routes "within 1% of equal cost". Built that way it buys meters after all,
 * which is the one thing the same decision forbids, and it shows: at a 1% band
 * `freespace.test.ts > runs straight where nothing is in the way` laid an
 * open-ground run [1,1] -> [8,4] as a four-point dogleg through [1.25, 0.99]
 * and [1.75, 1.49] — 0.99% more trench and two more fittings for a bearing —
 * and `one-way-in.test.ts`'s sample-yard station `z-front-s1` went from 97.58
 * to 106.65, outside the third that ticket allows. A band wide enough to
 * matter is a band wide enough to wander. So the band is zero: the search
 * stays the exact shortest path it has always been, and the grain only picks
 * between routes that already tied.
 */
export const TIE_BAND = 0;

/** How many Weiszfeld steps {@link relaxJunction} takes. Fixed, so it is reproducible. */
export const WEISZFELD_ITERATIONS = 32;

/** Float slack, meters. */
const EPS_M = 1e-9;

// ---------------------------------------------------------------------------
// Clearance: the ground, and how far a point stands from the edge of it
// ---------------------------------------------------------------------------

interface Obstacle {
	ring: Ring;
	min: Vec2;
	max: Vec2;
}

/** A uniform bucket grid over every un-diggable ring's EDGES. */
interface EdgeHash {
	cellM: number;
	min: Vec2;
	cols: number;
	rows: number;
	/** Edge ids per bucket; an edge id is `ringIndex * 1e6 + vertexIndex`. */
	buckets: Array<Array<readonly [Vec2, Vec2]>>;
}

/**
 * Every ring `isDiggable` refuses: a keep-out plot's boundary, and the yard's
 * standalone keep-outs. Read in the same order `isDiggable` reads them, so the
 * two can never disagree about which ground is which.
 */
export function keepOutRings(yard: Yard, surfaceCross = false): Ring[] {
	const rings: Ring[] = [];
	for (const plot of yard.plots) {
		if (!plotIsKeepOut(plot)) continue;
		// A surface-crossing run reads the ground the way `isLayable` does:
		// unflagged paving is crossable on grade, everything else still stands.
		if (surfaceCross && plot.kind === 'paving' && plot.keepOut !== true) continue;
		rings.push(plot.ring);
	}
	for (const ring of yard.keepOuts ?? []) rings.push(ring);
	return rings;
}

function bboxOf(ring: Ring): { min: Vec2; max: Vec2 } {
	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	for (const [x, y] of ring) {
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	return { min: [minX, minY], max: [maxX, maxY] };
}

function buildEdgeHash(obstacles: readonly Obstacle[], cellM: number): EdgeHash {
	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	for (const o of obstacles) {
		if (o.min[0] < minX) minX = o.min[0];
		if (o.min[1] < minY) minY = o.min[1];
		if (o.max[0] > maxX) maxX = o.max[0];
		if (o.max[1] > maxY) maxY = o.max[1];
	}
	if (!Number.isFinite(minX)) {
		minX = minY = 0;
		maxX = maxY = 0;
	}
	const cols = Math.max(1, Math.ceil((maxX - minX) / cellM) + 1);
	const rows = Math.max(1, Math.ceil((maxY - minY) / cellM) + 1);
	const buckets: EdgeHash['buckets'] = [];
	for (let i = 0; i < cols * rows; i++) buckets.push([]);
	const hash: EdgeHash = { cellM, min: [minX, minY], cols, rows, buckets };
	for (const o of obstacles) {
		for (let i = 0; i < o.ring.length; i++) {
			const a = o.ring[i];
			const b = o.ring[(i + 1) % o.ring.length];
			const c0 = clampIdx(Math.floor((Math.min(a[0], b[0]) - minX) / cellM), cols);
			const c1 = clampIdx(Math.floor((Math.max(a[0], b[0]) - minX) / cellM), cols);
			const r0 = clampIdx(Math.floor((Math.min(a[1], b[1]) - minY) / cellM), rows);
			const r1 = clampIdx(Math.floor((Math.max(a[1], b[1]) - minY) / cellM), rows);
			for (let r = r0; r <= r1; r++)
				for (let c = c0; c <= c1; c++) buckets[r * cols + c].push([a, b]);
		}
	}
	return hash;
}

const clampIdx = (i: number, n: number): number => (i < 0 ? 0 : i >= n ? n - 1 : i);

/** Is any un-diggable EDGE within `withinM` of `p`? */
function nearAnEdge(hash: EdgeHash, p: Vec2, withinM: number): boolean {
	const { cellM, min, cols, rows, buckets } = hash;
	const c0 = Math.floor((p[0] - withinM - min[0]) / cellM);
	const c1 = Math.floor((p[0] + withinM - min[0]) / cellM);
	const r0 = Math.floor((p[1] - withinM - min[1]) / cellM);
	const r1 = Math.floor((p[1] + withinM - min[1]) / cellM);
	for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++)
		for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++)
			for (const [a, b] of buckets[r * cols + c]) if (distToSegment(p, a, b) < withinM) return true;
	return false;
}

// ---------------------------------------------------------------------------
// The free space itself
// ---------------------------------------------------------------------------

/** One visibility-graph edge: where it goes, what it lays, what it costs. */
interface Sightline {
	to: number;
	lengthM: number;
	/** What the SEARCH prices it at: meters, discounted along a feature line. */
	costM: number;
	/** The same, with the grain charged on top — what the run is quoted at. */
	grainM: number;
	/** How many of its meters run off the grain — what settles a draw. */
	offM: number;
}

/** The open ground of one yard, with the graph a route is planned on. */
export interface FreeSpace {
	yard: Yard;
	/** The raster this space is sampled against — samples fall every `cellM / 2`. */
	cellM: number;
	sampleM: number;
	clearanceM: number;
	edgeFollowFactor: number;
	/** What a meter along an already-open trench costs — {@link TRENCH_FOLLOW_FACTOR}. */
	trenchFollowFactor: number;
	/** The opened runs this space offers as corridors, world coordinates. Empty by default. */
	trenchLines: Vec2[][];
	/**
	 * The yard's grain. Always read, whatever the weight: at weight 0 it buys no
	 * meters but still settles draws ({@link TIE_BAND}).
	 */
	grain: GrainField;
	/** What fighting it multiplies a meter by at worst — 0, and see {@link GRAIN_WEIGHT}. */
	grainWeight: number;
	/** The trees this space's runs have to reckon with (risk.ts). Empty on a yard with none. */
	riskDisks: RiskDisk[];
	/** What a meter inside one of them costs, as a multiple. 1 leaves the space risk-blind. */
	riskFactor: number;
	/** Visibility-graph node positions, obstacle corners first. */
	nodes: Vec2[];
	/** Which corridor a node stands on, or -1 for an obstacle corner. */
	curveOf: Int32Array;
	/** Where along that corridor it stands. -1 for an obstacle corner. */
	stepOf: Int32Array;
	/**
	 * What a step ALONG each corridor is discounted by, indexed by the id in
	 * {@link curveOf}: {@link edgeFollowFactor} for a plot boundary's offset
	 * curve, {@link trenchFollowFactor} for a run the yard has already dug.
	 * One array rather than two kinds of node, so the adjacency build prices
	 * every corridor through the same line.
	 */
	curveFactor: number[];
	adj: Sightline[][];
	obstacles: Obstacle[];
	/**
	 * Unflagged paving rings this space lets a SURFACE line cross — dropped
	 * from `obstacles`, kept here so {@link freeAt} can still refuse the deep
	 * interior of a broad slab (keep-out.ts `SURFACE_CROSS_REACH_M`). Empty on
	 * every trench-only space.
	 */
	crossable: Obstacle[];
	hash: EdgeHash;
	/** Answers already worked out, so a tree built by trial does not pay twice. */
	memo: Map<string, FreePath | null>;
	/** Which nodes a loose point can see, remembered for the same reason. */
	sight: Map<string, Int32Array>;
}

/** What {@link freePath} found: the polyline, its meters, and what it cost. */
export interface FreePath {
	/** From the start point to the goal, both included. */
	points: Vec2[];
	/** True Euclidean meters — what actually gets laid. */
	lengthM: number;
	/** Meters as the router priced them, with the edge-following discount applied. */
	costM: number;
}

/** How a free space is cut for one yard. */
export interface FreeSpaceOptions {
	/** The routing raster's cell, meters — sets the sampling step. */
	cellM: number;
	/** How far a pipe stays from un-diggable ground (default half a trench). */
	clearanceM?: number;
	/** What a meter along a plot boundary costs (default {@link EDGE_FOLLOW_FACTOR}). */
	edgeFollowFactor?: number;
	/**
	 * The polylines of runs the yard has ALREADY DUG (`OpenGround.lines`,
	 * trenches.ts), offered to this space as corridors: nodes a meter apart
	 * along each one, steps between consecutive nodes priced at
	 * {@link trenchFollowFactor}.
	 *
	 * This is how the open planner comes to know what the grid router has
	 * always known (`DripInput.openGround`) — that a run laid after another one
	 * is laid into a yard with ground already open in it. Empty or absent
	 * leaves the space exactly as it was before T-026-03.
	 *
	 * Routing preference only: no hard rule reads it, `freeAt` still owns which
	 * ground is diggable, and `FreePath.lengthM` is the true meters whatever is
	 * passed here.
	 */
	trenchLines?: readonly (readonly Vec2[])[];
	/** What a meter in one of them costs (default {@link TRENCH_FOLLOW_FACTOR}). */
	trenchFollowFactor?: number;
	/**
	 * What a meter across the grain costs on top of itself, overriding
	 * {@link GRAIN_WEIGHT}, which is **0**: the shipped router prices legs in
	 * plain meters and lets the grain settle draws only ({@link TIE_BAND}).
	 * Raise it and every leg off the grain is quoted dearer than it lays; see
	 * {@link GRAIN_WEIGHT} for why nothing usable lives above zero.
	 *
	 * Routing preference only — no hard rule reads it, `freeAt` still owns
	 * which ground is diggable, and `FreePath.lengthM` is the true meters
	 * whatever this is set to.
	 */
	grainWeight?: number;
	/**
	 * What a meter inside a tree's RISK DISK costs this run, as a multiple of
	 * the same meter anywhere else (risk.ts): {@link RISK_COST_FACTOR} for the
	 * pressurized runs that pay it, and **1** — the default — for everything
	 * else, which prices the space exactly as it was priced before T-023-02.
	 *
	 * Routing preference only. No hard rule reads it, `freeAt` still owns which
	 * ground is diggable, and `FreePath.lengthM` is the true meters whatever
	 * this is set to.
	 */
	riskFactor?: number;
	/**
	 * True for a LOW-PRESSURE run whose line may cross hard standing ON GRADE
	 * (`DripInput.surfaceCross`, keep-out.ts `isLayable`): unflagged `paving`
	 * plots stop being obstacles, because drip tube crosses a walk pinned at
	 * the edges and nothing has to be dug for it. Structures, flagged plots and
	 * standalone keep-outs still stand. Default false — the trench-only world.
	 */
	surfaceCross?: boolean;
}

/**
 * May a pipe sit here? `isDiggable` decides whether the ground is ours at all;
 * the clearance decides whether a trench of real width fits without cutting
 * into ground that is not.
 */
export function freeAt(fs: FreeSpace, p: Vec2): boolean {
	if (nearAnEdge(fs.hash, p, fs.clearanceM)) return false;
	// `fs.obstacles` are exactly the rings `isDiggable` refuses — same rings,
	// same ray cast, read in the same order (see {@link keepOutRings}) — so
	// asking them directly is asking the one oracle, only without walking the
	// diggable plots it would skip anyway. A test pins the two together over
	// the whole yard; if they ever part company it says so.
	for (const o of fs.obstacles)
		if (p[0] >= o.min[0] && p[0] <= o.max[0] && p[1] >= o.min[1] && p[1] <= o.max[1])
			if (pointInRing(p, o.ring)) return false;
	// A crossing space still refuses the DEEP interior of a slab it may cross:
	// a surface line reaches SURFACE_CROSS_REACH_M in from the edge and no
	// further, which is what keeps a walk crossable and a driveway not
	// (keep-out.ts `isLayable` — the validator's half of this same rule).
	for (const o of fs.crossable)
		if (p[0] >= o.min[0] && p[0] <= o.max[0] && p[1] >= o.min[1] && p[1] <= o.max[1])
			if (pointInRing(p, o.ring) && distToRing(p, o.ring) > SURFACE_CROSS_REACH_M) return false;
	return true;
}

/**
 * {@link freeAt} without the clearance — the plain "may we dig here?", asked of
 * `isDiggable` itself. Here so a caller (and the test that pins the two) can
 * tell the two questions apart.
 */
export function diggableAt(fs: FreeSpace, p: Vec2): boolean {
	return isDiggable(p, fs.yard);
}

/**
 * May the pipe run straight from `a` to `b`? Sampled every half cell, both
 * ends included — the coarsest step that cannot walk clean over something it
 * should have seen.
 */
export function freeSightline(fs: FreeSpace, a: Vec2, b: Vec2): boolean {
	const steps = Math.max(1, Math.ceil(dist(a, b) / fs.sampleM));
	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		if (!freeAt(fs, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
	}
	return true;
}

/** Ramer-Douglas-Peucker, so a densified ring stops being a hundred corners. */
function simplify(points: readonly Vec2[], tolM: number): Vec2[] {
	if (points.length <= 2) return [...points];
	let worst = -1;
	let worstD = 0;
	const a = points[0];
	const b = points[points.length - 1];
	for (let i = 1; i < points.length - 1; i++) {
		const d = distToSegment(points[i], a, b);
		if (d > worstD) {
			worstD = d;
			worst = i;
		}
	}
	if (worstD <= tolM) return [a, b];
	const left = simplify(points.slice(0, worst + 1), tolM);
	const right = simplify(points.slice(worst), tolM);
	return [...left.slice(0, -1), ...right];
}

/** The outward unit normal of a ring at vertex `i` — away from what it encloses. */
function outwardAt(ring: Ring, i: number): Vec2 {
	const prev = ring[(i - 1 + ring.length) % ring.length];
	const next = ring[(i + 1) % ring.length];
	const dx = next[0] - prev[0];
	const dy = next[1] - prev[1];
	const l = Math.hypot(dx, dy);
	if (l < EPS_M) return [0, 0];
	// Both sides of the chord through the neighbours; take the one that leaves
	// the ring. A tiny probe is enough — the ring is simple.
	const n: Vec2 = [-dy / l, dx / l];
	const probe: Vec2 = [ring[i][0] + n[0] * 1e-4, ring[i][1] + n[1] * 1e-4];
	return pointInRing(probe, ring) ? [-n[0], -n[1]] : n;
}

/**
 * A plot boundary's candidate corridor: the ring pushed `offsetM` outward, the
 * curve a trench beside that feature line would follow. Exported because it is
 * what {@link EDGE_FOLLOW_FACTOR} discounts, and a reader wanting to check that
 * a run really followed a path edge measures against this.
 */
export function offsetCurve(ring: Ring, offsetM: number = EDGE_OFFSET_M): Vec2[] {
	return offsetRing(ring, offsetM);
}

/** A ring pushed `offsetM` outward, vertex by vertex along its outward normal. */
function offsetRing(ring: Ring, offsetM: number): Vec2[] {
	const out: Vec2[] = [];
	for (let i = 0; i < ring.length; i++) {
		const n = outwardAt(ring, i);
		out.push([ring[i][0] + n[0] * offsetM, ring[i][1] + n[1] * offsetM]);
	}
	return out;
}

/** A closed polyline walked at `spacingM`, first point kept, order preserved. */
function resampleClosed(points: readonly Vec2[], spacingM: number): Vec2[] {
	if (points.length === 0) return [];
	const out: Vec2[] = [points[0]];
	let carried = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i];
		const b = points[(i + 1) % points.length];
		const legM = dist(a, b);
		if (legM < EPS_M) continue;
		let at = spacingM - carried;
		while (at < legM - EPS_M) {
			const t = at / legM;
			out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
			at += spacingM;
		}
		carried = legM - (at - spacingM);
	}
	return out;
}

/** An OPEN polyline walked at `spacingM`, both ends kept, order preserved. */
function resampleOpen(points: readonly Vec2[], spacingM: number): Vec2[] {
	if (points.length === 0) return [];
	const out: Vec2[] = [points[0]];
	let carried = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const a = points[i];
		const b = points[i + 1];
		const legM = dist(a, b);
		if (legM < EPS_M) continue;
		let at = spacingM - carried;
		while (at < legM - EPS_M) {
			const t = at / legM;
			out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
			at += spacingM;
		}
		carried = legM - (at - spacingM);
	}
	const last = points[points.length - 1];
	if (dist(out[out.length - 1], last) > EPS_M) out.push([last[0], last[1]]);
	return out;
}

/**
 * Cut the free space of one yard: the clearance oracle, the visibility graph,
 * and the corridors a route may prefer to follow — the plot boundaries' offset
 * curves, and the trenches earlier runs have already opened.
 */
export function buildFreeSpace(yard: Yard, opts: FreeSpaceOptions): FreeSpace {
	const clearanceM = opts.clearanceM ?? TRENCH_CLEARANCE_M;
	const grainWeight = opts.grainWeight ?? GRAIN_WEIGHT;
	const riskFactor = opts.riskFactor ?? 1;
	const surfaceCross = opts.surfaceCross === true;
	const obstacles: Obstacle[] = keepOutRings(yard, surfaceCross).map((ring) => ({
		ring,
		...bboxOf(ring)
	}));
	// The rings the crossing dropped, kept for the depth cap in freeAt.
	const crossable: Obstacle[] = surfaceCross
		? yard.plots
				.filter((plot) => plotIsKeepOut(plot) && plot.kind === 'paving' && plot.keepOut !== true)
				.map((plot) => ({ ring: plot.ring, ...bboxOf(plot.ring) }))
		: [];
	const hash = buildEdgeHash(obstacles, Math.max(0.5, clearanceM * 4));
	const fs: FreeSpace = {
		yard,
		cellM: opts.cellM,
		sampleM: opts.cellM / 2,
		clearanceM,
		edgeFollowFactor: opts.edgeFollowFactor ?? EDGE_FOLLOW_FACTOR,
		trenchFollowFactor: opts.trenchFollowFactor ?? TRENCH_FOLLOW_FACTOR,
		trenchLines: (opts.trenchLines ?? []).map((line) => line.map((p) => [p[0], p[1]] as Vec2)),
		grain: yardGrainField(yard),
		grainWeight,
		riskDisks: riskFactor > 1 ? treeRiskDisks(yard) : [],
		riskFactor,
		nodes: [],
		curveOf: new Int32Array(0),
		stepOf: new Int32Array(0),
		curveFactor: [],
		adj: [],
		obstacles,
		crossable,
		hash,
		memo: new Map(),
		sight: new Map()
	};

	const nodes: Vec2[] = [];
	const curveOf: number[] = [];
	const stepOf: number[] = [];
	const curveFactor: number[] = [];

	// Corners first: every un-diggable ring, simplified, each surviving corner
	// pushed clear of the ring it belongs to. These are the points a Euclidean
	// shortest path bends at.
	for (const o of obstacles) {
		const coarse = simplify([...o.ring, o.ring[0]], CORNER_SIMPLIFY_M).slice(0, -1);
		for (let i = 0; i < coarse.length; i++) {
			const n = outwardAt(coarse, i);
			const p: Vec2 = [
				coarse[i][0] + n[0] * (clearanceM + CORNER_INFLATE_M),
				coarse[i][1] + n[1] * (clearanceM + CORNER_INFLATE_M)
			];
			if (!freeAt(fs, p)) continue;
			nodes.push(p);
			curveOf.push(-1);
			stepOf.push(-1);
		}
	}

	// Then the offset curves: one trench's offset outside every plot boundary,
	// walked at a meter a step. A stretch that runs into a wall or a keep-out
	// simply stops being a curve there and picks up again on the far side, so a
	// curve is always a run of points a trench could really follow.
	/**
	 * One walked line laid down as corridors: every unbroken run of points that
	 * a trench could really sit on becomes a corridor of its own, priced at
	 * `factor` a meter along it.
	 */
	const layCorridor = (walked: readonly Vec2[], factor: number): void => {
		let run: Vec2[] = [];
		const flush = (): void => {
			if (run.length >= 2) {
				for (let i = 0; i < run.length; i++) {
					nodes.push(run[i]);
					curveOf.push(curveFactor.length);
					stepOf.push(i);
				}
				curveFactor.push(factor);
			}
			run = [];
		};
		for (const p of walked) {
			if (freeAt(fs, p)) run.push(p);
			else flush();
		}
		flush();
	};

	for (const plot of yard.plots)
		layCorridor(
			resampleClosed(offsetRing(plot.ring, EDGE_OFFSET_M), CURVE_NODE_SPACING_M),
			fs.edgeFollowFactor
		);

	// Then the trenches the yard has already opened, walked the same way and at
	// the same spacing — the corridor an installer would drop this run straight
	// into rather than cutting a second one beside it. The line is followed as
	// it was LAID, so a run that swept round a tree offers a corridor that
	// sweeps round it too.
	for (const line of fs.trenchLines) {
		if (polylineLength(line) < TRENCH_CORRIDOR_MIN_M) continue;
		layCorridor(resampleOpen(line, TRENCH_NODE_SPACING_M), fs.trenchFollowFactor);
	}

	fs.nodes = nodes;
	fs.curveOf = Int32Array.from(curveOf);
	fs.stepOf = Int32Array.from(stepOf);
	fs.curveFactor = curveFactor;
	fs.adj = nodes.map(() => []);
	for (let i = 0; i < nodes.length; i++) {
		for (let j = i + 1; j < nodes.length; j++) {
			if (!freeSightline(fs, nodes[i], nodes[j])) continue;
			const lengthM = dist(nodes[i], nodes[j]);
			// Consecutive points on one corridor ARE that corridor: the discount is
			// for following it, not for cutting across the ground it encloses.
			const along =
				fs.curveOf[i] >= 0 &&
				fs.curveOf[i] === fs.curveOf[j] &&
				Math.abs(fs.stepOf[i] - fs.stepOf[j]) === 1;
			const factor = along ? fs.curveFactor[fs.curveOf[i]] : 1;
			const riskM = legRiskExtraM(fs, nodes[i], nodes[j]);
			const costM = lengthM * factor + riskM;
			const grainM = legCostM(fs, nodes[i], nodes[j], factor);
			const offM = legOffGrainM(fs, nodes[i], nodes[j]);
			fs.adj[i].push({ to: j, lengthM, costM, grainM, offM });
			fs.adj[j].push({ to: i, lengthM, costM, grainM, offM });
		}
	}
	return fs;
}

/**
 * What one straight leg costs this free space: its true meters, the grain
 * charged on top (T-021-02), and the corridor discount where the leg IS a step
 * along one — a plot boundary's offset curve, or a trench already open.
 *
 * `factor` is 1 for a leg that follows no corridor, which is every loose end a
 * search splices on. The one place a leg is priced, so the visibility graph and
 * those loose ends can never be on different price lists.
 */
function legCostM(fs: FreeSpace, a: Vec2, b: Vec2, factor = 1): number {
	const costM = grainLegCostM(fs.grain, a, b, fs.grainWeight);
	return costM * factor + legRiskExtraM(fs, a, b);
}

/**
 * What a leg pays for the trees it runs under, in meters on top of its own:
 * the meters of it inside a risk disk, times what the multiplier adds
 * (risk.ts).
 *
 * Zero on a risk-blind space and zero on a yard with no trees, so a space cut
 * without {@link FreeSpaceOptions.riskFactor} prices every leg to the last bit
 * exactly as it did before this existed.
 */
function legRiskExtraM(fs: FreeSpace, a: Vec2, b: Vec2): number {
	if (fs.riskFactor <= 1 || fs.riskDisks.length === 0) return 0;
	return legRiskM(fs.riskDisks, a, b) * (fs.riskFactor - 1);
}

/**
 * What the SEARCH prices one loose-end leg at: its plain meters — a loose end
 * never lies along an offset curve — plus the trees it runs under. The
 * visibility graph's own edges are priced the same way when it is built, which
 * is what keeps the two halves of a path on one price list.
 */
function legSearchM(fs: FreeSpace, a: Vec2, b: Vec2): number {
	return dist(a, b) + legRiskExtraM(fs, a, b);
}

/**
 * How many of a leg's meters run off the grain: `offGrainCost` integrated along
 * it, in meters rather than as a fraction, so a long leg across the grain
 * outweighs a short one and two routes are compared on the same units.
 *
 * This is what settles a draw ({@link TIE_BAND}) and it is priced at nothing —
 * it never enters `costM` or `grainM`, and it cannot make a route longer than
 * the band allows.
 */
function legOffGrainM(fs: FreeSpace, a: Vec2, b: Vec2): number {
	return legOffGrain(fs.grain, a, b) * dist(a, b);
}

/**
 * The same space with the yard's opened trenches added to it as corridors.
 *
 * A yard's plot boundaries are cut once; its trenches grow by one run every
 * station, and cutting the whole space again for each of them would rebuild a
 * visibility graph that has not changed in the part that costs the most —
 * every corner against every other corner. So the base space is cut once and
 * kept, and this adds only what is new: the corridor nodes, and their
 * sightlines against everything already standing.
 *
 * The result is node for node and edge for edge what {@link buildFreeSpace}
 * would have produced with the same lines in hand — the nodes go on in the
 * same order and are priced through the same line — and a test pins the two
 * together.
 */
function withTrenchCorridors(
	base: FreeSpace,
	lines: readonly (readonly Vec2[])[],
	factor: number
): FreeSpace {
	const fs: FreeSpace = {
		...base,
		trenchFollowFactor: factor,
		trenchLines: lines.map((line) => line.map((p) => [p[0], p[1]] as Vec2)),
		nodes: [...base.nodes],
		curveFactor: [...base.curveFactor],
		adj: base.adj.map((row) => [...row]),
		memo: new Map(),
		sight: new Map()
	};
	const curveOf = [...base.curveOf];
	const stepOf = [...base.stepOf];

	const grown = base.nodes.length;
	for (const line of fs.trenchLines) {
		if (polylineLength(line) < TRENCH_CORRIDOR_MIN_M) continue;
		let run: Vec2[] = [];
		const flush = (): void => {
			if (run.length >= 2) {
				for (let i = 0; i < run.length; i++) {
					fs.nodes.push(run[i]);
					curveOf.push(fs.curveFactor.length);
					stepOf.push(i);
				}
				fs.curveFactor.push(factor);
			}
			run = [];
		};
		for (const p of resampleOpen(line, TRENCH_NODE_SPACING_M)) {
			if (freeAt(base, p)) run.push(p);
			else flush();
		}
		flush();
	}
	fs.curveOf = Int32Array.from(curveOf);
	fs.stepOf = Int32Array.from(stepOf);
	for (let i = grown; i < fs.nodes.length; i++) fs.adj.push([]);
	for (let j = grown; j < fs.nodes.length; j++)
		for (let i = 0; i < j; i++) {
			if (!freeSightline(fs, fs.nodes[i], fs.nodes[j])) continue;
			const lengthM = dist(fs.nodes[i], fs.nodes[j]);
			const along =
				fs.curveOf[i] >= 0 &&
				fs.curveOf[i] === fs.curveOf[j] &&
				Math.abs(fs.stepOf[i] - fs.stepOf[j]) === 1;
			const stepFactor = along ? fs.curveFactor[fs.curveOf[i]] : 1;
			const riskM = legRiskExtraM(fs, fs.nodes[i], fs.nodes[j]);
			const costM = lengthM * stepFactor + riskM;
			const grainM = legCostM(fs, fs.nodes[i], fs.nodes[j], stepFactor);
			const offM = legOffGrainM(fs, fs.nodes[i], fs.nodes[j]);
			fs.adj[i].push({ to: j, lengthM, costM, grainM, offM });
			fs.adj[j].push({ to: i, lengthM, costM, grainM, offM });
		}
	return fs;
}

/** One free space per yard and raster, cut once and handed out. */
const CACHE = new WeakMap<Yard, Map<string, FreeSpace>>();

/**
 * The corridors a space was cut with, as one short string.
 *
 * A yard's opened ground GROWS as the plan is laid — one more run in it after
 * every station — so the trench lines are part of what makes two spaces
 * different and have to be part of the cache key. Written out in full they are
 * thousands of characters a station; folded here to a length, a total, and an
 * FNV-1a hash of the coordinates rounded to the millimeter, which is finer
 * than any trench is dug to. Deterministic: the same lines in the same order
 * always fold to the same string.
 */
function trenchKey(lines: readonly (readonly Vec2[])[] | undefined): string {
	if (!lines || lines.length === 0) return '-';
	let hash = 0x811c9dc5;
	let points = 0;
	const bite = (v: number): void => {
		hash = Math.imul(hash ^ (Math.round(v * 1000) | 0), 0x01000193) >>> 0;
	};
	for (const line of lines) {
		bite(line.length);
		for (const p of line) {
			bite(p[0]);
			bite(p[1]);
			points++;
		}
	}
	return `${lines.length}.${points}.${hash.toString(36)}`;
}

/** {@link buildFreeSpace}, remembered — the same yard is not cut twice. */
export function freeSpaceFor(yard: Yard, opts: FreeSpaceOptions): FreeSpace {
	let byKey = CACHE.get(yard);
	if (!byKey) {
		byKey = new Map();
		CACHE.set(yard, byKey);
	}
	const key = `${opts.cellM}|${opts.clearanceM ?? TRENCH_CLEARANCE_M}|${opts.edgeFollowFactor ?? EDGE_FOLLOW_FACTOR}|${opts.grainWeight ?? GRAIN_WEIGHT}|${opts.riskFactor ?? 1}|${opts.surfaceCross === true ? 'x' : 't'}|${opts.trenchFollowFactor ?? TRENCH_FOLLOW_FACTOR}|${trenchKey(opts.trenchLines)}`;
	const found = byKey.get(key);
	if (found) return found;
	const lines = opts.trenchLines ?? [];
	// With trenches in hand the base space — the one this yard would be cut
	// without them — is fetched (and cached) first, and the corridors are added
	// to a copy of it. Every station gets its own space that way without every
	// station paying for the corners again.
	const fs =
		lines.length > 0
			? withTrenchCorridors(
					freeSpaceFor(yard, { ...opts, trenchLines: [] }),
					lines,
					opts.trenchFollowFactor ?? TRENCH_FOLLOW_FACTOR
				)
			: buildFreeSpace(yard, opts);
	byKey.set(key, fs);
	return fs;
}

// ---------------------------------------------------------------------------
// The shortest path itself
// ---------------------------------------------------------------------------

const memoKey = (a: Vec2, b: Vec2): string =>
	`${a[0].toFixed(4)},${a[1].toFixed(4)}>${b[0].toFixed(4)},${b[1].toFixed(4)}`;

/**
 * The shortest way to lay pipe from `a` to `b` over ground that may be dug,
 * keeping half a trench clear of ground that may not.
 *
 * Straight when it can be. Otherwise a polyline bending round the corners of
 * whatever is in the way, preferring — by {@link EDGE_FOLLOW_FACTOR} — to run
 * along a plot boundary's offset curve where one is going the same way.
 * Null when no run of open ground joins the two at all.
 *
 * Deterministic: the graph is built in a fixed order and every tie in the
 * search is broken by node index, so one pair of points has one answer.
 */
export function freePath(fs: FreeSpace, a: Vec2, b: Vec2): FreePath | null {
	const key = memoKey(a, b);
	const seen = fs.memo.get(key);
	if (seen !== undefined) return seen;
	const answer = solvePath(fs, a, b);
	fs.memo.set(key, answer);
	return answer;
}

/** {@link freePath}'s cost, or `Infinity` where there is no path. */
export function freeCost(fs: FreeSpace, a: Vec2, b: Vec2): number {
	return freePath(fs, a, b)?.costM ?? Infinity;
}

/** {@link freePath}'s true meters, or `Infinity` where there is no path. */
export function freeLength(fs: FreeSpace, a: Vec2, b: Vec2): number {
	return freePath(fs, a, b)?.lengthM ?? Infinity;
}

/** Which graph nodes a loose point can see, remembered per point. */
function visibleNodes(fs: FreeSpace, p: Vec2): Int32Array {
	const key = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
	const seen = fs.sight.get(key);
	if (seen) return seen;
	const out: number[] = [];
	for (let i = 0; i < fs.nodes.length; i++) if (freeSightline(fs, p, fs.nodes[i])) out.push(i);
	const packed = Int32Array.from(out);
	fs.sight.set(key, packed);
	return packed;
}

function solvePath(fs: FreeSpace, a: Vec2, b: Vec2): FreePath | null {
	if (!freeAt(fs, a) || !freeAt(fs, b)) return null;
	const straight = freeSightline(fs, a, b) ? dist(a, b) : Infinity;

	const n = fs.nodes.length;
	const START = n;
	const GOAL = n + 1;
	// `cost` is the true shortest price to a node and drives the search; a
	// tie-break never inflates it. The route carried is always one that costs
	// exactly `cost` — where two of those exist, the grain picks ({@link
	// TIE_BAND}).
	const cost = new Float64Array(n + 2).fill(Infinity);
	const laid = new Float64Array(n + 2).fill(Infinity);
	const grainM = new Float64Array(n + 2).fill(Infinity);
	const offM = new Float64Array(n + 2).fill(Infinity);
	const from = new Int32Array(n + 2).fill(-1);
	const done = new Uint8Array(n + 2);

	const fromStart = visibleNodes(fs, a);
	const toGoal = visibleNodes(fs, b);
	const goalSet = new Set(toGoal);

	/**
	 * Offer one way of reaching `to`. Cheaper wins outright. A way that costs
	 * the same to within {@link EPS_M} — a real draw — wins only by running
	 * strictly fewer meters off the grain, so equal-and-equal still falls to
	 * whichever was offered first, which is node index order.
	 */
	const offer = (
		to: number,
		viaCost: number,
		viaLaid: number,
		viaGrain: number,
		viaOff: number,
		parent: number
	): void => {
		const cheaper = viaCost < cost[to] - EPS_M;
		const drawn = !cheaper && viaCost < cost[to] + EPS_M && viaOff < offM[to] - EPS_M;
		if (!cheaper && !drawn) return;
		if (cheaper) cost[to] = viaCost;
		laid[to] = viaLaid;
		grainM[to] = viaGrain;
		offM[to] = viaOff;
		from[to] = parent;
	};

	cost[START] = 0;
	laid[START] = 0;
	grainM[START] = 0;
	offM[START] = 0;
	if (Number.isFinite(straight)) {
		cost[GOAL] = legSearchM(fs, a, b);
		laid[GOAL] = straight;
		grainM[GOAL] = legCostM(fs, a, b);
		offM[GOAL] = legOffGrainM(fs, a, b);
		from[GOAL] = START;
	}
	for (const i of fromStart) {
		const d = dist(a, fs.nodes[i]);
		cost[i] = legSearchM(fs, a, fs.nodes[i]);
		laid[i] = d;
		grainM[i] = legCostM(fs, a, fs.nodes[i]);
		offM[i] = legOffGrainM(fs, a, fs.nodes[i]);
		from[i] = START;
	}

	// A few hundred nodes: a linear scan settles them faster than a heap does,
	// and it settles them in index order, which is what makes ties reproducible.
	for (;;) {
		let best = -1;
		for (let i = 0; i < n + 2; i++)
			if (!done[i] && cost[i] < Infinity && (best < 0 || cost[i] < cost[best] - EPS_M)) best = i;
		if (best < 0 || best === GOAL) break;
		done[best] = 1;
		if (best === START) continue;
		for (const e of fs.adj[best]) {
			if (done[e.to]) continue;
			offer(
				e.to,
				cost[best] + e.costM,
				laid[best] + e.lengthM,
				grainM[best] + e.grainM,
				offM[best] + e.offM,
				best
			);
		}
		if (goalSet.has(best)) {
			const d = dist(fs.nodes[best], b);
			offer(
				GOAL,
				cost[best] + legSearchM(fs, fs.nodes[best], b),
				laid[best] + d,
				grainM[best] + legCostM(fs, fs.nodes[best], b),
				offM[best] + legOffGrainM(fs, fs.nodes[best], b),
				best
			);
		}
	}

	if (!Number.isFinite(cost[GOAL])) return null;
	const points: Vec2[] = [b];
	for (let i = from[GOAL]; i >= 0 && i !== START; i = from[i]) points.push(fs.nodes[i]);
	points.push(a);
	points.reverse();
	return { points, lengthM: laid[GOAL], costM: grainM[GOAL] };
}

// ---------------------------------------------------------------------------
// Where three runs meet
// ---------------------------------------------------------------------------

/**
 * Slide a junction toward the point its arms would rather meet at.
 *
 * Three pipes meeting at a point lay least tubing when they meet at 120
 * degrees — the Fermat point of the triangle their far ends make — and the
 * classic way to find it is Weiszfeld's iteration: step to the arms' weighted
 * average, weights one over the current distance, over and over. A fixed
 * {@link WEISZFELD_ITERATIONS} steps, so the answer is the same answer every
 * time rather than however far a tolerance loop happened to get.
 *
 * The move is only taken while the junction can still SEE every arm across
 * open ground: a junction that would have to slide behind the house is not a
 * junction the installer can dig, so the last point that could is the answer,
 * and against a wall that is the point it started from.
 */
export function relaxJunction(
	fs: FreeSpace,
	arms: readonly Vec2[],
	start: Vec2,
	iterations: number = WEISZFELD_ITERATIONS
): Vec2 {
	if (arms.length < 3) return start;
	const visible = (p: Vec2): boolean =>
		freeAt(fs, p) && arms.every((arm) => freeSightline(fs, p, arm));
	let best = start;
	let at = start;
	for (let k = 0; k < iterations; k++) {
		let wx = 0,
			wy = 0,
			w = 0;
		for (const arm of arms) {
			const d = dist(at, arm);
			if (d < 1e-6) return best; // standing on an arm: there is nothing to move toward
			wx += arm[0] / d;
			wy += arm[1] / d;
			w += 1 / d;
		}
		if (!(w > 0)) return best;
		const next: Vec2 = [wx / w, wy / w];
		if (dist(next, at) < 1e-6) {
			if (visible(next)) best = next;
			return best;
		}
		at = next;
		if (visible(at)) best = at;
	}
	return best;
}

/** The three angles, degrees, between consecutive arms leaving `at`. */
export function meetAnglesDeg(at: Vec2, arms: readonly Vec2[]): number[] {
	const bearings = arms
		.map((arm) => (Math.atan2(arm[1] - at[1], arm[0] - at[0]) * 180) / Math.PI)
		.map((d) => ((d % 360) + 360) % 360)
		.sort((x, y) => x - y);
	const out: number[] = [];
	for (let i = 0; i < bearings.length; i++)
		out.push(
			i === bearings.length - 1 ? 360 - bearings[i] + bearings[0] : bearings[i + 1] - bearings[i]
		);
	return out;
}
