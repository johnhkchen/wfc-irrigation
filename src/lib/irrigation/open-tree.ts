/**
 * The supply tree, planned in the open and only then handed to the grid.
 *
 * The deterministic router in steiner.ts chooses a topology by fanning out
 * over a 4-connected raster, so what it calls "how far apart are these two
 * terminals?" is a rectilinear answer. Rectilinear distances make a comb: a
 * terminal measures its own tooth back to the trunk, every tooth costs what a
 * tooth costs, and no smoothing pass afterwards can turn that comb into the
 * two sweeps an installer would actually dig. The taut pass can straighten a
 * staircase; it cannot un-choose a tooth.
 *
 * So this module chooses the topology on TRUE distances — free-space Euclidean
 * meters over ground that may be dug (freespace.ts) — and the grid is asked
 * afterwards, as a validator:
 *
 * 1. **Grow.** Greedy Steiner insertion, exactly the shape of the pass it
 *    replaces, only measured with {@link freeCost}: over and over, splice in
 *    the terminal the standing tree can reach most cheaply, attaching either
 *    at a point the tree already has or by splitting a leg where the new run
 *    meets it.
 * 2. **Refine.** Delete-and-reroute, one sweep per terminal in a fixed order:
 *    pull a leaf's private run out, re-attach it against the tree the others
 *    built, and keep the result only when it is strictly shorter.
 * 3. **Relax.** Where three runs meet, slide the junction to the point that
 *    minimises the three legs together ({@link relaxJunction}) — the meet at
 *    ~120 degrees, which is what turns a comb of teeth into sweeps.
 * 4. **Rasterize.** Each continuous leg is traced back onto the routing grid
 *    as the 4-connected chain of passable cells that hugs it, and those cells
 *    become the `DripNetwork` `validateNetwork` checks. Tree, bands and
 *    diggability are enforced exactly as before; the continuous polylines ride
 *    along on `DripNetwork.routes`, and they are what materialization, the
 *    bill of materials, the installer's score and the drawing all read.
 *
 * Deterministic: no rng, no clock, fixed sweep counts, every tie broken by
 * index. Pure and framework-free. Units follow types.ts — meters, y down.
 */
import { dist, distToSegment, polylineLength } from './geometry';
import {
	EDGE_FOLLOW_FACTOR,
	TRENCH_FOLLOW_FACTOR,
	freeCost,
	freePath,
	freeAt,
	freeSpaceFor,
	relaxJunction
} from './freespace';
import type { FreeSpace } from './freespace';
import { TWIST_COST } from './grain';
import { PASS_BEARING_TOLERANCE_DEG, PASS_SETUP_COST } from './passes';
import { nearestOnLines, networkPolylines, servingCell } from './taut';
import { E, N, S, W } from './types';
import type { DripCell, DripNetwork, DripRoute, GridSpec, Vec2, Yard } from './types';
import type { PortalGate } from './portals';
import { gateAllows } from './portals';
import type { DripInput } from './wfc';

/** How many delete-and-reroute sweeps the refinement takes. Fixed, so it repeats. */
export const OPEN_REFINE_SWEEPS = 2;

/** How many refine-then-settle rounds a tree gets. Fixed, so it repeats. */
export const OPEN_SETTLE_ROUNDS = 2;

/** How far off its leg a cell may sit when a run is traced back onto the grid, in cells. */
const TRACE_CORRIDOR_CELLS = [1, 2, 4, 8] as const;

/** How far from a terminal an anchor may be nudged to find clear ground, in cells. */
const ANCHOR_REACH_CELLS = 1;

const EPS_M = 1e-9;

// Direction indices, N E S W — same order and deltas as wfc.ts (y is down).
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;
const OPP = [2, 3, 0, 1] as const;

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

// ---------------------------------------------------------------------------
// The tree in continuous space
// ---------------------------------------------------------------------------

/** One point of the continuous tree, and the run that reaches it. */
export interface OpenNode {
	at: Vec2;
	/** The node one step nearer the source; -1 at the source. */
	parent: number;
	/** The run from the parent to here, both ends included. Empty at the source. */
	path: Vec2[];
	/**
	 * What that run cost the router — its meters with the edge-following
	 * discount and the grain multiplier already in them (freespace.ts). 0 at the
	 * source. This, not {@link openTreeLengthM}, is what every pass below
	 * accepts by: a pass that GROWS the tree on one price list and KEEPS it on
	 * another would spend the greedy build's grain-aware choices back again.
	 */
	costM: number;
	/** True where this point is something the run must reach, not a junction. */
	terminal: boolean;
	/**
	 * The point this node exists to reach, where the pipe is allowed to stop
	 * SHORT of it — a sprinkler head, with `reachM` of flexible swing pipe
	 * between the two (components.ts `SWING_PIPE_MAX_M`, T-023-01). Absent
	 * everywhere else, and then `at` IS what the run had to reach.
	 */
	aim?: Vec2;
	/** How far short of {@link aim} the pipe may stop, meters. */
	reachM?: number;
}

/** A supply tree as it was planned: points, runs between them, nothing rasterized. */
export interface OpenTree {
	nodes: OpenNode[];
}

/** Every leg of the tree, parent end first, in tree order. */
export function openTreeLegs(tree: OpenTree): Vec2[][] {
	const legs: Vec2[][] = [];
	for (const node of tree.nodes) if (node.parent >= 0) legs.push(node.path);
	return legs;
}

/** What the tree lays, in true Euclidean meters. */
export function openTreeLengthM(tree: OpenTree): number {
	let total = 0;
	for (const leg of openTreeLegs(tree)) total += polylineLength(leg);
	return total;
}

/**
 * What the tree COST the router: every leg as {@link freeCost} priced it, the
 * edge-following discount and the grain multiplier included.
 *
 * The same number the greedy build chose by, so the sweeps below keep what it
 * chose. With no grain and nothing to follow this is plain meters again.
 */
export function openTreeCostM(tree: OpenTree): number {
	let total = 0;
	for (const node of tree.nodes) if (node.parent >= 0) total += node.costM;
	return total;
}

/** Every point a new run may hang off: each node, and each vertex of each leg. */
interface Attach {
	at: Vec2;
	/** The node whose leg carries it; -1 when it IS a node. */
	leg: number;
	/** Where along that leg's polyline, as a vertex index. -1 when it is a node. */
	vertex: number;
	/** The node it is, when it is one. */
	node: number;
}

function attachPoints(tree: OpenTree, target: Vec2): Attach[] {
	const out: Attach[] = [];
	for (let i = 0; i < tree.nodes.length; i++)
		out.push({ at: tree.nodes[i].at, leg: -1, vertex: -1, node: i });
	for (let i = 0; i < tree.nodes.length; i++) {
		const node = tree.nodes[i];
		if (node.parent < 0) continue;
		// The foot of the target's perpendicular onto each leg of the run — where
		// a tee would go if the new run simply cut in where it passes closest.
		for (let s = 0; s + 1 < node.path.length; s++) {
			const a = node.path[s];
			const b = node.path[s + 1];
			const abx = b[0] - a[0],
				aby = b[1] - a[1];
			const l2 = abx * abx + aby * aby;
			if (l2 < EPS_M) continue;
			const t = ((target[0] - a[0]) * abx + (target[1] - a[1]) * aby) / l2;
			if (!(t > 1e-6 && t < 1 - 1e-6)) continue;
			out.push({ at: [a[0] + abx * t, a[1] + aby * t], leg: i, vertex: s, node: -1 });
		}
		// And its own vertices, which are where the run bends round something.
		for (let s = 1; s + 1 < node.path.length; s++)
			out.push({ at: node.path[s], leg: i, vertex: s, node: -1 });
	}
	return out;
}

/**
 * The cheapest way to hang `target` off the tree, or null when nothing reaches
 * it.
 *
 * `twistM` is what a degree of BEND at the attachment costs, in meters
 * ({@link TWIST_COST}). Carrying an existing run on round a corner is a bend
 * somebody makes; teeing into the middle of one is a fitting somebody cuts, and
 * a fitting is not a bend — so only the first is charged. At zero this is the
 * plain meters-only pick that shipped before T-023-01, which is what every run
 * without a flexible tail still gets.
 *
 * It matters because the relaxation makes chaining look cheap: with a head
 * reachable from anywhere within a swing's length, extending the last leaf to
 * the next head is nearly always a meter or two under teeing off the trunk —
 * and a yard of that is a snake that wanders out and back rather than a comb.
 * Priced with the bend in it, the comb wins again, which is the answer an
 * installer would give.
 */
