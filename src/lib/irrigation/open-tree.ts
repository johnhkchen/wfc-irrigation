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
	freeCost,
	freePath,
	freeAt,
	freeSpaceFor,
	relaxJunction
} from './freespace';
import type { FreeSpace } from './freespace';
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

/** The cheapest way to hang `target` off the tree, or null when nothing reaches it. */
function bestAttach(
	fs: FreeSpace,
	tree: OpenTree,
	target: Vec2
): { attach: Attach; costM: number } | null {
	const candidates = attachPoints(tree, target);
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
		const costM = freeCost(fs, attach.at, target);
		if (!Number.isFinite(costM)) continue;
		if (!best || costM < best.costM - EPS_M) best = { attach, costM };
	}
	return best;
}

/** Splice `target` into the tree at `attach`, splitting a leg where it has to. */
function spliceIn(fs: FreeSpace, tree: OpenTree, target: Vec2, attach: Attach): boolean {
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
	tree.nodes.push({ at: target, parent, path: run.points, costM: run.costM, terminal: true });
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
			terminal: n.terminal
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
	terminals: readonly Vec2[]
): OpenTree | null {
	const tree: OpenTree = {
		nodes: [{ at: source, parent: -1, path: [], costM: 0, terminal: true }]
	};
	const pending = terminals.map((p, i) => ({ p, i })).filter(({ p }) => dist(p, source) > EPS_M);

	while (pending.length > 0) {
		let pick = -1;
		let pickAttach: Attach | null = null;
		let pickCost = Infinity;
		for (let k = 0; k < pending.length; k++) {
			const found = bestAttach(fs, tree, pending[k].p);
			if (!found) continue;
			if (found.costM < pickCost - EPS_M) {
				pick = k;
				pickAttach = found.attach;
				pickCost = found.costM;
			}
		}
		if (pick < 0 || !pickAttach) return null; // a terminal open ground never reaches
		if (!spliceIn(fs, tree, pending[pick].p, pickAttach)) return null;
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
			.map(({ node }) => node.at);
		for (const at of order) {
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
 * Let every three-way junction settle where its arms want it.
 *
 * A junction is moved only when all three legs can still be laid from the new
 * point and the three together are no longer than they were — so the pass can
 * open a comb out into sweeps and can never spend meters doing it.
 *
 * Judged on METERS and not on the grain-quoted cost the sweeps above use, on
 * purpose. Weiszfeld is solving for the Fermat point, which is a statement
 * about lengths; on open ground its three arms meet at 120 degrees and no
 * pair of them can be on-grain, so quoting the move with the grain on it would
 * refuse the relaxation and leave a squarer junction laying more pipe. Where
 * three runs meet, meters is the honest judge (T-019-01).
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
		const moved = relaxJunction(fs, armPoints, node.at);
		if (dist(moved, node.at) < 1e-6) continue;
		const legs: Array<{ node: number; path: Vec2[]; costM: number }> = [];
		let ok = true;
		let after = 0;
		let before = 0;
		if (parent >= 0) {
			before += polylineLength(node.path);
			const run = freePath(fs, tree.nodes[parent].at, moved);
			if (!run) ok = false;
			else {
				after += run.lengthM;
				legs.push({ node: i, path: run.points, costM: run.costM });
			}
		}
		for (const k of arms) {
			before += polylineLength(tree.nodes[k].path);
			const run = ok ? freePath(fs, moved, tree.nodes[k].at) : null;
			if (!run) ok = false;
			else {
				after += run.lengthM;
				legs.push({ node: k, path: run.points, costM: run.costM });
			}
		}
		if (!ok || after > before + 1e-9) continue;
		tree.nodes[i].at = moved;
		for (const leg of legs) {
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
function anchorFor(fs: FreeSpace, p: Vec2, cellM: number): Vec2 | null {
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
		// The grain multiplier rides on the input, so a control run and the
		// shipped run cut two free spaces rather than sharing one (T-021-02).
		...(input.grainWeight === undefined ? {} : { grainWeight: input.grainWeight })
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
	const trueAt = new Map<string, Vec2>();
	for (const e of emitters) {
		if (!inGrid(e.col, e.row)) return null;
		if (!passable[e.row * cols + e.col]) return null;
		const at = centerOf(grid, e.col, e.row);
		const anchor = anchorFor(fs, at, cellM);
		if (!anchor) return null;
		anchors.push(anchor);
		trueAt.set(`${anchor[0]},${anchor[1]}`, at);
	}
	trueAt.set(`${sourceAnchor[0]},${sourceAnchor[1]}`, sourceAt);

	const tree = buildOpenTree(fs, sourceAnchor, anchors);
	if (!tree) return null;

	// -- Every leg, parent end first, with each end put back on its cell center.
	const legs: Vec2[][] = [];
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
	}

	// -- Trace each leg back onto the raster and hang the cells off the tree.
	const band = new Int32Array(cols * rows).fill(-1);
	const parent = new Int32Array(cols * rows).fill(-1);
	const inTree = new Uint8Array(cols * rows);
	inTree[srcI] = 1;
	band[srcI] = 0;
	const routes: DripRoute[] = [];
	for (const leg of legs) {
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
		const points = [...leg];
		points[0] = centerOf(grid, fromCell.col, fromCell.row);
		points[points.length - 1] = centerOf(grid, toCell.col, toCell.row);
		routes.push({ from: fromCell, to: toCell, points });
	}

	// -- The network the validator reads.
	const emitterFlag = new Uint8Array(cols * rows);
	const emitterLph = new Float64Array(cols * rows);
	for (const e of input.emitters) {
		const i = e.row * cols + e.col;
		if (!inTree[i]) return null; // a terminal the trace never reached
		emitterFlag[i] = 1;
		if (e.lph !== undefined && e.lph !== input.emitterLph) emitterLph[i] = e.lph;
	}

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
			emitter: emitterFlag[i] === 1,
			...(emitterLph[i] > 0 ? { emitterLph: emitterLph[i] } : {})
		});
	}
	if (cells.length < 2) return null;

	const tautM = routes.reduce((sum, route) => sum + polylineLength(route.points), 0);

	const tubingM = (bits / 2) * cellM;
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
		notes: [
			`routed in the open: ${emitters.length} terminals joined on free-space Euclidean ` +
				`distances, ${cells.length} pipe cells, ${tautM.toFixed(2)} m laid, deepest band ` +
				`${deepest}/${input.maxBands}`,
			`a meter alongside a plot boundary is priced at ${EDGE_FOLLOW_FACTOR.toFixed(2)} of a ` +
				`meter through open ground, so the run follows a bed or a path edge where one is ` +
				`going its way`,
			'three-way junctions relaxed toward the angle-balanced meet, so runs sweep together ' +
				'rather than combing into a trunk',
			'the grid is the validator here, not the router: the cells carry the tree, the bands ' +
				'and the diggability, and the polylines are what gets built',
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]
	};
}
