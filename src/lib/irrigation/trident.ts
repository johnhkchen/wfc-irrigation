/**
 * The trident: a spine down the zone, straight branches off it, and nothing else.
 *
 * The free-space router (open-tree.ts) discovers a shape. It is very good at
 * it — a comb of teeth collapses into sweeps, junctions settle at the
 * angle-balanced meet, and the meters come out low. What it will not do is lay
 * the shape a crew actually digs, because the shape a crew digs is not the
 * cheapest set of meters: it is the FEWEST STRING LINES. Back the trencher up
 * once, sight one long cut down the yard, and take every branch off it square.
 * That is one setup for the spine and one for each branch, and since T-024-01
 * `installerScore` can finally see what a setup costs (passes.ts).
 *
 * So this module CONSTRUCTS that shape rather than searching for it, exactly as
 * strips.ts constructs header-and-strips for a bed rather than letting the
 * solver find rows:
 *
 * - **The spine** runs along the zone's own grain (grain.ts
 *   `principalBearingDeg` — the dominant axis of the ground it waters) and
 *   through the point the supply comes onto that ground at. Where T-016-02 has
 *   chosen a feed point, that point IS the portal the run is pinned to, so the
 *   spine goes through it and the zone is centre-fed for free.
 * - **The branches** leave it square, at the intervals the HEAD LATTICE already
 *   stands on: one branch per column of heads, on each side of the spine that
 *   has one, and each branch stops at its last head. A column whose heads the
 *   spine already passes within a swing's reach of gets no branch at all.
 * - **The limbs.** A spine is a straight cut, so it ends where a straight cut
 *   ends: at the first thing nobody may dig through. A zone in two pieces — an
 *   L round a patio, a front lawn split by a walk — therefore gets one spine
 *   per piece, and the pieces are joined ONCE, by a single leg over free
 *   ground, rather than by running the spine round the obstruction.
 *
 * Which axis of the grain carries the spine, and which row of the lattice it
 * runs down, are not guessed: the grain is an axis mod 90 (grain.ts), so both
 * bearings are equally "with the ground", and every candidate is priced by the
 * same pass-aware {@link installerScore} the selector uses. The cheapest one is
 * the trident this module hands back. That is the same discipline strips.ts
 * uses to choose between an open ladder and a looped one.
 *
 * The grid is the validator, never the router: the shape is planned in
 * continuous space over free-space Euclidean ground and traced back onto the
 * raster by {@link emitOpenTree} — the very rasterizer the free-space router
 * uses, not a copy of it — so the bands, the tree property, the diggability
 * and the swing measurements can only ever have one answer.
 *
 * Deterministic and rng-free: no seed is read, no sample is drawn, and the
 * candidate order is fixed. Pure and framework-free. Units follow types.ts —
 * meters, plan-local, y DOWN, bearings in degrees clockwise on screen.
 */
import { SWING_PIPE_MAX_M } from './components';
import { freeAt, freePath, freeSightline, freeSpaceFor } from './freespace';
import type { FreeSpace } from './freespace';
import { dirOfDeg, dist, distToSegment, pointInRing, polylineLength } from './geometry';
import { principalBearingDeg } from './grain';
import type { OpenNode, OpenRouteOptions, OpenTree } from './open-tree';
import { STRAIGHT_ENOUGH_M, anchorFor, emitOpenTree } from './open-tree';
import { PASS_SETUP_COST, digChains } from './passes';
import { OUTSIDE, SEALED_AREA } from './portals';
import type { PortalGate } from './portals';
import { DIG_COST_PER_M } from './laying';
import { corridorOf, networkPolylines, pullTaut } from './taut';
import type { DripCell, DripNetwork, GridSpec, Ring, Vec2, Yard } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';
import { CROSS_COST, ELBOW_COST, PARALLEL_RUN_PENALTY, TEE_COST, installerScore } from './wfc';

const EPS_M = 1e-9;

/**
 * How far apart two heads may sit ACROSS the spine and still be called the
 * same branch, meters: half a swing's reach.
 *
 * A branch is one straight cut, so the heads it feeds have to stand on one
 * line. Half the swing (components.ts `SWING_PIPE_MAX_M`) is the widest
 * scatter that still leaves every one of them inside its own flexible tail
 * once the branch is drawn down the middle of them — and it is far under any
 * real lattice spacing, so a lattice never has two columns folded into one.
 */
export const BRANCH_COLUMN_TOLERANCE_M = SWING_PIPE_MAX_M / 2;

/**
 * How close to the spine a head has to stand before its branch is not worth
 * cutting, meters — one swing's reach, less the centimeter every open plan
 * keeps in hand ({@link STRAIGHT_ENOUGH_M}).
 *
 * A head the spine already runs within a swing of is a head the spine already
 * feeds. Cutting a branch to it would buy a tee and a setup for a length of
 * pipe nobody has to lay, which is the opposite of what this shape is for.
 */
export const SPINE_REACH_M = SWING_PIPE_MAX_M - STRAIGHT_ENOUGH_M;