function bestAttach(
	fs: FreeSpace,
	tree: OpenTree,
	target: Vec2,
	twistM = 0,
	reachM = 0
): { attach: Attach; costM: number } | null {
	const candidates = attachPoints(tree, target);
	const kids = twistM > 0 ? kidsOf(tree) : null;
	// Straight-line distance is a floor on what a free-space run can cost (the
	// edge-following discount is the most any meter can be marked down by), so
	// candidates are tried nearest-first and the search stops once even a
	// perfect run from the next one could not beat what is already standing.
	const order = candidates
		.map((attach, i) => ({ attach, i, straightM: dist(attach.at, target) }))
		.sort((a, b) => a.straightM - b.straightM || a.i - b.i);
	let best: { attach: Attach; costM: number } | null = null;
	for (const { attach, straightM } of order) {
		if (best && straightM * EDGE_FOLLOW_FACTOR >= best.costM - EPS_M) break;
		const legM = freeCost(fs, attach.at, target);
		if (!Number.isFinite(legM)) continue;
		const costM = legM + (kids ? twistM * bendAt(tree, kids, attach, target, reachM) : 0);
		if (!best || costM < best.costM - EPS_M) best = { attach, costM };
	}
	return best;
}

/**
 * The point `reachM` meters back along `points` from its far end, and the
 * polyline trimmed to it. Null where the whole path is already inside the
 * reach — the run never has to be laid at all.
 *
 * This is what a relaxed terminal actually costs: the pipe stops here and the
 * flexible tail covers the rest, so trimming the tail off the planned run is
 * literally the arithmetic.
 */
function trimTail(points: readonly Vec2[], reachM: number): Vec2[] | null {
	let left = reachM;
	for (let i = points.length - 1; i > 0; i--) {
		const legM = dist(points[i - 1], points[i]);
		if (legM < left - EPS_M) {
			left -= legM;
			continue;
		}
		// The stopping point falls on this leg (or exactly on its far vertex).
		const t = legM > EPS_M ? left / legM : 0;
		const at: Vec2 = latticePoint([
			points[i][0] + (points[i - 1][0] - points[i][0]) * t,
			points[i][1] + (points[i - 1][1] - points[i][1]) * t
		]);
		const kept = points.slice(0, i).map((q) => [q[0], q[1]] as Vec2);
		if (kept.length === 0 || dist(kept[kept.length - 1], at) > EPS_M) kept.push(at);
		return kept.length >= 2 ? kept : null;
	}
	return null; // the whole run is inside the reach: nothing to lay
}

/** How close the tree's laid pipe comes to `p`, meters. */
function treeDistanceTo(tree: OpenTree, p: Vec2): number {
	let best = Infinity;
	for (const node of tree.nodes) {
		if (node.parent < 0) {
			best = Math.min(best, dist(node.at, p));
			continue;
		}
		for (let i = 1; i < node.path.length; i++)
			best = Math.min(best, distToSegment(p, node.path[i - 1], node.path[i]));
	}
	return best;
}

/**
 * How far the pipe would BEND at an attachment that the flexible tail cannot
 * take out again, degrees.
 *
 * Only where the new run carries an existing one on: a leaf whose run simply
 * continues. Anywhere else the join is a tee or a cross, which is a fitting
 * rather than a bend, and nothing bends at a fitting.
 *
 * And only the part of the bend that will still be there when the settling is
 * done. A head does not fix a point — it fixes a disk of radius `reachM` — so
 * a run out to one can be swung `asin(reachM / legM)` either way at no cost
 * and no change of pipe. That is what lets a row of heads a hand's width off a
 * line come out as one straight pull: the zigzag the greedy build would see
 * between them is entirely inside what the swing pipe absorbs, so charging for
 * it would price a corner nobody ends up making. What is left over is a real
 * corner, and it is charged.
 */
function bendAt(
	tree: OpenTree,
	kids: readonly number[][],
	attach: Attach,
	target: Vec2,
	reachM: number
): number {
	if (attach.node < 0) return 0; // a tee into the middle of a run
	const node = tree.nodes[attach.node];
	if (node.parent < 0 || kids[attach.node].length > 0) return 0;
	const path = node.path;
	if (path.length < 2) return 0;
	const raw = turnDeg(path[path.length - 2], node.at, target);
	const legM = dist(node.at, target);
	if (legM < EPS_M) return 0;
	const slackDeg = (2 * Math.asin(Math.min(1, reachM / legM)) * 180) / Math.PI;
	return Math.max(0, raw - slackDeg);
}

/** Splice `target` into the tree at `attach`, splitting a leg where it has to. */
function spliceIn(
	fs: FreeSpace,
	tree: OpenTree,
	target: Vec2,
	attach: Attach,
	reachM = 0
): boolean {
	let parent = attach.node;
	if (parent < 0) {
		// A tee into the middle of a run: cut the run at that point, and the two
		// halves become a leg down to a new junction and a leg on from it.
		const child = tree.nodes[attach.leg];
		const head = freePath(fs, tree.nodes[child.parent].at, attach.at);
		const tail = freePath(fs, attach.at, child.at);
		if (!head || !tail) return false;
		parent = tree.nodes.length;
		tree.nodes.push({
			at: attach.at,
			parent: child.parent,
			path: head.points,
			costM: head.costM,
			terminal: false
		});
		child.parent = parent;
		child.path = tail.points;
		child.costM = tail.costM;
	}
	const run = freePath(fs, tree.nodes[parent].at, target);
	if (!run) return false;
	if (reachM <= 0) {
		tree.nodes.push({ at: target, parent, path: run.points, costM: run.costM, terminal: true });
		return true;
	}
	// Relaxed: stop `reachM` short and let the swing pipe cover the rest. The
	// node still knows what it was aiming at, because every pass after this one
	// is allowed to slide it anywhere inside that disk.
	const kept = trimTail(run.points, reachM);
	if (!kept) return false; // already within reach; the caller checks that first
	const stop = kept[kept.length - 1];
	const leg = freePath(fs, tree.nodes[parent].at, stop) ?? {
		points: kept,
		lengthM: polylineLength(kept),
		costM: run.costM
	};
	tree.nodes.push({
		at: leg.points[leg.points.length - 1],
		parent,
		path: leg.points,
		costM: leg.costM,
		terminal: true,
		aim: target,
		reachM
	});
	return true;
}

/** A deep copy, so a trial re-route can be taken back whole. */
function copyTree(tree: OpenTree): OpenTree {
	return {
		nodes: tree.nodes.map((n) => ({
			at: n.at,
			parent: n.parent,
			path: n.path.map((p) => [p[0], p[1]] as Vec2),
			costM: n.costM,
			terminal: n.terminal,
			...(n.aim ? { aim: [n.aim[0], n.aim[1]] as Vec2 } : {}),
			...(n.reachM === undefined ? {} : { reachM: n.reachM })
		}))
	};
}

/** Children of every node, ascending — the tree read the other way round. */
function kidsOf(tree: OpenTree): number[][] {
	const kids: number[][] = tree.nodes.map(() => []);
	for (let i = 0; i < tree.nodes.length; i++)
		if (tree.nodes[i].parent >= 0) kids[tree.nodes[i].parent].push(i);
	return kids;
}

/**
 * Drop a leaf and tidy after it: a junction left with one run either side is
 * no longer a junction, so its two legs are re-planned as one.
 */
function dropLeaf(fs: FreeSpace, tree: OpenTree, leaf: number): boolean {
	const parent = tree.nodes[leaf].parent;
	if (parent < 0) return false;
	tree.nodes.splice(leaf, 1);
	const shift = (i: number): number => (i > leaf ? i - 1 : i);
	for (const node of tree.nodes) if (node.parent >= 0) node.parent = shift(node.parent);
	let at = shift(parent);
	const kids = kidsOf(tree);
	if (tree.nodes[at].parent >= 0 && !tree.nodes[at].terminal && kids[at].length === 1) {
		const only = kids[at][0];
		const grand = tree.nodes[at].parent;
		const joined = freePath(fs, tree.nodes[grand].at, tree.nodes[only].at);
		if (!joined) return false;
		tree.nodes[only].parent = grand;
		tree.nodes[only].path = joined.points;
		tree.nodes[only].costM = joined.costM;
		tree.nodes.splice(at, 1);
		const shift2 = (i: number): number => (i > at ? i - 1 : i);
		for (const node of tree.nodes) if (node.parent >= 0) node.parent = shift2(node.parent);
	}
	void at;
	return true;
}

/**
 * Grow the tree greedily, then sweep it, then let its junctions settle.
 *
 * `terminals` are the points the run must reach, source first. Null when one
 * of them cannot be reached across open ground at all — the caller then falls
 * back to the grid router, which is the honest answer for a terminal walled in
 * more finely than a trench is wide.
 */
export function buildOpenTree(
	fs: FreeSpace,
	source: Vec2,
	terminals: readonly Vec2[],
	reachM?: readonly number[]
): OpenTree | null {
	const tree: OpenTree = {
		nodes: [{ at: source, parent: -1, path: [], costM: 0, terminal: true }]
	};
	const reachOf = (i: number): number => Math.max(0, reachM?.[i] ?? 0);
	// A run with a flexible tail is priced with its bends in it; every other run
	// is laid on plain meters, exactly as it was. See {@link bestAttach}.
	const twistM = reachM?.some((r) => r > 0) ? TWIST_COST : 0;
	const pending = terminals
		.map((p, i) => ({ p, i, reach: reachOf(i) }))
		.filter(({ p, reach }) => dist(p, source) > Math.max(EPS_M, reach));

	while (pending.length > 0) {
		// A relaxed terminal the standing tree ALREADY passes within reach of is
		// finished: the swing pipe covers the gap, and splicing a leg out to it
		// would be buying pipe to reach somewhere the pipe already is.
		for (let k = pending.length - 1; k >= 0; k--)
			if (pending[k].reach > 0 && treeDistanceTo(tree, pending[k].p) <= pending[k].reach + EPS_M)
				pending.splice(k, 1);
		if (pending.length === 0) break;

		let pick = -1;
		let pickAttach: Attach | null = null;
		let pickCost = Infinity;
		for (let k = 0; k < pending.length; k++) {
			const found = bestAttach(fs, tree, pending[k].p, twistM, pending[k].reach);
			if (!found) continue;
			// Priced at the WHOLE run out to the head, tail and all — the reach is
			// what the pipe may stop short by, not a discount on which head is
			// nearest. Discounting it here reads every head as half a meter closer
			// than it is, and the greedy build answers by chaining head to head
			// into a snake: a little less pipe, a great deal more bending. The
			// order the terminals go in is therefore exactly the order they went
			// in before the relaxation existed; what the relaxation changes is
			// where each run STOPS.
			const costM = found.costM;
			if (costM < pickCost - EPS_M) {
				pick = k;
				pickAttach = found.attach;
				pickCost = costM;
			}
		}
		if (pick < 0 || !pickAttach) return null; // a terminal open ground never reaches
		if (!spliceIn(fs, tree, pending[pick].p, pickAttach, pending[pick].reach)) return null;
		pending.splice(pick, 1);
	}

	// Sweep and settle, twice: relaxing a junction changes what the runs off it
	// cost, which can make a re-route worth taking that was not worth taking
	// before, and re-routing moves the arms a junction is balancing between.
	// Two rounds, fixed, so the answer is the same answer every time.
	for (let round = 0; round < OPEN_SETTLE_ROUNDS; round++) {
		refineOpenTree(fs, tree);
		relaxJunctions(fs, tree);
	}
	return tree;
}

/** How many times a settled tree is checked for heads it left behind. */
export const OPEN_SWING_REPAIRS = 3;

/**
 * Give a leg back to any relaxed terminal the tree no longer passes close
 * enough to.
 *
 * The greedy build skips a head the standing tree already reaches, which is
 * right at the time and can stop being right afterwards: the sweeps re-route
 * runs, the junctions settle, and the pipe that used to pass a hand's width
 * from that head can end up a meter from it. So the tree is asked again once
 * it has stopped moving, and a head left behind is spliced in like any other
 * terminal. Returns true when something was spliced, so the caller can settle
 * the tree again around it.
 */
function reachEveryone(
	fs: FreeSpace,
	tree: OpenTree,
	terminals: readonly Vec2[],
	reachM: readonly number[]
): boolean {
	let changed = false;
	for (let k = 0; k < terminals.length; k++) {
		const reach = reachM[k];
		if (!(reach > 0)) continue;
		if (tree.nodes.some((n) => n.aim && dist(n.aim, terminals[k]) < EPS_M)) continue;
		if (treeDistanceTo(tree, terminals[k]) <= reach + EPS_M) continue;
		const found = bestAttach(fs, tree, terminals[k]);
		if (found && spliceIn(fs, tree, terminals[k], found.attach, reach)) changed = true;
	}
	return changed;
}

/**
 * Put every junction on the center of its own cell, before the relaxation
 * settles around them.
 *
 * A junction is a tee somebody glues, and the rasterizer puts both runs meeting
 * there on the center of the cell the fitting sits in, so that they meet at one
 * point rather than at two points a few centimeters apart. That move happens
 * either way; doing it here means the swing pipe is measured against the run as
 * it will really lie. A junction whose cell center is not diggable, or whose
 * legs cannot be re-laid from it, is left exactly where the planner put it.
 */
function snapJunctionsToCells(fs: FreeSpace, tree: OpenTree, grid: GridSpec): void {
	const kids = kidsOf(tree);
	for (let i = 1; i < tree.nodes.length; i++) {
		const node = tree.nodes[i];
		if (node.terminal || node.parent < 0) continue;
		const c = Math.floor((node.at[0] - grid.origin[0]) / grid.cellM);
		const r = Math.floor((node.at[1] - grid.origin[1]) / grid.cellM);
		const to = centerOf(grid, c, r);
		if (dist(to, node.at) < 1e-9 || !freeAt(fs, to)) continue;
		const legs: Array<{ node: number; path: Vec2[]; costM: number }> = [];
		const up = freePath(fs, tree.nodes[node.parent].at, to);
		if (!up) continue;
		legs.push({ node: i, path: up.points, costM: up.costM });
		let ok = true;
		for (const k of kids[i]) {
			const run = freePath(fs, to, tree.nodes[k].at);
			if (!run) {
				ok = false;
				break;
			}
			legs.push({ node: k, path: run.points, costM: run.costM });
		}
		if (!ok) continue;
		node.at = to;
		for (const leg of legs) {
			tree.nodes[leg.node].path = leg.path;
			tree.nodes[leg.node].costM = leg.costM;
		}
	}
}

/** How many settling sweeps every relaxed terminal gets. Fixed, so it repeats. */
export const OPEN_SWING_SWEEPS = 12;

/** How many directions round a disk a relaxed point is tried in. */
const SWING_DIRECTIONS = 16;

/** Which fractions of the current search step a relaxed point is tried at. */
const SWING_RADII = [0, 0.5, 1] as const;

/** How many times the search ring is halved around its own best. */
const SWING_ZOOMS = 8;

/**
 * Pull the tree taut THROUGH the disks its relaxed terminals stand in.
 *
 * A head does not fix a point on the lateral; it fixes a disk of radius
 * `SWING_PIPE_MAX_M` the lateral has to pass through, and the flexible tail
 * covers whatever is left. So a row of heads alternating a hand's width either
 * side of a line is a row of disks with one straight line running through all
 * of them — and the run an installer would pull is that line, not the zigzag
 * that touches each head in turn.
 *
 * Each relaxed point is moved, in turn and in a fixed order, to the place in
 * its own disk that costs the INSTALLER least: the meters of the legs meeting
 * there plus {@link TWIST_COST} for every degree they turn through. Meters
 * alone is the wrong judge and says so out loud — the shortest string through
 * a row of disks nicks the near edge of each one and arrives with a few
 * degrees of wander in it, which is a fitting to cut or a coil to fight
 * straight for a saving of a few centimeters of pipe. `installerScore` has
 * priced that trade since T-021-02 and this pass is quoted the same way, so
 * the run comes out straight because straight is genuinely cheaper, not
 * because straight looks tidy.
 *
 * A move is taken only when every leg off the point can still be laid over
 * diggable ground AND lays straight — where the ground makes a leg bend, the
 * planned route already knows why, and this pass has no business overruling
 * it. Deterministic: fixed sweeps, fixed candidate ring, fixed order, no rng.
 */
export function pullThroughDisks(fs: FreeSpace, tree: OpenTree): void {
	const relaxed: number[] = [];
	for (let i = 0; i < tree.nodes.length; i++) {
		const node = tree.nodes[i];
		if (node.aim && (node.reachM ?? 0) > 0 && node.parent >= 0) relaxed.push(i);
	}
	if (relaxed.length === 0) return;

	for (let sweep = 0; sweep < OPEN_SWING_SWEEPS; sweep++) {
		const kids = kidsOf(tree);
		let moved = false;
		for (const i of relaxed) {
			const node = tree.nodes[i];
			const arms = armsAround(tree, i, kids);
			const was = starCost(node.at, arms);
			const { at: best, costM: bestCost } = bestInDisk(node.at, node.aim!, node.reachM!, arms);
			if (bestCost >= was - 1e-9 || !freeAt(fs, best)) continue;
			if (relocate(fs, tree, i, kids[i], best, was - bestCost)) moved = true;
		}
		if (!moved) return;
	}
}