/** What {@link routeTrident} needs to know beyond the input itself. */
export interface TridentOptions {
	/**
	 * The yard the spine is cut in — for `isDiggable`, for the plots whose
	 * grain sets the bearing, and for the pass-aware price every candidate is
	 * judged by. Falls back to `DripInput.yard`; without either there is no
	 * ground to read and this router refuses the zone.
	 */
	yard?: Yard;
	/** The deepest band this run may reach — the caller's `bandCeiling`. */
	maxBands?: number;
	/**
	 * Where this run may cross onto the ground its zone waters (portals.ts).
	 * Read for two things: the raster keeps the rule when the shape is traced,
	 * and the pinned cell is where the SPINE is run through — which is how the
	 * T-016-02 feed point becomes the centre feed of this layout.
	 */
	gate?: PortalGate | null;
	/**
	 * The run the free-space router already laid for this same input, for its
	 * APPROACH and nothing else.
	 *
	 * The trident is a claim about the shape of the pipe ON the ground a zone
	 * waters. How the water gets there from the valve is a different question,
	 * and one the grid router answers better than anything here can: it is the
	 * router that knows which cells an earlier network already trenched
	 * (`DripInput.openGround`, trenches.ts) and drops into them for a fifth of
	 * the price. Planning the approach afresh over free space would throw that
	 * away and lose the duel on ground the two layouts do not even disagree
	 * about.
	 *
	 * So the approach is BORROWED: the walk from the source out to whichever of
	 * that run's cells lies nearest the spine, pulled taut on its own corridor,
	 * exactly as it was laid. Absent, the trident plans its own approach over
	 * free ground — which is right for a caller with no trench ledger behind it.
	 */
	approach?: DripNetwork | null;
}

// ---------------------------------------------------------------------------
// The frame: one bearing, and everything measured along it and across it
// ---------------------------------------------------------------------------

/** A bearing turned into the two unit vectors everything below is measured in. */
interface Frame {
	bearingDeg: number;
	/** Along the spine. */
	along: Vec2;
	/** Across it — the direction every branch runs. */
	across: Vec2;
}

const frameFor = (bearingDeg: number): Frame => {
	const along = dirOfDeg(bearingDeg);
	return { bearingDeg, along, across: [-along[1], along[0]] };
};

/** How far along the spine `p` stands. */
const alongOf = (f: Frame, p: Vec2): number => p[0] * f.along[0] + p[1] * f.along[1];

/** How far across the spine `p` stands — signed, so the two sides differ. */
const acrossOf = (f: Frame, p: Vec2): number => p[0] * f.across[0] + p[1] * f.across[1];

/** The point standing `u` along the spine and `v` across it. */
const pointAt = (f: Frame, u: number, v: number): Vec2 => [
	u * f.along[0] + v * f.across[0],
	u * f.along[1] + v * f.across[1]
];

// ---------------------------------------------------------------------------
// Terminals, the lattice they stand on, and the ground under them
// ---------------------------------------------------------------------------

/** One thing the run has to reach, as this router holds it. */
interface Terminal {
	/** Where the pipe is planned to, in plan meters. */
	at: Vec2;
	/** How far short of it the run may stop — the swing, or 0 for a pinned cell. */
	reachM: number;
}

/**
 * The plots this run's terminals stand in, biggest boundary first.
 *
 * The zone's own ground, read off the yard rather than guessed from the cells:
 * a raster of a rectangle and a raster of an L look alike from inside the
 * cells, and it is the boundary that says which way the ground runs.
 */
function groundRings(yard: Yard, terminals: readonly Terminal[]): Ring[] {
	const rings: Ring[] = [];
	for (const plot of yard.plots) {
		if (!terminals.some((t) => pointInRing(t.at, plot.ring))) continue;
		rings.push(plot.ring);
	}
	rings.sort((a, b) => polylineLength([...b, b[0]]) - polylineLength([...a, a[0]]));
	return rings;
}

/**
 * The bearings a spine is tried at: the grain of the ground it waters, and the
 * same grain turned square.
 *
 * A grain is an AXIS, not a direction — it lives mod 90 (grain.ts `fold90`) —
 * so a rectangle's long wall and its short wall are the same answer, and
 * nothing in the grain says which of the two a spine should run down. Both are
 * therefore laid and priced, and the cheaper ships. That is the free tie-break
 * T-021-02 allows and no more: the grain never buys a meter here either, it
 * only says which two bearings are worth asking about at all.
 */
function spineBearings(yard: Yard, terminals: readonly Terminal[]): number[] {
	const rings = groundRings(yard, terminals);
	// Nothing but bare ground under the heads: the lattice itself is the only
	// grain there is, and a lattice laid on plan axes reads as 0.
	const base = rings.length > 0 ? principalBearingDeg(rings[0]) : 0;
	return [base, base + 90];
}

/**
 * Values grouped into the lattice lines they stand on: sorted, and split
 * wherever two neighbours are further apart than `tolM`.
 *
 * Deterministic and order-free — the same set of heads gives the same columns
 * however the caller listed them.
 */
function latticeLines(values: readonly number[], tolM: number): number[][] {
	const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b] || a - b);
	const out: number[][] = [];
	let cur: number[] = [];
	for (const i of order) {
		if (cur.length > 0 && values[i] - values[cur[cur.length - 1]] > tolM + EPS_M) {
			out.push(cur);
			cur = [];
		}
		cur.push(i);
	}
	if (cur.length > 0) out.push(cur);
	return out;
}

/** The mean of the values at these indices — where the lattice line really runs. */
const meanAt = (values: readonly number[], idx: readonly number[]): number =>
	idx.reduce((sum, i) => sum + values[i], 0) / idx.length;

// ---------------------------------------------------------------------------
// One trident, in continuous space
// ---------------------------------------------------------------------------

/**
 * One column of the head lattice: the line the branch is cut down, and who
 * stands on it.
 *
 * The line is the mean of the SWING-REACHED terminals only. A terminal the
 * pipe has to touch exactly — two heads sharing one cell, a head standing on
 * ground nobody may dig — is held at its own cell rather than at a point on a
 * lattice line, and letting a cell center a quarter of a cell off the lattice
 * drag the line sideways would push the heads that DO have a swing out of
 * reach of it. So the line is drawn where the swings say, and the pinned
 * terminals are visited on the way out (see {@link branchPath}).
 */
interface Column {
	/** How far along the spine this column crosses it. */
	u: number;
	/** Terminal indices on it. */
	members: number[];
}

/** A stretch of spine that can be cut in one straight line, and its columns. */
interface Limb {
	/** Columns in order along the spine. */
	columns: Column[];
}