/** The legs meeting at a relaxed point, and what lies one step beyond each. */
interface Arms {
	/** The far end of each leg meeting here: the parent first, then the children. */
	ends: Vec2[];
	/** What lies one step past each end, where that end is a plain bend. */
	beyond: Array<Vec2 | null>;
}

/** Read the neighbourhood a relaxed point is balancing inside. */
function armsAround(tree: OpenTree, i: number, kids: readonly number[][]): Arms {
	const node = tree.nodes[i];
	const ends: Vec2[] = [];
	const beyond: Array<Vec2 | null> = [];
	const parent = tree.nodes[node.parent];
	ends.push(parent.at);
	// A turn is only a turn where the pipe bends THROUGH a point. Where the
	// neighbour is a junction the pipe is cut there anyway, so nothing bends.
	const parentKids = kids[node.parent];
	beyond.push(parent.parent >= 0 && parentKids.length === 1 ? tree.nodes[parent.parent].at : null);
	for (const k of kids[i]) {
		ends.push(tree.nodes[k].at);
		const onward = kids[k];
		beyond.push(onward.length === 1 ? tree.nodes[onward[0]].at : null);
	}
	return { ends, beyond };
}

/**
 * What the legs meeting at `q` cost the installer: their meters, plus
 * {@link TWIST_COST} for every degree of turn at `q` and at each neighbour the
 * pipe simply bends through.
 */
function starCost(q: Vec2, arms: Arms): number {
	let cost = 0;
	for (const end of arms.ends) cost += dist(q, end);
	// The turn at `q` itself: parent-in, each child out.
	for (let k = 1; k < arms.ends.length; k++)
		cost += TWIST_COST * turnDeg(arms.ends[0], q, arms.ends[k]);
	// And the turn each neighbour is left holding.
	for (let k = 0; k < arms.ends.length; k++) {
		const on = arms.beyond[k];
		if (on) cost += TWIST_COST * turnDeg(q, arms.ends[k], on);
	}
	return cost;
}

/** How far a run turns going a → b → c, degrees in [0, 180]. */
function turnDeg(a: Vec2, b: Vec2, c: Vec2): number {
	const ax = b[0] - a[0];
	const ay = b[1] - a[1];
	const bx = c[0] - b[0];
	const by = c[1] - b[1];
	const la = Math.hypot(ax, ay);
	const lb = Math.hypot(bx, by);
	if (la < EPS_M || lb < EPS_M) return 0;
	const cos = Math.min(1, Math.max(-1, (ax * bx + ay * by) / (la * lb)));
	return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * The cheapest place inside one disk, found the same way twice.
 *
 * The cost is not convex — the turn terms see to that — so the search is a
 * coarse ring narrowed round its own best, {@link SWING_ZOOMS} times, started
 * from the handful of places the answer analytically wants to be: the point
 * that takes the bend out of this node, and the points that take it out of
 * each neighbour. Every candidate is clamped back into the disk, so nothing
 * ever leaves the reach of the swing pipe.
 */
function bestInDisk(
	from: Vec2,
	aim: Vec2,
	radiusM: number,
	arms: Arms
): { at: Vec2; costM: number } {
	let at: Vec2 = [from[0], from[1]];
	let costM = starCost(at, arms);
	const consider = (q: Vec2): void => {
		const p = clampToDisk(q, aim, radiusM);
		const c = starCost(p, arms);
		if (c < costM - 1e-12) {
			at = p;
			costM = c;
		}
	};

	consider(aim);
	// Straight through this node: the point of the line between two arms.
	if (arms.ends.length === 2) consider(closestOnSegment(aim, arms.ends[0], arms.ends[1]));
	// Straight through a neighbour: carry its own heading on through it.
	for (let k = 0; k < arms.ends.length; k++) {
		const on = arms.beyond[k];
		if (on) consider(onLineThrough(on, arms.ends[k], aim));
	}

	let center: Vec2 = [at[0], at[1]];
	let step = radiusM;
	for (let zoom = 0; zoom < SWING_ZOOMS; zoom++) {
		for (const f of SWING_RADII) {
			if (f === 0) continue;
			for (let k = 0; k < SWING_DIRECTIONS; k++) {
				const a = (k * 2 * Math.PI) / SWING_DIRECTIONS;
				consider([center[0] + Math.cos(a) * step * f, center[1] + Math.sin(a) * step * f]);
			}
		}
		center = [at[0], at[1]];
		step /= 2;
	}
	return { at, costM };
}

/** The point of the infinite line through `a` and `b` nearest `p`. */
function onLineThrough(a: Vec2, b: Vec2, p: Vec2): Vec2 {
	const abx = b[0] - a[0];
	const aby = b[1] - a[1];
	const l2 = abx * abx + aby * aby;
	if (l2 < EPS_M) return [b[0], b[1]];
	const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2;
	return [a[0] + abx * t, a[1] + aby * t];
}

/**
 * The lattice every point this pass invents is snapped to, meters: **a tenth of
 * a millimeter**, which is the resolution free-space paths are remembered at
 * (freespace.ts `memoKey`, four decimals).
 *
 * Not cosmetic. That memo is keyed on the rounded coordinates, so two points a
 * hair apart share one entry — and a search that scatters candidates over a
 * disk makes such pairs by the thousand. One of them then gets the other's
 * route, and which one depends on the order the two were first asked for: a
 * second plan of the same yard in the same process reads answers the first one
 * left behind and lays different pipe. Snapping to the memo's own lattice makes
 * "the same key" mean "the same point" again, which is what keeps one input
 * one network. The move is under a tenth of a millimeter; the determinism is
 * the whole plan.
 */
const POINT_LATTICE_M = 1e-4;

/** A coordinate on the lattice {@link POINT_LATTICE_M} names. */
const onLattice = (v: number): number => Math.round(v / POINT_LATTICE_M) * POINT_LATTICE_M;

/** A point on that lattice. */
const latticePoint = (p: Vec2): Vec2 => [onLattice(p[0]), onLattice(p[1])];

/** The point of the disk `(center, radiusM)` nearest `p` — the reach, enforced. */
function clampToDisk(p: Vec2, center: Vec2, radiusM: number): Vec2 {
	const dx = p[0] - center[0];
	const dy = p[1] - center[1];
	const len = Math.hypot(dx, dy);
	const at: Vec2 =
		len <= radiusM || len < EPS_M
			? [p[0], p[1]]
			: [center[0] + (dx / len) * radiusM, center[1] + (dy / len) * radiusM];
	const snapped = latticePoint(at);
	// The snap must never push a point back out of the reach it was clamped into.
	return dist(snapped, center) <= radiusM ? snapped : at;
}

/** The point of segment `a`–`b` nearest `p`. */
function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
	const abx = b[0] - a[0];
	const aby = b[1] - a[1];
	const l2 = abx * abx + aby * aby;
	if (l2 < EPS_M) return [a[0], a[1]];
	const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2));
	return [a[0] + abx * t, a[1] + aby * t];
}

/**
 * Move node `i` to `to`, re-laying the leg into it and the legs out of it.
 * Kept only when every one of them can still be laid and the meters do not go
 * up — the same bargain `relaxJunctions` strikes.
 */
function relocate(
	fs: FreeSpace,
	tree: OpenTree,
	i: number,
	kids: readonly number[],
	to: Vec2,
	gainM: number
): boolean {
	const node = tree.nodes[i];
	const legs: Array<{ node: number; path: Vec2[]; costM: number }> = [];
	let before = polylineLength(node.path);
	let after = 0;
	const up = freePath(fs, tree.nodes[node.parent].at, to);
	if (!up) return false;
	after += up.lengthM;
	legs.push({ node: i, path: up.points, costM: up.costM });
	for (const k of kids) {
		before += polylineLength(tree.nodes[k].path);
		const run = freePath(fs, to, tree.nodes[k].at);
		if (!run) return false;
		after += run.lengthM;
		legs.push({ node: k, path: run.points, costM: run.costM });
	}
	// What the move may spend is what taking the bend out is worth and not a
	// centimeter more: `gainM` is the saving the star cost found, in meters,
	// with {@link TWIST_COST} already turning its degrees into meters. So a
	// straightening that costs less pipe than the corner it removes goes
	// through, and one that costs more does not — alignment never buys meters
	// it has not earned. It is also what keeps the price honest where the
	// ground makes a leg bend: the star cost priced that leg as a straight line,
	// and this is where the real one is weighed.
	if (after - before > gainM + 1e-9) return false;
	node.at = to;
	for (const leg of legs) {
		tree.nodes[leg.node].path = leg.path;
		tree.nodes[leg.node].costM = leg.costM;
	}
	return true;
}

/**
 * Delete-and-reroute, in place: pull each terminal's private run out and lay it
 * again against the tree the others built, keeping the new run only when it is
 * strictly cheaper on the router's own price list ({@link openTreeCostM}) —
 * the grain included, so a sweep cannot undo what the grain-aware build chose.
 * A tie keeps what was there, so two equally good routes never trade places
 * forever.
 */
export function refineOpenTree(fs: FreeSpace, tree: OpenTree): void {
	for (let sweep = 0; sweep < OPEN_REFINE_SWEEPS; sweep++) {
		let changed = false;
		// Terminals in a fixed order — by where they stand, so the sweep is the
		// same sweep twice however the greedy build happened to number them.
		const order = tree.nodes
			.map((node, i) => ({ node, i }))
			.filter(({ node }) => node.terminal && node.parent >= 0)
			.sort((a, b) => a.node.at[0] - b.node.at[0] || a.node.at[1] - b.node.at[1])
			.map(({ node }) => ({
				at: node.at,
				aim: node.aim,
				reachM: node.reachM
			}));
		for (const { at, aim, reachM } of order) {
			const leaf = tree.nodes.findIndex(
				(n) => n.terminal && n.parent >= 0 && dist(n.at, at) < EPS_M
			);
			if (leaf < 0) continue;
			const kids = kidsOf(tree);
			if (kids[leaf].length > 0) continue; // not a leaf: nothing private to pull
			const was = openTreeCostM(tree);
			const backup = copyTree(tree);
			if (!dropLeaf(fs, tree, leaf)) {
				tree.nodes = backup.nodes;
				continue;
			}
			const found = bestAttach(fs, tree, at);
			if (found && spliceIn(fs, tree, at, found.attach)) {
				// The re-laid leg still serves what the old one served: a relaxed
				// terminal re-attached at the same point is the same terminal, and
				// it has to keep saying what it is aiming at or the settling pass
				// below will not know there is a head there at all.
				const back = tree.nodes[tree.nodes.length - 1];
				if (aim) {
					back.aim = aim;
					back.reachM = reachM;
				}
				if (openTreeCostM(tree) < was - 1e-6) {
					changed = true;
					continue;
				}
			}
			tree.nodes = backup.nodes;
		}
		if (!changed) return;
	}
}

/**
 * What three runs meeting at `q` cost the installer, given the point on each
 * leg's real path adjacent to `q`: the legs' meters, plus {@link TWIST_COST}
 * on the bend the STRAIGHTEST continuation through `q` still has to make, plus
 * one {@link PASS_SETUP_COST} when no continuation is straight enough to stay
 * a single pull ({@link PASS_BEARING_TOLERANCE_DEG}, passes.ts).
 *
 * The pairing charged is the best one: whichever two arms read as the run
 * carrying on, the third is the branch, and a branch is a fitting rather than
 * a bend — nothing bends at a fitting (T-023-01). What the trunk turns through
 * the fitting IS a bend, and where it turns past what a string line tolerates
 * the trunk is two setups instead of one, which is the honeycomb's real bill.
 */
function junctionCost(q: Vec2, metersM: number, adj: readonly Vec2[]): number {
	let through = 180;
	for (let a = 0; a < adj.length; a++)
		for (let b = a + 1; b < adj.length; b++)
			through = Math.min(through, turnDeg(adj[a], q, adj[b]));
	const setup = through > PASS_BEARING_TOLERANCE_DEG ? PASS_SETUP_COST : 0;
	return metersM + TWIST_COST * through + setup;
}

/**
 * Let every three-way junction settle where its arms want it — priced the way
 * the person digging it would price it.
 *
 * Weiszfeld's Fermat point is still on the ballot: it is the statement about
 * least meters, and where the arms are long enough it wins on the honest bill.
 * But it is no longer the only candidate, because meters were never the whole
 * bill: three legs meeting at 120 degrees is a junction where NO run carries
 * straight on — every arm is its own setup, and the trunk bends through the
 * fitting. So each junction also tries the three TEE points — the foot of each
 * arm dropped onto the straight line between the other two, where the run
 * carries dead straight through and the third arm tees off — and the winner is
 * the candidate with the least meters + twist + setup ({@link junctionCost}).
 * A field of such junctions was the honeycomb; priced whole, a trunk somebody
 * can sight down a string line usually is the bargain, and where it is not
 * (arms long enough that the Fermat saving out-buys a setup) the sweep still
 * says so.
 *
 * A junction is moved only when all three legs can still be laid from the new
 * point and the whole bill goes strictly down — a tie keeps what stands, so
 * the settle is the same settle every time.
 */
export function relaxJunctions(fs: FreeSpace, tree: OpenTree): void {
	const kids = kidsOf(tree);
	for (let i = 0; i < tree.nodes.length; i++) {
		const node = tree.nodes[i];
		if (node.terminal) continue;
		const arms: number[] = [...kids[i]];
		const parent = node.parent;
		if (arms.length + (parent >= 0 ? 1 : 0) !== 3) continue;
		const armPoints = [
			...(parent >= 0 ? [tree.nodes[parent].at] : []),
			...arms.map((k) => tree.nodes[k].at)
		];

		// The standing bill: real paths, and the point each leg holds next to the
		// junction — legs that bend round something turn where the ground says.
		const standingAdj: Vec2[] = [];
		let standingM = 0;
		if (parent >= 0) {
			standingM += polylineLength(node.path);
			standingAdj.push(node.path.length >= 2 ? node.path[node.path.length - 2] : node.at);
		}
		for (const k of arms) {
			const kid = tree.nodes[k];
			standingM += polylineLength(kid.path);
			standingAdj.push(kid.path.length >= 2 ? kid.path[1] : kid.at);
		}
		let bestCost = junctionCost(node.at, standingM, standingAdj);
		let bestLegs: Array<{ node: number; path: Vec2[]; costM: number }> | null = null;
		let bestAt: Vec2 | null = null;

		// Candidates in a fixed order: the three tee points, then the Fermat point.
		const candidates: Vec2[] = [];
		for (let third = 0; third < armPoints.length; third++) {
			const others = armPoints.filter((_, k) => k !== third);
			const q = latticePoint(closestOnSegment(armPoints[third], others[0], others[1]));
			if (armPoints.every((arm) => dist(q, arm) > 1e-6)) candidates.push(q);
		}
		candidates.push(latticePoint(relaxJunction(fs, armPoints, node.at)));

		for (const moved of candidates) {
			if (dist(moved, node.at) < 1e-6 || !freeAt(fs, moved)) continue;
			// Straight lines floor the real legs, and the twist and setup are never
			// negative — so a candidate whose bare star already costs the standing
			// bill is not worth laying paths for.
			let floorM = 0;
			for (const arm of armPoints) floorM += dist(moved, arm);
			if (floorM >= bestCost - 1e-9) continue;
			const legs: Array<{ node: number; path: Vec2[]; costM: number }> = [];
			const adj: Vec2[] = [];
			let ok = true;
			let after = 0;
			if (parent >= 0) {
				const run = freePath(fs, tree.nodes[parent].at, moved);
				if (!run) ok = false;
				else {
					after += run.lengthM;
					legs.push({ node: i, path: run.points, costM: run.costM });
					adj.push(run.points.length >= 2 ? run.points[run.points.length - 2] : moved);
				}
			}
			for (const k of arms) {
				const run = ok ? freePath(fs, moved, tree.nodes[k].at) : null;
				if (!run) {
					ok = false;
					break;
				}
				after += run.lengthM;
				legs.push({ node: k, path: run.points, costM: run.costM });
				adj.push(run.points.length >= 2 ? run.points[1] : tree.nodes[k].at);
			}
			if (!ok) continue;
			const cost = junctionCost(moved, after, adj);
			if (cost < bestCost - 1e-9) {
				bestCost = cost;
				bestLegs = legs;
				bestAt = moved;
			}
		}
		if (!bestLegs || !bestAt) continue;
		tree.nodes[i].at = bestAt;
		for (const leg of bestLegs) {
			tree.nodes[leg.node].path = leg.path;
			tree.nodes[leg.node].costM = leg.costM;
		}
	}
}

// ---------------------------------------------------------------------------
// Back onto the grid: the raster is the validator, not the router
// ---------------------------------------------------------------------------

const cellKey = (col: number, row: number): string => `${col},${row}`;