/**
 * The spine's stations, in order along it: every point a branch leaves it at,
 * plus the two ends of the cut.
 */
interface Station {
	at: Vec2;
	/** One branch per side of the spine that has a head the spine does not reach. */
	branches: Branch[];
}

/** One branch: the points it runs out through, and what the last of them allows. */
interface Branch {
	/** From the first point after the seat to the last, in order out from the spine. */
	path: Vec2[];
	/** How far short of its far end the pipe may stop — the last head's swing. */
	reachM: number;
}

/**
 * Cut the columns into limbs: a new limb starts wherever the straight line
 * between two neighbouring columns' spine points is not ground a trench may
 * open.
 *
 * This is what makes the layout honest about a split zone. A front lawn cut in
 * two by a walk cannot be spanned by one string line, and pretending otherwise
 * would either draw a spine over the paving or bend it round the end of the
 * walk and call the result one cut. Two spines and one leg joining them is
 * what somebody would actually dig.
 */
function limbsOf(fs: FreeSpace, f: Frame, columns: readonly Column[], v: number): Limb[] {
	const limbs: Limb[] = [];
	let cur: Column[] = [];
	for (const column of columns) {
		if (cur.length > 0) {
			const from = pointAt(f, cur[cur.length - 1].u, v);
			const to = pointAt(f, column.u, v);
			if (!freeSightline(fs, from, to)) {
				limbs.push({ columns: cur });
				cur = [];
			}
		}
		cur.push(column);
	}
	if (cur.length > 0) limbs.push({ columns: cur });
	return limbs;
}

/**
 * One limb's stations: the branch take-offs, in order along the spine.
 *
 * A branch is grown from the spine outward, head by head, and stops at the LAST
 * head it can still reach in a straight line over ground a trench may open —
 * which is the whole of the column on open ground and short of it where
 * something is in the way. A side with no head the spine does not already
 * reach gets no branch, so the spine of a single-row limb is simply a spine.
 */
function stationsOf(
	fs: FreeSpace,
	f: Frame,
	limb: Limb,
	terminals: readonly Terminal[],
	v: number,
	grid: GridSpec
): Station[] | null {
	const stations: Station[] = [];
	for (const column of limb.columns) {
		// The take-off stands on the spine at this column's own line, put back on
		// the cell center its fitting will sit in — the rasterizer would move it
		// there anyway, and a station planned somewhere else is a station the
		// score and the drawing disagree about.
		const seat = snapped(fs, pointAt(f, column.u, v), grid);
		if (!seat) return null;
		// A head the spine already runs within a swing of needs no branch. A
		// PINNED terminal is never one of them: it has no swing, so the pipe has
		// to come to it whatever it stands near.
		const off = column.members.filter(
			(i) =>
				terminals[i].reachM <= 0 ||
				Math.abs(acrossOf(f, terminals[i].at) - v) > SPINE_REACH_M + EPS_M
		);
		const branches: Branch[] = [];
		for (const sign of [-1, 1] as const) {
			const side = off
				.filter((i) => {
					const d = acrossOf(f, terminals[i].at) - v;
					return sign < 0 ? d < 0 : d >= 0;
				})
				.sort(
					(a, b) =>
						Math.abs(acrossOf(f, terminals[a].at) - v) - Math.abs(acrossOf(f, terminals[b].at) - v)
				);
			const branch = branchPath(fs, f, column, terminals, seat, v, side);
			if (branch) branches.push(branch);
		}
		// Two columns a hair apart land on one cell once the seats are snapped;
		// that is one take-off with two branches, not two take-offs a millimetre
		// apart, and merging them here is what keeps the spine one straight cut.
		const last = stations[stations.length - 1];
		if (last && dist(last.at, seat) <= EPS_M) last.branches.push(...branches);
		else stations.push({ at: seat, branches });
	}
	return stations;
}

/**
 * One branch out from the spine, grown head by head and stopped at the LAST
 * one it can still reach in a straight line over ground a trench may open.
 *
 * A head with a swing is met at its own place ON the column's line — the pipe
 * runs past and the flexible tail closes the last few centimeters, which is
 * what T-023-01 bought. A head with no swing is met at its own cell, so the
 * line jogs the width of a cell to touch it rather than running past a
 * terminal the plan then has no pipe for.
 *
 * Null where the side has no head the spine has not already reached, or where
 * nothing on it can be reached in a straight cut at all.
 */
function branchPath(
	fs: FreeSpace,
	f: Frame,
	column: Column,
	terminals: readonly Terminal[],
	seat: Vec2,
	v: number,
	side: readonly number[]
): Branch | null {
	void v;
	const path: Vec2[] = [];
	let reachM = 0;
	let at = seat;
	for (const i of side) {
		const t = terminals[i];
		const step: Vec2 = t.reachM > 0 ? pointAt(f, column.u, acrossOf(f, t.at)) : [t.at[0], t.at[1]];
		if (dist(at, step) <= EPS_M) {
			reachM = t.reachM;
			continue;
		}
		if (!freeAt(fs, step) || !freeSightline(fs, at, step)) break;
		path.push(step);
		reachM = t.reachM;
		at = step;
	}
	if (path.length === 0) return null;
	// The last eighteen inches (T-023-01), spent where it is worth most: the far
	// end of a branch is the one place the pipe can simply STOP short and let the
	// swing close the gap, so it does. Every branch on the layout is a swing
	// shorter than the head it feeds, which is a real saving on a lawn with a
	// branch per column and costs the head nothing it was not already given.
	if (reachM > 0 && path.length >= 1) {
		const end = path[path.length - 1];
		const prev = path.length >= 2 ? path[path.length - 2] : seat;
		const legM = dist(prev, end);
		if (legM > reachM + EPS_M) {
			const t = (legM - reachM) / legM;
			path[path.length - 1] = [prev[0] + (end[0] - prev[0]) * t, prev[1] + (end[1] - prev[1]) * t];
		}
	}
	return { path, reachM };
}