/** The cell a point falls in. */
function cellAt(grid: GridSpec, p: Vec2): { col: number; row: number } {
	return {
		col: Math.floor((p[0] - grid.origin[0]) / grid.cellM),
		row: Math.floor((p[1] - grid.origin[1]) / grid.cellM)
	};
}

const centerOf = (grid: GridSpec, col: number, row: number): Vec2 => [
	grid.origin[0] + (col + 0.5) * grid.cellM,
	grid.origin[1] + (row + 0.5) * grid.cellM
];

/** Distance from a point to the nearest point of a polyline. */
function distToPolyline(p: Vec2, line: readonly Vec2[]): number {
	if (line.length === 1) return dist(p, line[0]);
	let best = Infinity;
	for (let i = 1; i < line.length; i++) {
		const d = distToSegment(p, line[i - 1], line[i]);
		if (d < best) best = d;
	}
	return best;
}

/**
 * The 4-connected chain of passable cells that hugs one continuous leg.
 *
 * Dijkstra from the leg's first cell to its last over cells the mask allows
 * and that sit within `corridorM` of the leg, priced a cell a step plus how
 * far off the leg that cell sits — so of the chains that are equally short,
 * the one that tracks the planned run wins. Null when no chain fits, and the
 * caller widens the corridor and asks again.
 */
function traceLeg(
	line: readonly Vec2[],
	grid: GridSpec,
	passable: Uint8Array,
	corridorM: number,
	gate: PortalGate | null
): number[] | null {
	const { cols, rows } = grid;
	const n = cols * rows;
	const start = cellAt(grid, line[0]);
	const goal = cellAt(grid, line[line.length - 1]);
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;
	if (!inGrid(start.col, start.row) || !inGrid(goal.col, goal.row)) return null;
	const startI = start.row * cols + start.col;
	const goalI = goal.row * cols + goal.col;
	if (!passable[startI] || !passable[goalI]) return null;
	if (startI === goalI) return [startI];

	const off = new Float64Array(n).fill(Infinity);
	const allowed = (i: number): boolean => {
		if (!passable[i]) return false;
		if (off[i] === Infinity)
			off[i] = distToPolyline(centerOf(grid, i % cols, (i / cols) | 0), line);
		return off[i] <= corridorM;
	};
	const cost = new Float64Array(n).fill(Infinity);
	const from = new Int32Array(n).fill(-1);
	const done = new Uint8Array(n);
	cost[startI] = 0;
	// The frontier stays small (a corridor a few cells wide), so a linear scan
	// settles it in index order — which is what makes every tie reproducible.
	const live = new Set<number>([startI]);
	while (live.size > 0) {
		let best = -1;
		for (const i of live) if (best < 0 || cost[i] < cost[best] - EPS_M) best = i;
		live.delete(best);
		if (done[best]) continue;
		done[best] = 1;
		if (best === goalI) break;
		const c = best % cols,
			r = (best / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (!inGrid(nc, nr)) continue;
			const j = nr * cols + nc;
			if (done[j] || !allowed(j)) continue;
			// One way in (portals.ts): the plan was made in the open, where a zone's
			// edge is not a thing, so the RASTER is where the rule is kept — a step
			// across the edge of the ground this run waters is taken at that area's
			// portal and nowhere else, exactly as the grid router takes it.
			if (gate && !gateAllows(gate, best, j)) continue;
			const step = 1 + off[j] / grid.cellM;
			if (cost[best] + step < cost[j] - EPS_M) {
				cost[j] = cost[best] + step;
				from[j] = best;
				live.add(j);
			}
		}
	}
	if (!done[goalI]) return null;
	const path: number[] = [];
	for (let i = goalI; i >= 0; i = from[i]) {
		path.push(i);
		if (i === startI) break;
	}
	if (path[path.length - 1] !== startI) return null;
	path.reverse();
	return path;
}

/**
 * {@link traceLeg}, widening the corridor until the chain fits.
 *
 * Exported because it is the T-019-01 mechanism itself — plan the run in
 * continuous space, then ask the raster to carry it — and the curved bed rows
 * in strips.ts are planned the same way and validated by the same grid.
 */
export function traceLegWidening(
	line: readonly Vec2[],
	grid: GridSpec,
	passable: Uint8Array,
	gate: PortalGate | null
): number[] | null {
	for (const cells of TRACE_CORRIDOR_CELLS) {
		const path = traceLeg(line, grid, passable, cells * grid.cellM, gate);
		if (path) return path;
	}
	return null;
}

// ---------------------------------------------------------------------------
// routeOpen: one supply run, planned in the open and validated on the grid
// ---------------------------------------------------------------------------

/** What {@link routeOpen} needs beyond the input itself. */
export interface OpenRouteOptions {
	/** The yard, for `isDiggable` and the plot boundaries a run may follow. */
	yard: Yard;
	/** The deepest band this run may reach — the caller's `bandCeiling`. */
	maxBands: number;
	/**
	 * Where this run may cross onto the ground its zone waters (portals.ts).
	 * The open plan cannot read a portal — a zone's edge is a raster fact — so
	 * the rule is kept where the raster is, when the traced run is laid.
	 */
	gate?: PortalGate | null;
	/**
	 * The trenches this yard has ALREADY OPENED, as they were laid
	 * (`OpenGround.lines`, trenches.ts). They come into the free space as
	 * corridors — a node a meter along each one, a step between consecutive
	 * nodes priced at {@link TRENCH_FOLLOW_FACTOR} of its meters — exactly the
	 * way a plot boundary's offset curve already does (T-026-03).
	 *
	 * The grid router has known this since T-011-03 (`DripInput.openGround`)
	 * and the open planner did not, which is how every station after the first
	 * came to ship as a grid comb that happened to be cheap. Sharing is real;
	 * it should decide WHICH corridor a sweep takes, not buy a staircase.
	 *
	 * Absent or empty leaves this exactly the router that shipped before it.
	 */
	trenchLines?: readonly (readonly Vec2[])[];
}

/**
 * Fold every relaxed terminal that the run simply passes THROUGH back into the
 * run, so a trunk serving a row of heads is one leg rather than one leg per
 * head.
 *
 * A relaxed terminal with exactly one child is not a place the pipe stops: the
 * lateral carries straight on and the head is reached sideways by its swing
 * pipe. Keeping it as a node would cut the run into legs there — and every leg
 * end is put back on a cell center when the run is rasterized, which would
 * quantise a straight pull into a stair. The geometry is untouched: the two
 * paths are joined at the point they already share.
 *
 * The same goes for a JUNCTION left holding one run either side — debris from
 * a splice whose branch was later re-routed away. It is not a fitting anybody
 * cuts, but left as a node it splits what ships as ONE cell-run into several
 * planned legs, and `plannedRun` (taut.ts) then cannot match the run to any of
 * them: the run falls back to its corridor, and the corridor invents stairs
 * the planned line never had. Folded, the legs and the cell-runs say the same
 * pipe again.
 *
 * Leaves stay: a leg has to end somewhere, and the last head on a run is where
 * it ends. Terminals stay too — a head is a place the run answers for, folded
 * or not.
 */
function collapseRelaxedPassThrough(tree: OpenTree): void {
	for (;;) {
		const kids = kidsOf(tree);
		let fold = -1;
		for (let i = 1; i < tree.nodes.length; i++) {
			const node = tree.nodes[i];
			const passThrough = (node.reachM ?? 0) > 0 || !node.terminal;
			if (!passThrough || node.parent < 0) continue;
			if (kids[i].length !== 1) continue;
			fold = i;
			break;
		}
		if (fold < 0) return;
		const only = kids[fold][0];
		const node = tree.nodes[fold];
		const child = tree.nodes[only];
		child.parent = node.parent;
		child.path = joinPaths(node.path, child.path);
		child.costM = node.costM + child.costM;
		tree.nodes.splice(fold, 1);
		const shift = (i: number): number => (i > fold ? i - 1 : i);
		for (const n of tree.nodes) if (n.parent >= 0) n.parent = shift(n.parent);
	}
}

/** Two runs meeting end to end, as one polyline with the shared point once. */
function joinPaths(head: readonly Vec2[], tail: readonly Vec2[]): Vec2[] {
	const out = head.map((p) => [p[0], p[1]] as Vec2);
	for (let i = 0; i < tail.length; i++) {
		const p = tail[i];
		if (out.length > 0 && dist(out[out.length - 1], p) < EPS_M) continue;
		out.push([p[0], p[1]]);
	}
	return dropCollinear(out);
}

/**
 * How far a vertex may sit off the line through its neighbours and still be
 * the same pull, meters: **one centimeter**.
 *
 * Not a rounding fudge — a statement about pipe. Nineteen-millimeter poly comes
 * off a coil and is pulled straight by hand down a trench; a centimeter of sag
 * over meters of run is inside what the pipe does on its own, and calling it a
 * corner would have the parts list counting bends nobody makes and the drawing
 * putting a kink where the eye sees a straight line.
 */
export const STRAIGHT_ENOUGH_M = 0.01;

/**
 * The same polyline with the vertices that turn through nothing taken out — a
 * straight pull said once rather than as the several legs it was planned in.
 */
function dropCollinear(points: readonly Vec2[]): Vec2[] {
	if (points.length < 3) return points.map((p) => [p[0], p[1]] as Vec2);
	const out: Vec2[] = [[points[0][0], points[0][1]]];
	let a = 0;
	while (a < points.length - 1) {
		// The farthest vertex this one can be joined straight to without any
		// vertex between them leaving {@link STRAIGHT_ENOUGH_M} of the line. The
		// bound is against the line that SHIPS, not against a neighbour, so the
		// simplified run is never further than that from the planned one however
		// many vertices come out.
		let far = a + 1;
		for (let j = a + 2; j < points.length; j++) {
			let worst = 0;
			for (let k = a + 1; k < j; k++)
				worst = Math.max(worst, distToSegment(points[k], points[a], points[j]));
			if (worst > STRAIGHT_ENOUGH_M) break;
			far = j;
		}
		out.push([points[far][0], points[far][1]]);
		a = far;
	}
	return out;
}

/**
 * A point a run may actually start or finish at: the terminal itself where a
 * trench fits there, else the nearest clear ground within a cell of it.
 *
 * A tree well's own center can sit closer to the trunk ring than half a trench
 * — that is what a tree well IS — and refusing the whole yard over the last
 * twenty centimeters into the plant would be the wrong answer. The cell the
 * validator checks is unchanged either way.
 */
export function anchorFor(fs: FreeSpace, p: Vec2, cellM: number): Vec2 | null {
	if (freeAt(fs, p)) return p;
	const step = cellM / 4;
	for (let ring = 1; ring <= ANCHOR_REACH_CELLS * 4; ring++) {
		for (let k = 0; k < 8; k++) {
			const a = (k * Math.PI) / 4;
			const q: Vec2 = [p[0] + Math.cos(a) * ring * step, p[1] + Math.sin(a) * ring * step];
			if (freeAt(fs, q)) return q;
		}
	}
	return null;
}

/**
 * Lay one supply run by planning it in the open and validating it on the grid.
 *
 * Null wherever the open plan cannot be honoured — a terminal no trench
 * reaches, a leg no chain of passable cells can follow, a tree deeper than the
 * band ceiling. The caller falls back to the grid router, which is what shipped
 * before this existed and still answers every one of those cases.
 */
export function routeOpen(input: DripInput, opts: OpenRouteOptions): DripNetwork | null {
	const { grid, passable } = input;
	const { cols, rows, cellM } = grid;
	if (input.emitters.length === 0) return null;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;
	if (!inGrid(input.source.col, input.source.row)) return null;
	const srcI = input.source.row * cols + input.source.col;
	if (!passable[srcI]) return null;

	const fs = freeSpaceFor(opts.yard, {
		cellM,
		// A low-pressure run crosses hard standing on grade (keep-out.ts
		// `isLayable`), and its free space has to read the ground the same way
		// its mask does or the two would refuse each other's routes.
		...(input.surfaceCross === true ? { surfaceCross: true } : {}),
		// The grain multiplier rides on the input, so a control run and the
		// shipped run cut two free spaces rather than sharing one (T-021-02).
		...(input.grainWeight === undefined ? {} : { grainWeight: input.grainWeight }),
		// And the trees, the same way: a run that pays the tree-risk multiplier
		// (T-023-02) is planned on a space that prices the ground round a trunk
		// dearer, and every run that does not is planned on the space that
		// shipped before it — which is every drip run, and every control.
		...(input.risk === undefined ? {} : { riskFactor: input.risk.factor }),
		// The ground the yard has already opened (T-026-03). A run planned with
		// trenches in hand is planned on its own space — the corridors are part
		// of what makes two spaces different — and a caller that hands none over
		// gets the space that shipped before this existed, cache entry and all.
		...(opts.trenchLines && opts.trenchLines.length > 0 ? { trenchLines: opts.trenchLines } : {})
	});
	const sourceAt = centerOf(grid, input.source.col, input.source.row);
	const sourceAnchor = anchorFor(fs, sourceAt, cellM);
	if (!sourceAnchor) return null;

	// Terminals in cell order, so one input is one tree however the caller
	// happened to list its emitters.
	const emitters = [...input.emitters].sort(
		(a, b) => a.row * cols + a.col - (b.row * cols + b.col)
	);
	const anchors: Vec2[] = [];
	const reaches: number[] = [];
	const trueAt = new Map<string, Vec2>();
	for (const e of emitters) {
		if (!inGrid(e.col, e.row)) return null;
		if (!passable[e.row * cols + e.col]) return null;
		const at = centerOf(grid, e.col, e.row);
		// A RELAXED terminal (T-023-01) is aimed at where the device really
		// stands, not at the middle of the cell it happens to fall in, and the
		// run may stop `reachM` short of it. A head standing on ground nobody
		// may dig has no free point to aim at, so it falls back to its cell and
		// is plumbed to exactly as it was before — the honest answer, and the
		// one the notes in laterals.ts already explain.
		const relaxed = (e.reachM ?? 0) > 0 && e.at !== undefined && freeAt(fs, e.at);
		if (relaxed) {
			anchors.push([e.at![0], e.at![1]]);
			// A centimeter is kept in hand, because a centimeter is exactly what
			// the run allows itself to be straightened by ({@link
			// STRAIGHT_ENOUGH_M}). Planning right up to the ceiling and then
			// tidying the line would put a head a hair out of reach and throw the
			// whole open plan away for it.
			reaches.push(Math.max(0, e.reachM! - STRAIGHT_ENOUGH_M));
			continue;
		}
		const anchor = anchorFor(fs, at, cellM);
		if (!anchor) return null;
		anchors.push(anchor);
		reaches.push(0);
		trueAt.set(`${anchor[0]},${anchor[1]}`, at);
	}
	trueAt.set(`${sourceAnchor[0]},${sourceAnchor[1]}`, sourceAt);

	const tree = buildOpenTree(fs, sourceAnchor, anchors, reaches);
	if (!tree) return null;
	if (reaches.some((r) => r > 0)) {
		// The junctions first, because a junction is where two runs are joined
		// and a joint has to land on ONE point — the center of the cell its
		// fitting sits in, which is what the rasterizer below would move it to
		// anyway. Doing it now rather than afterwards is the whole difference
		// between a relaxation that settles against the geometry that ships and
		// one that settles against a plan and then has it moved underneath it.
		snapJunctionsToCells(fs, tree, grid);
		// And then the last eighteen inches: every relaxed terminal slides inside
		// its own disk until the run through them is pulled taut — and any head
		// the settling left out of reach gets its own leg back, because a head
		// the greedy build never had to run pipe to is a head the pipe used to
		// pass close to and might not any more.
		for (let round = 0; round < OPEN_SWING_REPAIRS; round++) {
			pullThroughDisks(fs, tree);
			if (!reachEveryone(fs, tree, anchors, reaches)) break;
		}
	}
	// A head part-way along a run is not a place the pipe stops — the trunk
	// carries straight past it and the swing pipe reaches out. So the node is
	// folded back into the run it sits on, which is what lets one straight leg
	// serve a whole row of them instead of one short leg per head.
	collapseRelaxedPassThrough(tree);

	return emitOpenTree(tree, input, opts, trueAt, (deepest, cellCount, tautM) => [
		`routed in the open: ${emitters.length} terminals joined on free-space Euclidean ` +
			`distances, ${cellCount} pipe cells, ${tautM.toFixed(2)} m laid, deepest band ` +
			`${deepest}/${input.maxBands}`,
		`a meter alongside a plot boundary is priced at ${EDGE_FOLLOW_FACTOR.toFixed(2)} of a ` +
			`meter through open ground, so the run follows a bed or a path edge where one is ` +
			`going its way`,
		...(opts.trenchLines && opts.trenchLines.length > 0
			? [
					`${opts.trenchLines.length} runs are already in the ground here, and a meter ` +
						`along one of them is priced at ${TRENCH_FOLLOW_FACTOR.toFixed(2)} of a fresh ` +
						`meter — the tubing without the digging, which is what a shared trench really ` +
						`costs`
				]
			: []),
		'three-way junctions relaxed toward the angle-balanced meet, so runs sweep together ' +
			'rather than combing into a trunk',
		'the grid is the validator here, not the router: the cells carry the tree, the bands ' +
			'and the diggability, and the polylines are what gets built',
		'deterministic: no rng, no sampling, no restarts — one input, one network'
	]);
}