/**
 * How many screened shapes are actually laid on the raster and priced: **2**.
 *
 * The screen orders the candidates by the meters they lay in continuous space,
 * and on any ground this router is a real answer for the cheapest shape is at
 * the top of that order or immediately under it. Two is enough for the screen
 * to be a little wrong about a shape whose spine has to bend round something
 * once it is traced, and small enough that a station costs one extra rasterize
 * rather than six.
 */
export const TRIDENT_CONFIRMED = 2;

/**
 * How many screened shapes may be TRIED before the router gives up: **4**.
 *
 * A shape the screen likes can still fail on the raster — a leg no chain of
 * passable cells carries, a head the traced pipe never comes within a swing of
 * — and the answer to that is to try the next one, not to refuse the zone. The
 * cap is what keeps "try the next one" from becoming "try all of them": past
 * four the screen has clearly not understood this ground, and a fifth rasterize
 * is a solve bought for a shape that was never going to win.
 */
export const TRIDENT_ATTEMPTS = 4;

/**
 * How many rows of the lattice are offered as the spine per bearing: **3**.
 *
 * Taken busiest first, because a spine laid down the row the most heads stand
 * on is the one that feeds the most of them for no pipe at all. Past the third
 * the rows are thin, the shapes they make are all much of a muchness, and every
 * one of them is a screen nobody reads.
 */
export const TRIDENT_ROWS = 3;

/**
 * What one shape would cost the installer, read off the CONTINUOUS shape before
 * a cell of it is traced — the screen.
 *
 * The same three terms {@link installerScore} charges and in the same
 * proportions: trenched meters at {@link DIG_COST_PER_M}, the fitting at every
 * take-off, and {@link PASS_SETUP_COST} for every straight cut the machine has
 * to be set down for. It is deliberately NOT the real score — it knows nothing
 * about what the raster will do to a leg, about ground somebody already
 * trenched, or about a meter that turns out to be laid on grade rather than in
 * a trench — and it does not have to be. It only has to put the shape that
 * wins at the top of the order, and these are the terms that decide that.
 *
 * A branch on each side of one station is a CROSS where the spine runs on
 * through it, and the price says so: four cut ends meeting at a point is the
 * fitting an installer routes round rather than builds (wfc.ts).
 */
function screenCostM(limbs: readonly Station[][]): number {
	let cost = shapeM(limbs) * DIG_COST_PER_M;
	for (const stations of limbs) {
		cost += PASS_SETUP_COST; // the spine's own cut
		for (let i = 0; i < stations.length; i++) {
			const branches = stations[i].branches.length;
			if (branches === 0) continue;
			cost += PASS_SETUP_COST * branches;
			const throughIt = i > 0 && i < stations.length - 1;
			cost +=
				branches >= 2
					? CROSS_COST
					: throughIt
						? TEE_COST
						: stations.length > 1
							? TEE_COST
							: ELBOW_COST;
		}
	}
	// A limb after the first is a cut of its own, and a tee where it leaves what
	// it joins.
	for (let i = 1; i < limbs.length; i++) cost += PASS_SETUP_COST + TEE_COST;
	return cost;
}

/**
 * Does this shape come within reach of everything it has to water?
 *
 * Asked of the CONTINUOUS shape, before a cell of it is traced, because a
 * shape that leaves a head stranded is not a cheap shape — it is not a shape at
 * all, and rasterizing it to find that out is the one expensive way to learn
 * it. A branch stopped short at something nobody may dig through is exactly how
 * this happens: the cut is legal, the shape screens cheap, and the heads on the
 * far side of the obstruction have no pipe.
 *
 * A head with swing pipe has to be within its own reach; one pinned to its cell
 * has to be on the line, to within half a cell, which is what "the traced chain
 * runs through its cell" comes to.
 */
function reachesEveryone(
	limbs: readonly Station[][],
	terminals: readonly Terminal[],
	cellM: number
): boolean {
	const legs: Array<[Vec2, Vec2]> = [];
	for (const stations of limbs) {
		for (let i = 1; i < stations.length; i++) legs.push([stations[i - 1].at, stations[i].at]);
		for (const station of stations)
			for (const branch of station.branches) {
				let at = station.at;
				for (const step of branch.path) {
					legs.push([at, step]);
					at = step;
				}
			}
	}
	// The legs joining one limb to the next are not modelled here: a shape whose
	// only pipe near a head is the leg between two spines is a shape this screen
	// declines, and the next one down the order gets its turn.
	for (const t of terminals) {
		const reach = Math.max(t.reachM, cellM / 2);
		let best = Infinity;
		for (const [a, b] of legs) best = Math.min(best, distToSegment(t.at, a, b));
		if (best > reach + EPS_M) return false;
	}
	return true;
}

/** What one shape lays in continuous space, in plain meters. */
function shapeM(limbs: readonly Station[][]): number {
	let total = 0;
	for (const stations of limbs) {
		for (let i = 1; i < stations.length; i++) total += dist(stations[i - 1].at, stations[i].at);
		for (const station of stations)
			for (const branch of station.branches) {
				let at = station.at;
				for (const step of branch.path) {
					total += dist(at, step);
					at = step;
				}
			}
	}
	// One leg joins each limb after the first, and it is at least as long as the
	// gap the limbs were split over — counted so a shape that shatters its spine
	// into pieces is not screened as though the pieces were free.
	for (let i = 1; i < limbs.length; i++) {
		const prev = limbs[i - 1];
		const cur = limbs[i];
		total += dist(prev[prev.length - 1].at, cur[0].at);
	}
	return total;
}