/**
 * What a rasterized tree says about itself, given the numbers only the raster
 * knows: how deep the deepest run got, how many pipe cells it took, and the
 * meters it really lays.
 *
 * A callback rather than a list, because the two routers that share
 * {@link emitOpenTree} — the free-space Steiner tree here and the constructed
 * trident in trident.ts — have different things to say about a shape, and
 * neither should have to rebuild the network to say them.
 */
export type OpenNotes = (deepest: number, cellCount: number, tautM: number) => string[];

/**
 * Hand a tree PLANNED IN THE OPEN to the grid: trace every leg onto the raster,
 * hang the cells off the tree, and emit the `DripNetwork` `validateNetwork`
 * reads.
 *
 * This is step 4 of the module's own summary, and it is exported from the
 * middle of {@link routeOpen} for one reason: the trident (trident.ts) plans
 * its shape in exactly the same continuous space and has exactly the same
 * question to ask of the raster afterwards. Forking it would give this project
 * two rasterizers whose bands, fittings and swing measurements could drift
 * apart — and the whole point of the free-space mechanism is that the grid is
 * the one validator.
 *
 * `trueAt` maps an anchor point back to the point it stands for — a source or
 * a terminal nudged clear of an edge is planned from the clear point and drawn
 * to the real one.
 *
 * Null on every refusal the trace makes: a leg the raster cannot carry, a run
 * past `maxBands`, a parent that is not a neighbour, a relaxed head the laid
 * pipe never comes within reach of.
 */
export function emitOpenTree(
	tree: OpenTree,
	input: DripInput,
	opts: OpenRouteOptions,
	trueAt: ReadonlyMap<string, Vec2>,
	notes: OpenNotes
): DripNetwork | null {
	const { grid, passable } = input;
	const { cols, rows, cellM } = grid;
	void cellM;
	const srcI = input.source.row * cols + input.source.col;
	// -- Every leg, parent end first, with each end put back on its cell center.
	const legs: Vec2[][] = [];
	/** True where the leg ENDS at a relaxed terminal — a head reached by swing pipe. */
	const relaxedEnd: boolean[] = [];
	const order: number[] = [];
	const kids = kidsOf(tree);
	const walk = [0];
	while (walk.length > 0) {
		const i = walk.shift()!;
		for (const k of kids[i]) {
			order.push(k);
			walk.push(k);
		}
	}
	for (const i of order) {
		const node = tree.nodes[i];
		const points = node.path.map((p) => [p[0], p[1]] as Vec2);
		if (points.length < 2) return null;
		const head = trueAt.get(`${points[0][0]},${points[0][1]}`);
		const tail = trueAt.get(`${points[points.length - 1][0]},${points[points.length - 1][1]}`);
		if (head) points[0] = head;
		if (tail) points[points.length - 1] = tail;
		legs.push(points);
		relaxedEnd.push((node.reachM ?? 0) > 0 && kids[i].length === 0);
	}

	// -- Trace each leg back onto the raster and hang the cells off the tree.
	const band = new Int32Array(cols * rows).fill(-1);
	const parent = new Int32Array(cols * rows).fill(-1);
	const inTree = new Uint8Array(cols * rows);
	inTree[srcI] = 1;
	band[srcI] = 0;
	const routes: DripRoute[] = [];
	for (let legIndex = 0; legIndex < legs.length; legIndex++) {
		const leg = legs[legIndex];
		const chain = traceLegWidening(leg, grid, passable, opts.gate ?? null);
		if (!chain || !inTree[chain[0]]) return null;
		let prev = chain[0];
		for (let k = 1; k < chain.length; k++) {
			const i = chain[k];
			if (inTree[i]) {
				prev = i;
				continue;
			}
			inTree[i] = 1;
			parent[i] = prev;
			band[i] = band[prev] + 1;
			if (band[i] > opts.maxBands) return null;
			prev = i;
		}
		const from = chain[0];
		const to = chain[chain.length - 1];
		const fromCell = { col: from % cols, row: (from / cols) | 0 };
		const toCell = { col: to % cols, row: (to / cols) | 0 };
		// A junction lands wherever the relaxation left it, which is somewhere
		// inside a cell rather than on its center. The pipe graph downstream is
		// joined END TO END — a run starts where the last one stopped — so both
		// ends are put on the cell center the fitting will actually sit in, and
		// two runs meeting at one tee meet at one point.
		//
		// A leg that ENDS at a relaxed terminal is the exception: nothing joins
		// it there — the pipe simply stops and the swing pipe carries on — so
		// snapping that end to a cell center would move the take-off up to half
		// a cell for no fitting's sake, and spend the swing's own budget doing it.
		const points = [...leg];
		points[0] = centerOf(grid, fromCell.col, fromCell.row);
		if (!relaxedEnd[legIndex]) points[points.length - 1] = centerOf(grid, toCell.col, toCell.row);
		routes.push({ from: fromCell, to: toCell, points });
	}

	// -- The network the validator reads.
	const conn = new Uint8Array(cols * rows);
	for (let i = 0; i < conn.length; i++) {
		if (!inTree[i]) continue;
		const p = parent[i];
		if (p < 0) continue;
		const pc = p % cols,
			pr = (p / cols) | 0;
		let joined = false;
		for (let d = 0; d < 4; d++) {
			if ((pr + DR[d]) * cols + (pc + DC[d]) !== i) continue;
			conn[p] |= DIR_BITS[d];
			conn[i] |= DIR_BITS[OPP[d]];
			joined = true;
			break;
		}
		if (!joined) return null; // a parent that is not a neighbour is not a tree
	}

	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0,
		deepest = 0;
	for (let i = 0; i < conn.length; i++) {
		if (!inTree[i]) continue;
		const mask = conn[i];
		if (mask === 0) return null; // a cell with nothing joined to it is not pipe
		const deg = popc4(mask);
		bits += deg;
		if (deg === 2 && mask !== (N | S) && mask !== (E | W)) elbows++;
		else if (deg === 3) tees++;
		else if (deg === 4) crosses++;
		if (band[i] > deepest) deepest = band[i];
		cells.push({
			col: i % cols,
			row: (i / cols) | 0,
			connections: mask,
			band: band[i],
			emitter: false
		});
	}
	if (cells.length < 2) return null;

	const tautM = routes.reduce((sum, route) => sum + polylineLength(route.points), 0);

	const tubingM = (bits / 2) * cellM;

	// -- Which cell serves which terminal, measured on the polylines the REST OF
	//    THE PLAN reads (taut.ts `networkPolylines`) rather than on the route
	//    legs as this function happens to hold them. They are the same lines
	//    wherever a leg matches a run, and where they are not, this is the one
	//    that ships — so the cell the validator checks, the swing somebody cuts
	//    and the pipe on the drawing can never be three different answers.
	//
	//    A relaxed terminal is served by whichever cell of that pipe passes
	//    closest to the device. Out of reach means the plan cannot honour the
	//    relaxation here, and the grid router — which plumbs to every cell —
	//    lays this run instead.
	const probe: DripNetwork = {
		zoneId: input.zoneId,
		grid,
		source: { col: input.source.col, row: input.source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		tautM,
		routes,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: []
	};
	const laid = networkPolylines(probe, opts.yard);
	const byIdx = new Map<number, DripCell>();
	for (const cell of cells) byIdx.set(cell.row * cols + cell.col, cell);
	for (const e of input.emitters) {
		const relaxM = e.reachM ?? 0;
		let served = byIdx.get(e.row * cols + e.col) ?? null;
		if (relaxM > 0 && e.at) {
			const near = nearestOnLines(laid, e.at);
			if (!near || near.distM > relaxM + 1e-6) return null;
			served = servingCell(probe, near.at);
		}
		if (!served) return null; // a terminal the trace never reached
		served.emitter = true;
		// Two heads served off one cell is one tee with two risers, so the cell
		// carries what both of them draw.
		if (e.lph !== undefined && e.lph !== input.emitterLph)
			served.emitterLph = (served.emitterLph ?? 0) + e.lph;
	}

	return {
		zoneId: input.zoneId,
		grid,
		source: { col: input.source.col, row: input.source.row },
		cells,
		emitterLph: input.emitterLph,
		tubingM,
		tautM,
		routes,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: notes(deepest, cells.length, tautM)
	};
}