/** A point put back on the center of the cell it falls in, where that is diggable. */
function snapped(fs: FreeSpace, p: Vec2, grid: GridSpec): Vec2 | null {
	const { origin, cellM } = grid;
	const q: Vec2 = [
		origin[0] + (Math.floor((p[0] - origin[0]) / cellM) + 0.5) * cellM,
		origin[1] + (Math.floor((p[1] - origin[1]) / cellM) + 0.5) * cellM
	];
	if (freeAt(fs, q)) return q;
	return anchorFor(fs, p, cellM);
}

/**
 * The whole shape as a tree of continuous runs: the approach from the source,
 * each limb's spine, and every branch square off it.
 *
 * The tree is rooted at the source and grown outward, which is the shape
 * {@link emitOpenTree} traces: every leg starts where its parent stopped, so
 * the raster can hang one cell chain off another and the bands come out right.
 */
function tridentTree(
	fs: FreeSpace,
	sourceAnchor: Vec2,
	limbs: readonly Station[][],
	approach: ((to: Vec2) => Vec2[] | null) | null
): OpenTree | null {
	const nodes: OpenNode[] = [{ at: sourceAnchor, parent: -1, path: [], costM: 0, terminal: false }];
	/** Add a leg from an existing node to a new point, over free ground. */
	const grow = (parent: number, to: Vec2, reachM = 0): number | null => {
		const from = nodes[parent].at;
		if (dist(from, to) <= EPS_M) return parent;
		const path = freePath(fs, from, to);
		if (!path) return null;
		const node: OpenNode = {
			at: to,
			parent,
			path: path.points.map((p) => [p[0], p[1]] as Vec2),
			costM: path.costM,
			terminal: false
		};
		if (reachM > 0) {
			node.reachM = reachM;
			node.aim = [to[0], to[1]];
		}
		nodes.push(node);
		return nodes.length - 1;
	};

	/**
	 * One branch as ONE leg: the whole run out from the spine, through every
	 * head on it, in a single piece. Cutting it into a leg per head would put a
	 * joint on every one of them, and a branch is a straight cut with risers off
	 * it — the passes are counted that way (passes.ts) and so are the fittings.
	 */
	const growOut = (parent: number, out: readonly Vec2[], reachM: number): number | null => {
		const points: Vec2[] = [nodes[parent].at];
		for (const step of out) {
			const leg = freePath(fs, points[points.length - 1], step);
			if (!leg) return null;
			for (const p of leg.points.slice(1)) points.push([p[0], p[1]]);
		}
		if (points.length < 2) return null;
		const node: OpenNode = {
			at: points[points.length - 1],
			parent,
			path: points,
			costM: polylineLength(points),
			terminal: false
		};
		if (reachM > 0) {
			node.reachM = reachM;
			node.aim = [node.at[0], node.at[1]];
		}
		nodes.push(node);
		return nodes.length - 1;
	};

	/**
	 * One leg laid ALONG a polyline somebody else already found, finished with a
	 * free path from its far end to where this tree needs it. Falls back to a
	 * plain free path where there is no line to follow.
	 */
	const growAlong = (parent: number, line: Vec2[] | null, to: Vec2): number | null => {
		if (!line || line.length === 0) return grow(parent, to);
		const points: Vec2[] = [nodes[parent].at];
		for (const p of line) {
			if (dist(points[points.length - 1], p) <= EPS_M) continue;
			points.push([p[0], p[1]]);
		}
		if (dist(points[points.length - 1], to) > EPS_M) {
			const last = freePath(fs, points[points.length - 1], to);
			if (!last) return grow(parent, to);
			for (const p of last.points.slice(1)) points.push([p[0], p[1]]);
		}
		if (points.length < 2) return parent;
		nodes.push({
			at: points[points.length - 1],
			parent,
			path: points,
			costM: polylineLength(points),
			terminal: false
		});
		return nodes.length - 1;
	};

	/** Which node each placed limb's spine is rooted at, by limb index. */
	const rootOf = new Map<number, number>();
	const placed: number[] = [];
	const pending = limbs.map((_, i) => i);
	while (pending.length > 0) {
		// The nearest unplaced limb-end to something already in the tree — the
		// source first, then whatever the tree has grown to. One leg joins each
		// limb and no more, which is the whole rule about a split zone.
		let bestLimb = -1;
		let bestFrom = 0;
		let bestStation = 0;
		let bestM = Infinity;
		for (const li of pending) {
			const stations = limbs[li];
			for (let si = 0; si < stations.length; si++) {
				const anchors = placed.length === 0 ? [0] : placed.map((pi) => rootOf.get(pi)!);
				for (const from of anchors) {
					// With a borrowed approach in hand the first station is chosen by
					// how near that run already comes to it, not by how the crow
					// flies from the valve — otherwise the spine is rooted at a
					// station the approach lands nowhere near, and the jog between
					// the two is a dogleg in the middle of the cut. It is the
					// walk-and-pull the approach makes of it, so the spine is rooted
					// where that run really arrives.
					const line = placed.length === 0 && approach ? approach(stations[si].at) : null;
					const m = line
						? polylineLength(line) + dist(line[line.length - 1], stations[si].at)
						: dist(nodes[from].at, stations[si].at);
					if (m < bestM - EPS_M) {
						bestM = m;
						bestLimb = li;
						bestFrom = from;
						bestStation = si;
					}
				}
			}
		}
		if (bestLimb < 0) return null;
		const stations = limbs[bestLimb];
		// The approach lands on the station nearest whatever it came from, and
		// the spine then runs out from there in both directions — so the cut is
		// still one straight line and the tree is still rooted at the valve.
		// The very first leg is the APPROACH: borrowed from the run the grid
		// router laid where the caller handed one over, so the trident drops into
		// the same trench that run did rather than paying to open its own.
		const seatNode =
			placed.length === 0 && approach
				? growAlong(bestFrom, approach(stations[bestStation].at), stations[bestStation].at)
				: grow(bestFrom, stations[bestStation].at);
		if (seatNode === null) return null;
		rootOf.set(bestLimb, seatNode);
		const spineNode: number[] = new Array(stations.length).fill(-1);
		spineNode[bestStation] = seatNode;
		for (let si = bestStation - 1; si >= 0; si--) {
			const next = grow(spineNode[si + 1], stations[si].at);
			if (next === null) return null;
			spineNode[si] = next;
		}
		for (let si = bestStation + 1; si < stations.length; si++) {
			const next = grow(spineNode[si - 1], stations[si].at);
			if (next === null) return null;
			spineNode[si] = next;
		}
		for (let si = 0; si < stations.length; si++)
			for (const branch of stations[si].branches)
				if (growOut(spineNode[si], branch.path, branch.reachM) === null) return null;
		placed.push(bestLimb);
		pending.splice(pending.indexOf(bestLimb), 1);
	}
	return { nodes };
}

// ---------------------------------------------------------------------------
// How evenly the tees are spaced — the T-021-02 tie-break's own measure
// ---------------------------------------------------------------------------

/**
 * How evenly this network's junctions are spaced along the cuts they sit on:
 * the coefficient of variation (standard deviation over mean) of the gaps
 * between consecutive tees on one dig chain, pooled over every chain.
 *
 * Low is even, which is what a person reading a plan wants and what a crew
 * pacing out a lawn gets: branches every so many meters down one line. Null
 * where there are fewer than two gaps to compare, because a single gap has no
 * variation and saying "0" would let a two-tee layout win a tie-break it never
 * earned.
 */
export function teeSpacingCov(net: DripNetwork, yard?: Yard): number | null {
	const { cellM } = net.grid;
	const chains = digChains(net);
	const lines = chains.length > 0 ? chains : networkPolylines(net, yard);
	if (lines.length < 2) return null;
	// Every place a run LEAVES another one: a cell with three legs out of it,
	// and the end of a cut that lands on a different cut. The two readings
	// overlap and neither covers the other — a take-off at a cell the chain
	// stitcher carried straight through (passes.ts `digChains`) is a junction
	// cell in the middle of one chain rather than the end of two — so both are
	// taken and the duplicates are dropped by position.
	const takeOffs: Vec2[] = [];
	for (const cell of net.cells) {
		const m = cell.connections;
		if ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1) < 3) continue;
		takeOffs.push([
			net.grid.origin[0] + (cell.col + 0.5) * cellM,
			net.grid.origin[1] + (cell.row + 0.5) * cellM
		]);
	}

	const gaps: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		// Every OTHER cut's ends as well — a branch that leaves this one is a
		// take-off on it whether or not the raster gave the fitting three legs.
		// Its own ends are not: a cut has to start and stop somewhere, and that
		// is not a tee.
		const here = [...takeOffs];
		for (let j = 0; j < lines.length; j++)
			if (j !== i) here.push(lines[j][0], lines[j][lines[j].length - 1]);
		const along: number[] = [];
		for (const p of here) {
			const hit = onLine(p, line);
			if (hit === null || hit.offM > cellM) continue;
			if (along.some((a) => Math.abs(a - hit.alongM) <= cellM)) continue;
			along.push(hit.alongM);
		}
		along.sort((a, b) => a - b);
		for (let k = 1; k < along.length; k++) {
			const gap = along[k] - along[k - 1];
			if (gap > EPS_M) gaps.push(gap);
		}
	}
	if (gaps.length < 2) return null;
	const mean = gaps.reduce((sum, g) => sum + g, 0) / gaps.length;
	if (!(mean > 0)) return null;
	const spread = gaps.reduce((sum, g) => sum + (g - mean) * (g - mean), 0) / gaps.length;
	return Math.sqrt(spread) / mean;
}

/** Where `p` falls on `line`: how far along it, and how far off it. */
function onLine(p: Vec2, line: readonly Vec2[]): { alongM: number; offM: number } | null {
	let best: { alongM: number; offM: number } | null = null;
	let run = 0;
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1];
		const b = line[i];
		const legM = dist(a, b);
		const offM = distToSegment(p, a, b);
		if (!best || offM < best.offM - EPS_M) {
			const t =
				legM <= EPS_M
					? 0
					: Math.max(
							0,
							Math.min(
								1,
								((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (legM * legM)
							)
						);
			best = { alongM: run + t * legM, offM };
		}
		run += legM;
	}
	return best;
}

// ---------------------------------------------------------------------------
// routeTrident
// ---------------------------------------------------------------------------

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/**
 * The walk from a laid run's SOURCE out to whichever of its cells lies nearest
 * `to`, pulled taut on its own corridor — the approach, borrowed whole.
 *
 * Exported because the row-line router (row-lines.ts) borrows an approach for
 * exactly the same reason this one does: the shapes disagree about the pipe ON
 * the ground a zone waters, never about how the water gets there, and forking
 * this walk would give the two candidates two different answers to a question
 * they do not even dispute.
 *
 * Read off the bands, which is where this project keeps the direction of a
 * tree: every non-source pipe cell has exactly one connected neighbour one band
 * nearer the valve (types.ts), so the walk back is unambiguous and needs no
 * search. Pulled taut on the cells it actually occupies, so the meters this
 * quotes are the meters that run already quoted.
 *
 * Null on anything that is not that: a run with no cells, a cell whose parent
 * is missing, a walk that loops.
 */
export function borrowedApproach(net: DripNetwork, to: Vec2, yard: Yard): Vec2[] | null {
	const { grid } = net;
	const { cols } = grid;
	const byIdx = new Map<number, DripCell>();
	for (const cell of net.cells) byIdx.set(cell.row * cols + cell.col, cell);
	let nearest: DripCell | null = null;
	let bestM = Infinity;
	for (const cell of net.cells) {
		const m = dist(centerOf(grid, cell.col, cell.row), to);
		if (m < bestM - EPS_M) {
			bestM = m;
			nearest = cell;
		}
	}
	if (!nearest) return null;
	const chain: DripCell[] = [];
	const seen = new Set<number>();
	for (let cur: DripCell | null = nearest; cur;) {
		const i = cur.row * cols + cur.col;
		if (seen.has(i)) return null;
		seen.add(i);
		chain.push(cur);
		if (cur.band <= 0) break;
		let next: DripCell | null = null;
		for (let d = 0; d < 4; d++) {
			if (!(cur.connections & DIR_BITS[d])) continue;
			const up = byIdx.get((cur.row + DR[d]) * cols + (cur.col + DC[d]));
			if (up && up.band === cur.band - 1) {
				next = up;
				break;
			}
		}
		if (!next) return null;
		cur = next;
	}
	chain.reverse();
	if (chain.length === 0 || chain[0].band !== 0) return null;
	const corners = chain.map((cell) => centerOf(grid, cell.col, cell.row));
	return pullTaut(corners, corridorOf(grid, chain, yard));
}

const centerOf = (grid: GridSpec, col: number, row: number): Vec2 => [
	grid.origin[0] + (col + 0.5) * grid.cellM,
	grid.origin[1] + (row + 0.5) * grid.cellM
];

/**
 * Which cell the supply is pinned to come onto this zone's ground at, if any —
 * the portal of the area holding the most terminals.
 *
 * This is the T-016-02 feed point wherever that pass has run: it re-lays the
 * run under a gate pinned to the cell it chose, so reading the gate here is
 * reading its answer, and the spine goes through it because that is where the
 * water arrives.
 */
function feedPoint(input: DripInput, gate: PortalGate | null | undefined): Vec2 | null {
	if (!gate) return null;
	const { cols } = input.grid;
	const count = new Map<number, number>();
	for (const e of input.emitters) {
		const area = gate.areaOf[e.row * cols + e.col];
		if (area === OUTSIDE) continue;
		count.set(area, (count.get(area) ?? 0) + 1);
	}
	let best = -1;
	let bestCount = 0;
	for (const [area, n] of [...count].sort((a, b) => a[0] - b[0]))
		if (n > bestCount) {
			bestCount = n;
			best = area;
		}
	if (best < 0) return null;
	const portal = gate.portalOf[best];
	if (portal === SEALED_AREA || portal < 0) return null;
	return centerOf(input.grid, portal % cols, (portal / cols) | 0);
}

/**
 * Lay one supply run as a trident: a spine down the grain of the ground, one
 * straight branch per column of heads, and nothing that is not one of those.
 *
 * Every candidate — both grain axes, and every lattice row the spine could run
 * down where nothing has pinned it — is built, traced onto the raster and
 * priced by the same pass-aware {@link installerScore} the selector uses. The
 * cheapest comes back. Ties go to the earlier candidate, which is the first
 * grain axis and the row nearest the supply.
 *
 * Null on the router family's usual refusals: nothing to water, no yard to read
 * the ground off, a source on ground no trench may open, a leg the raster
 * cannot carry, a head the shape never comes within a swing of, a tree past
 * `maxBands`.
 */
export function routeTrident(input: DripInput, opts: TridentOptions = {}): DripNetwork | null {
	const yard = opts.yard ?? input.yard;
	if (!yard) return null;
	const { grid, passable } = input;
	const { cols, rows, cellM } = grid;
	if (input.emitters.length === 0) return null;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;
	if (!inGrid(input.source.col, input.source.row)) return null;
	if (!passable[input.source.row * cols + input.source.col]) return null;

	const fs = freeSpaceFor(yard, {
		cellM,
		...(input.surfaceCross === true ? { surfaceCross: true } : {}),
		...(input.grainWeight === undefined ? {} : { grainWeight: input.grainWeight }),
		...(input.risk === undefined ? {} : { riskFactor: input.risk.factor })
	});
	const sourceAt = centerOf(grid, input.source.col, input.source.row);
	const sourceAnchor = anchorFor(fs, sourceAt, cellM);
	if (!sourceAnchor) return null;

	// The terminals, read exactly as the free-space router reads them, so the
	// two candidates are answering the same question about the same heads.
	const emitters = [...input.emitters].sort(
		(a, b) => a.row * cols + a.col - (b.row * cols + b.col)
	);
	const terminals: Terminal[] = [];
	const trueAt = new Map<string, Vec2>();
	for (const e of emitters) {
		if (!inGrid(e.col, e.row)) return null;
		if (!passable[e.row * cols + e.col]) return null;
		const at = centerOf(grid, e.col, e.row);
		if ((e.reachM ?? 0) > 0 && e.at && freeAt(fs, e.at)) {
			terminals.push({
				at: [e.at[0], e.at[1]],
				reachM: Math.max(0, e.reachM! - STRAIGHT_ENOUGH_M)
			});
			continue;
		}
		const anchor = anchorFor(fs, at, cellM);
		if (!anchor) return null;
		terminals.push({ at: anchor, reachM: 0 });
		trueAt.set(`${anchor[0]},${anchor[1]}`, at);
	}
	trueAt.set(`${sourceAnchor[0]},${sourceAnchor[1]}`, sourceAt);

	const openOpts: OpenRouteOptions = {
		yard,
		maxBands: opts.maxBands ?? input.maxBands,
		gate: opts.gate ?? input.portals ?? null
	};
	const pinned = feedPoint(input, openOpts.gate);
	// The borrowed approach, remembered per station it is asked about: every
	// candidate shape asks for the same handful of them, and walking the run
	// back and pulling it taut is the dearest thing in this router.
	const walked = new Map<string, Vec2[] | null>();
	const approachAt = opts.approach
		? (to: Vec2): Vec2[] | null => {
				const key = `${to[0]},${to[1]}`;
				if (!walked.has(key)) walked.set(key, borrowedApproach(opts.approach!, to, yard));
				return walked.get(key)!;
			}
		: null;
	const price = (net: DripNetwork): number =>
		installerScore(
			net,
			input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
			input.openGround,
			undefined,
			undefined,
			yard
		);

	// -- Every shape this ground could be laid as, SCREENED before any of them
	//    is put on the raster.
	//
	//    Two bearings times a row per lattice line is a handful of layouts, and
	//    tracing one back onto the grid is the expensive half of this router by
	//    a wide margin. So each is measured in continuous space first — its own
	//    meters, which is what separates a good spine from a silly one — and
	//    only the best {@link TRIDENT_CONFIRMED} are actually laid and priced.
	//    Screen-then-confirm is the same two-stage shape the feed-point pass
	//    uses (feed-choice.ts) and for the same reason.
	interface Candidate {
		bearingDeg: number;
		limbs: Station[][];
		estM: number;
	}
	const candidates: Candidate[] = [];
	for (const bearingDeg of spineBearings(yard, terminals)) {
		const f = frameFor(bearingDeg);
		const us = terminals.map((t) => alongOf(f, t.at));
		const vs = terminals.map((t) => acrossOf(f, t.at));
		const columns: Column[] = latticeLines(us, BRANCH_COLUMN_TOLERANCE_M).map((members) => {
			const swung = members.filter((i) => terminals[i].reachM > 0);
			return { u: meanAt(us, swung.length > 0 ? swung : members), members };
		});
		// A trident is a LATTICE shape, and this bearing has to see one. Where
		// every terminal stands in a column of its own — four tree wells at the
		// corners of a yard, a handful of plants scattered down a border — there
		// is no row of anything to run a spine along and no interval for the
		// branches to take. Screening those shapes anyway would cost a solve per
		// zone for an answer that is always "the Steiner tree ships".
		if (columns.length * 2 > terminals.length) continue;
		// Where the spine may run. Through the pinned feed point FIRST wherever
		// T-016-02 has chosen one: that is the cell the supply is brought onto
		// this ground at, and a spine through it is a spine fed from the middle.
		// Then each row of the lattice in turn, because a feed point pinned by
		// hops (T-016-01, before the pressure pass has ever seen this run) can
		// land a spine between two rows of heads, and buying that with real
		// meters would be exactly what the minimally-spanning rule forbids. The
		// bill decides, as it does everywhere else here.
		const rows = latticeLines(vs, BRANCH_COLUMN_TOLERANCE_M)
			// The busiest rows first, and no more of them than
			// {@link TRIDENT_ROWS}: a spine down a row two heads stand on is a
			// spine feeding two heads for nothing, and a row with one head on it
			// is a row the branches were going to reach anyway.
			.sort((a, b) => b.length - a.length || vs[a[0]] - vs[b[0]])
			.slice(0, TRIDENT_ROWS)
			.map((members) => {
				const swung = members.filter((i) => terminals[i].reachM > 0);
				return meanAt(vs, swung.length > 0 ? swung : members);
			});
		for (const v of pinned !== null ? [acrossOf(f, pinned), ...rows] : rows) {
			const limbs: Station[][] = [];
			let refused = false;
			for (const limb of limbsOf(fs, f, columns, v)) {
				const stations = stationsOf(fs, f, limb, terminals, v, grid);
				if (!stations) {
					refused = true;
					break;
				}
				limbs.push(stations);
			}
			if (refused || limbs.length === 0) continue;
			if (!reachesEveryone(limbs, terminals, cellM)) continue;
			candidates.push({ bearingDeg, limbs, estM: screenCostM(limbs) });
		}
	}
	// Cheapest shape first, ties in the order they were generated — which puts
	// the pinned feed point's own row at the head of every tie it is in.
	const order = candidates
		.map((_, i) => i)
		.sort((a, b) => candidates[a].estM - candidates[b].estM || a - b);

	let best: DripNetwork | null = null;
	let bestScore = Infinity;
	let laidCount = 0;
	let tried = 0;
	for (const i of order) {
		if (laidCount >= TRIDENT_CONFIRMED || tried >= TRIDENT_ATTEMPTS) break;
		tried++;
		const { bearingDeg, limbs } = candidates[i];
		const tree = tridentTree(fs, sourceAnchor, limbs, approachAt);
		if (!tree) continue;
		const branches = limbs.reduce(
			(sum, stations) => sum + stations.reduce((n, st) => n + st.branches.length, 0),
			0
		);
		const said =
			`trident: one spine on bearing ${bearingDeg.toFixed(1)}° across ${limbs.length} ` +
			`${limbs.length === 1 ? 'limb' : 'limbs'}, ${branches} straight ` +
			`${branches === 1 ? 'branch' : 'branches'} square off it at the head lattice's own spacing`;
		const net = emitOpenTree(tree, input, openOpts, trueAt, (deepest, cellCount, tautM) => [
			said,
			`${cellCount} pipe cells, ${tautM.toFixed(2)} m laid, deepest band ${deepest}/${input.maxBands}`,
			pinned
				? 'the spine is offered the cell the supply is brought onto this ground at before any ' +
					'other row, so a zone fed from the middle of its run stays fed from the middle (T-016-02)'
				: 'nothing pinned where the supply comes onto this ground, so every row of the ' +
					'lattice was offered as the spine and the cheapest ships',
			'the grid is the validator here, not the router: the cells carry the tree, the bands ' +
				'and the diggability, and the polylines are what gets built',
			'deterministic: no rng, no sampling, no restarts — one input, one network'
		]);
		if (!net) continue;
		laidCount++;
		const score = price(net);
		if (score < bestScore - 1e-9) {
			best = net;
			bestScore = score;
		}
	}
	return best;
}
