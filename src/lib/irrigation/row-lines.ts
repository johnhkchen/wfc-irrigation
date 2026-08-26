/**
 * Row lines: one line THROUGH each row of heads, and a header joining their ends.
 *
 * This is the shape John draws by hand, and it is the shape a crew pulls. A
 * sprinkler layout does not scatter heads — `layoutSprinklerZone` (heads.ts)
 * places them in ROWS down a lawn's own frame — and until now routing forgot
 * that the moment the heads left the placement pass: the router saw a cloud of
 * terminals, found a cheap tree through it, and put a connector down in the
 * middle of the lawn that split a row somebody would have pulled in one piece.
 *
 * The trident (trident.ts) had the right instinct and half the information. It
 * re-derives a lattice from where the heads happen to stand, then runs its
 * spine down one row of it and a branch square off it per COLUMN. That is a
 * real shape and it wins real ground. But the rows are not a thing to infer:
 * they are a thing the layout knows, and since T-026-02 it says so —
 * `SprinklerLayout.rows`, carried through laterals.ts onto
 * `DripInput.headRows`. So this module builds the shape from the rows
 * themselves:
 *
 * - **One line per row.** Straight, on the row's own bearing, held THROUGH the
 *   heads' swing disks (T-023-01) rather than bent to touch each one — so a
 *   row a hand's width off true is still ONE pull, and the flexible tail
 *   closes the last few centimeters. Only a head with no swing to spend — two
 *   heads sharing a cell, a head on ground nobody may dig — makes the line jog
 *   to its own point.
 * - **One header, along an edge.** The row lines all stop at one end on the
 *   same cross-line, and the header runs down it joining them. Which END —
 *   the low side of the rows or the high side — is not guessed: both are laid
 *   and both are priced by the same pass-aware {@link installerScore} every
 *   other selector here chooses by, and the cheaper ships. Edge-following
 *   corridors already price the cheap side (freespace.ts), so the bill knows
 *   which edge the header wants to sit against without anybody telling it.
 *
 * What comes out is a comb with as many passes as there are rows plus one, and
 * every meter of it bearing either along a row or square across it. That is the
 * whole claim.
 *
 * The grid is the validator, never the router: the shape is planned in
 * continuous space over free-space Euclidean ground and traced back onto the
 * raster by {@link emitOpenTree} — the very rasterizer the free-space router
 * and the trident use, not a copy — so the bands, the tree property, the
 * diggability and the swing measurements can only ever have one answer.
 *
 * Deterministic and rng-free: no seed is read, no sample is drawn, and the
 * candidate order is fixed. Pure and framework-free. Units follow types.ts —
 * meters, plan-local, y DOWN, bearings in degrees clockwise on screen.
 */
import { freeAt, freePath, freeSightline, freeSpaceFor } from './freespace';
import type { FreeSpace } from './freespace';
import { dirOfDeg, dist, distToSegment, polylineLength } from './geometry';
import type { OpenNode, OpenRouteOptions, OpenTree } from './open-tree';
import { STRAIGHT_ENOUGH_M, anchorFor, emitOpenTree } from './open-tree';
import type { PortalGate } from './portals';
import { selfParallelStretches } from './taut';
import { borrowedApproach } from './trident';
import type { DripNetwork, GridSpec, Vec2, Yard } from './types';
import type { DripInput } from './wfc';
import { PARALLEL_RUN_PENALTY, installerScore } from './wfc';

const EPS_M = 1e-9;

/**
 * How far two rows' bearings may differ and still be combed by ONE header,
 * degrees.
 *
 * A header is a straight cross-line, so the rows it joins have to be parallel.
 * Rows of one lawn share a frame exactly and differ by nothing; rows of two
 * lawns in one zone can differ by anything at all, and a header drawn across
 * those would be a line at an angle to half the rows it feeds — which is not a
 * shape anybody pulls. A hair of tolerance for the arithmetic, and no more.
 */
export const ROW_BEARING_TOLERANCE_DEG = 1e-6;

/** What {@link routeRowLines} needs to know beyond the input itself. */
export interface RowLineOptions {
	/**
	 * The yard the lines are cut in — for `isDiggable` and for the pass-aware
	 * price both candidates are judged by. Falls back to `DripInput.yard`;
	 * without either there is no ground to read and this router refuses the
	 * zone.
	 */
	yard?: Yard;
	/** The deepest band this run may reach — the caller's `bandCeiling`. */
	maxBands?: number;
	/**
	 * Where this run may cross onto the ground its zone waters (portals.ts) —
	 * kept where the raster is, when the traced run is laid.
	 */
	gate?: PortalGate | null;
	/**
	 * The run the free-space router already laid for this same input, for its
	 * APPROACH and nothing else — borrowed exactly as the trident borrows it,
	 * and for the same reason (trident.ts `borrowedApproach`): the shapes
	 * disagree about the pipe ON the grass, never about how the water gets
	 * there, and the grid router is the one that knows which cells an earlier
	 * network already trenched.
	 */
	approach?: DripNetwork | null;
}

// ---------------------------------------------------------------------------
// The frame: one bearing, and everything measured along it and across it
// ---------------------------------------------------------------------------

/** A bearing turned into the two unit vectors everything below is measured in. */
interface Frame {
	bearingDeg: number;
	/** Along a row line. */
	along: Vec2;
	/** Across the rows — the direction the header runs. */
	across: Vec2;
}

const frameFor = (bearingDeg: number): Frame => {
	const along = dirOfDeg(bearingDeg);
	return { bearingDeg, along, across: [-along[1], along[0]] };
};

/** How far along a row `p` stands. */
const alongOf = (f: Frame, p: Vec2): number => p[0] * f.along[0] + p[1] * f.along[1];

/** How far across the rows `p` stands — signed, so the two ends of the header differ. */
const acrossOf = (f: Frame, p: Vec2): number => p[0] * f.across[0] + p[1] * f.across[1];

/** The point standing `u` along a row and `v` across the rows. */
const pointAt = (f: Frame, u: number, v: number): Vec2 => [
	u * f.along[0] + v * f.across[0],
	u * f.along[1] + v * f.across[1]
];

/** An angle folded onto the axis it names — a row run backwards is the same row. */
const fold180 = (deg: number): number => ((deg % 180) + 180) % 180;

const centerOf = (grid: GridSpec, col: number, row: number): Vec2 => [
	grid.origin[0] + (col + 0.5) * grid.cellM,
	grid.origin[1] + (row + 0.5) * grid.cellM
];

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

// ---------------------------------------------------------------------------
// Terminals and the rows they stand in
// ---------------------------------------------------------------------------

/** One thing the run has to reach, as this router holds it. */
interface Terminal {
	/** Where the pipe is planned to, in plan meters. */
	at: Vec2;
	/** How far short of it the run may stop — the swing, or 0 for a pinned cell. */
	reachM: number;
}

/** One row, as a line this router can actually cut. */
interface RowLine {
	/** Terminal indices on it, in order along the row. */
	members: number[];
	/** How far across the rows this one's line runs. */
	v: number;
	/** Where its terminals start and stop along it. */
	minU: number;
	maxU: number;
}

/** The line that runs out of one header seat. */
interface RowPull {
	/** From the first point after the seat to the last, in order out along the row. */
	path: Vec2[];
	/** How far short of its far end the pipe may stop — the last head's swing. */
	reachM: number;
}

/** One place the header stops: a row's seat, and the pull that leaves it. */
interface Station {
	at: Vec2;
	/** Null where the row's only head is the one the seat already stands on. */
	line: RowPull | null;
}

/**
 * The rows as LINES: each one's own cross-position, chosen so every head on it
 * is fed by a run that never leaves it.
 *
 * A PINNED head — two heads sharing a cell, a head on ground nobody may dig —
 * has no flexible tail to spend, so the line has to pass through its own cell,
 * and the pinned heads therefore decide where the line runs. A swung head does
 * not: it is met sideways as the pipe goes past, and all it asks is to be
 * inside its own reach of the line. With no pinned head on the row the line is
 * drawn down the middle of what the swung ones span, which is the position with
 * the most slack either side of it.
 *
 * Null where a row simply is not one line: two pinned heads more than a cell
 * apart across the row, or a swung head further off than its own swing reaches.
 * Bending the run to collect them is exactly the thing this shape exists to
 * avoid — and a line that jogged out to one head and back would run beside
 * itself, which is two trenches a cell apart and one trench nobody wanted.
 */
function rowLines(
	f: Frame,
	rows: ReadonlyArray<{ emitters: number[]; bearingDeg: number }>,
	terminals: readonly Terminal[],
	cellM: number
): RowLine[] | null {
	const out: RowLine[] = [];
	for (const row of rows) {
		const members = [...row.emitters].sort(
			(a, b) => alongOf(f, terminals[a].at) - alongOf(f, terminals[b].at) || a - b
		);
		if (members.length === 0) return null;
		const vs = members.map((i) => acrossOf(f, terminals[i].at));
		const pinned = vs.filter((_, k) => terminals[members[k]].reachM <= 0);
		const swung = vs.filter((_, k) => terminals[members[k]].reachM > 0);
		const pool = pinned.length > 0 ? pinned : swung.length > 0 ? swung : vs;
		const v = (Math.min(...pool) + Math.max(...pool)) / 2;
		for (let k = 0; k < members.length; k++) {
			const t = terminals[members[k]];
			// A pinned head is reached by the CELL the line runs through, so half a
			// cell is the whole of its slack; a swung one has its own tail.
			const slack = t.reachM > 0 ? t.reachM : cellM / 2;
			if (Math.abs(vs[k] - v) > slack + EPS_M) return null;
		}
		const us = members.map((i) => alongOf(f, terminals[i].at));
		out.push({ members, v, minU: Math.min(...us), maxU: Math.max(...us) });
	}
	// Across the lawn, in order, so the header is one straight walk down them.
	out.sort((a, b) => a.v - b.v);
	return out;
}

/**
 * One row's pull: the straight run from its seat on the header out to the far
 * end of the row, and nothing else.
 *
 * It is ONE pull, with no vertex in it at all — every head on the row is met
 * sideways as the pipe goes past, which is what {@link rowLines} chose the
 * line's position to guarantee.
 *
 * The far end stops SHORT (T-023-01) where the last head on the row has a
 * swing: that is the one place the pipe can simply stop and let the tail close
 * the gap, so it does, and the saving is measured square — the head stands `dv`
 * off the line, so only `sqrt(reach² - dv²)` of the run is genuinely spare. A
 * pinned head at the end is met at its own place on the line instead.
 *
 * Null where the seat is already the whole of it, or where the line crosses
 * ground no trench may open.
 */
function pullFor(
	fs: FreeSpace,
	f: Frame,
	row: RowLine,
	terminals: readonly Terminal[],
	seat: Vec2,
	outward: 1 | -1,
	cellM: number
): RowPull | null {
	// The line runs from the SEAT, and the seat sits on a cell center — so the
	// line's own cross-position is the seat's, not the one the row was fitted
	// at. Planning it anywhere else would put a pull a quarter-cell off the
	// chain of cells that ends up carrying it, and every measurement downstream
	// — the swing somebody cuts, the taut polyline on the drawing — would then
	// be about a line nobody laid. Where the snap has moved the seat too far for
	// a head to be reached from it, the row keeps its own fitted position and
	// the raster is left to make what it can of the quarter cell.
	const seatV = acrossOf(f, seat);
	const fits = row.members.every((i) => {
		const t = terminals[i];
		const slack = t.reachM > 0 ? t.reachM : cellM / 2;
		return Math.abs(acrossOf(f, terminals[i].at) - seatV) <= slack + EPS_M;
	});
	const v = fits ? seatV : row.v;
	let far: number | null = null;
	let reachM = 0;
	for (const i of row.members) {
		const t = terminals[i];
		const dv = Math.abs(acrossOf(f, t.at) - v);
		// A quarter of a cell kept back out of the swing's own budget: the pipe
		// is planned in the open and laid on a raster, and the chain of cells
		// that carries it can sit a fraction of a cell off the line it was
		// planned as. Spending the swing down to its last centimeter would leave
		// nothing for that, and a head a millimetre out of reach is a run the
		// rasterizer refuses outright.
		const r = Math.max(0, t.reachM - cellM / 4);
		const spare = t.reachM > 0 ? Math.sqrt(Math.max(0, r * r - dv * dv)) : 0;
		const u = alongOf(f, t.at) - outward * spare;
		if (far === null || outward * (u - far) > 0) {
			far = u;
			reachM = t.reachM;
		}
	}
	if (far === null) return null;
	// Never backwards. A row with one head on it, seated half a cell beyond that
	// head, has its whole length inside the swing already — trimming would put
	// the far end behind the seat and draw the pull the wrong way down the lawn.
	// There is no line to cut there: the header itself is the pipe that feeds it.
	if (outward * (far - alongOf(f, seat)) <= EPS_M) return null;
	const end = pointAt(f, far, v);
	if (dist(seat, end) <= EPS_M) return null;
	if (!freeAt(fs, end) || !freeSightline(fs, seat, end)) return null;
	return { path: [end], reachM };
}

// ---------------------------------------------------------------------------
// One comb, in continuous space
// ---------------------------------------------------------------------------

/**
 * One candidate: which end the headers sit on, and the rows hung off them.
 *
 * A zone need not be one comb. A front lawn cut in two by a walk has rows on
 * both pieces, and one straight header cannot span them — it would have to be
 * drawn over the paving, or the rows on the far piece dragged back across it.
 * So the rows are grouped by the ground they cover, each group gets its own
 * header, and the groups are joined ONCE by a single leg over free ground:
 * the same answer the trident's limbs give to the same question.
 */
interface Comb {
	side: 'low' | 'high';
	/** One group per piece of ground, each a header's worth of rows across it. */
	groups: Station[][];
}

/**
 * The rows grouped into the headers that can actually serve them: rows whose
 * ground OVERLAPS along the bearing go on one header, and a row that starts
 * past where every row before it stopped starts a group of its own.
 *
 * A header runs square across the rows at one end of them, so the rows it
 * joins have to end at the same end. Two lawns side by side down one bearing
 * do not: the near lawn's rows stop where the far lawn's begin, and a header
 * sighted across all of them would drag every far row back over the ground in
 * between — a walk, a drive, whatever it is that made two lawns out of one.
 */
function rowGroups(rows: readonly RowLine[]): RowLine[][] {
	const order = [...rows].sort((a, b) => a.minU - b.minU || a.v - b.v);
	const groups: RowLine[][] = [];
	let span = -Infinity;
	for (const row of order) {
		if (groups.length === 0 || row.minU > span + EPS_M) {
			groups.push([row]);
			span = row.maxU;
			continue;
		}
		groups[groups.length - 1].push(row);
		span = Math.max(span, row.maxU);
	}
	// Across the lawn within each group, so every header is one straight walk.
	for (const group of groups) group.sort((a, b) => a.v - b.v);
	return groups;
}

/**
 * Lay the comb with its header on one end of the rows.
 *
 * The header sits at the EXTREME end — the furthest back any row reaches on
 * that side — so every row simply runs on to meet it and the header is one
 * straight cut. On the rectangular lawns this shape is for, every row spans the
 * same ground and that costs nothing at all; where they do not, the extra
 * meters are real, and the duel is what decides whether they are worth it.
 */
function combFor(
	fs: FreeSpace,
	f: Frame,
	rows: readonly RowLine[],
	terminals: readonly Terminal[],
	side: 'low' | 'high',
	grid: GridSpec
): Comb | null {
	const outward: 1 | -1 = side === 'low' ? 1 : -1;
	// Half a cell PAST the outermost head, not level with it. The seat is put
	// back on a cell center and the corner where the header meets a row line is
	// pulled taut when the run is laid (taut.ts) — so a header sighted level
	// with the last head rounds that corner off and leaves the very head it was
	// drawn to reach standing outside the pull. Half a cell is the whole of the
	// snap, and it is the cheapest honest margin there is.
	const margin = grid.cellM / 2;
	const groups: Station[][] = [];
	let cut = 0;
	for (const group of rowGroups(rows)) {
		const extreme =
			side === 'low'
				? Math.min(...group.map((r) => r.minU))
				: Math.max(...group.map((r) => r.maxU));
		// The margin is only taken where there is ground to take it in. Half a
		// cell past the last head of a lawn that ENDS there is half a cell into
		// a walk, and a header sighted down paving is no header at all — so the
		// margin is dropped and the header sits level with the heads instead.
		const off = extreme - (side === 'low' ? margin : -margin);
		const clear = group.every((row) => freeAt(fs, pointAt(f, off, row.v)));
		const uHeader = clear ? off : extreme;
		const stations: Station[] = [];
		for (const row of group) {
			const at = snapped(fs, pointAt(f, uHeader, row.v), grid);
			if (!at) return null;
			// The header is one straight cut, so every seat on it has to be
			// reachable from the one before in a straight line over ground a
			// trench may open.
			const prev = stations[stations.length - 1];
			if (prev && dist(prev.at, at) > EPS_M && !freeSightline(fs, prev.at, at)) return null;
			const line = pullFor(fs, f, row, terminals, at, outward, grid.cellM);
			if (line) cut++;
			stations.push({ at, line });
		}
		if (stations.length === 0) return null;
		groups.push(stations);
	}
	if (groups.length === 0) return null;
	if (cut === 0 && groups.every((g) => g.length < 2)) return null;
	return { side, groups };
}

/** Every leg of a comb as a plain segment, for the reach check. */
function combLegs(comb: Comb): Array<[Vec2, Vec2]> {
	const legs: Array<[Vec2, Vec2]> = [];
	for (const stations of comb.groups) {
		for (let i = 1; i < stations.length; i++) legs.push([stations[i - 1].at, stations[i].at]);
		for (const station of stations) {
			let at = station.at;
			for (const step of station.line?.path ?? []) {
				legs.push([at, step]);
				at = step;
			}
		}
	}
	return legs;
}

/**
 * Does this comb come within reach of everything it has to water?
 *
 * Asked of the CONTINUOUS shape, before a cell of it is traced, for the same
 * reason the trident asks it there: a shape that leaves a head stranded is not
 * an expensive shape, it is not a shape, and rasterizing it to find that out is
 * the one costly way to learn it. The legs joining one group to the next are
 * not modelled — a shape whose only pipe near a head is the leg between two
 * headers is a shape this screen declines.
 */
function reachesEveryone(comb: Comb, terminals: readonly Terminal[], cellM: number): boolean {
	const legs = combLegs(comb);
	for (const t of terminals) {
		const reach = Math.max(t.reachM, cellM / 2);
		let best = Infinity;
		for (const [a, b] of legs) best = Math.min(best, distToSegment(t.at, a, b));
		if (best > reach + EPS_M) return false;
	}
	return true;
}

/**
 * The whole comb as a tree of continuous runs: the approach from the source,
 * the header, and each row line out of its own seat.
 *
 * Rooted at the source and grown outward, which is the shape
 * {@link emitOpenTree} traces: every leg starts where its parent stopped, so
 * the raster can hang one cell chain off another and the bands come out right.
 */
function combTree(
	fs: FreeSpace,
	sourceAnchor: Vec2,
	comb: Comb,
	approach: ((to: Vec2) => Vec2[] | null) | null
): OpenTree | null {
	const nodes: OpenNode[] = [{ at: sourceAnchor, parent: -1, path: [], costM: 0, terminal: false }];
	const grow = (parent: number, to: Vec2): number | null => {
		const from = nodes[parent].at;
		if (dist(from, to) <= EPS_M) return parent;
		const path = freePath(fs, from, to);
		if (!path) return null;
		nodes.push({
			at: to,
			parent,
			path: path.points.map((p) => [p[0], p[1]] as Vec2),
			costM: path.costM,
			terminal: false
		});
		return nodes.length - 1;
	};

	/**
	 * One leg laid EXACTLY where this router planned it — the straight line and
	 * nothing else.
	 *
	 * Not {@link freePath}: that finds the cheapest way from one point to
	 * another, and cheapest on this ground means hugging a plot edge for the
	 * following discount (freespace.ts). A row line has no interest in being
	 * cheap that way. It is one straight pull down a row of heads, the ground
	 * under it has already been sighted clear ({@link pullFor},
	 * {@link combFor}), and letting the pathfinder bow it out to the lawn's edge
	 * and back would leave the heads it is for stranded in the middle.
	 */
	const growStraight = (parent: number, out: readonly Vec2[], reachM = 0): number | null => {
		const points: Vec2[] = [nodes[parent].at];
		for (const step of out) {
			if (dist(points[points.length - 1], step) <= EPS_M) continue;
			points.push([step[0], step[1]]);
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

	/** One leg laid ALONG a polyline somebody else already found. */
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

	/** Lay one group: the approach or joining leg in, the header, and the pulls. */
	const layGroup = (stations: readonly Station[], from: number, entry: number): boolean => {
		const seats = stations.map((st) => st.at);
		const entryNode =
			from === 0 && approach
				? growAlong(0, approach(seats[entry]), seats[entry])
				: grow(from, seats[entry]);
		if (entryNode === null) return false;
		const seatNode: number[] = new Array(seats.length).fill(-1);
		seatNode[entry] = entryNode;
		for (let i = entry - 1; i >= 0; i--) {
			const next = growStraight(seatNode[i + 1], [seats[i]]);
			if (next === null) return false;
			seatNode[i] = next;
		}
		for (let i = entry + 1; i < seats.length; i++) {
			const next = growStraight(seatNode[i - 1], [seats[i]]);
			if (next === null) return false;
			seatNode[i] = next;
		}
		for (let i = 0; i < seats.length; i++) {
			const line = stations[i].line;
			if (!line) continue;
			if (growStraight(seatNode[i], line.path, line.reachM) === null) return false;
		}
		return true;
	};

	// The nearest group first, rooted where the water arrives — with a borrowed
	// approach in hand that is where THAT run really comes in, not how the crow
	// flies from the valve. Then each further group joined ONCE, by a single leg
	// from the nearest thing already in the tree, which is the whole rule about
	// a zone in pieces.
	const pending = comb.groups.map((_, i) => i);
	const placed: number[] = [];
	while (pending.length > 0) {
		let bestGroup = -1;
		let bestSeat = 0;
		let bestFrom = 0;
		let bestM = Infinity;
		for (const gi of pending) {
			const seats = comb.groups[gi].map((st) => st.at);
			for (let i = 0; i < seats.length; i++) {
				if (placed.length === 0) {
					const line = approach ? approach(seats[i]) : null;
					const m = line
						? polylineLength(line) + dist(line[line.length - 1], seats[i])
						: dist(sourceAnchor, seats[i]);
					if (m < bestM - EPS_M) {
						bestM = m;
						bestGroup = gi;
						bestSeat = i;
						bestFrom = 0;
					}
					continue;
				}
				for (let n = 0; n < nodes.length; n++) {
					const m = dist(nodes[n].at, seats[i]);
					if (m < bestM - EPS_M) {
						bestM = m;
						bestGroup = gi;
						bestSeat = i;
						bestFrom = n;
					}
				}
			}
		}
		if (bestGroup < 0) return null;
		if (!layGroup(comb.groups[bestGroup], placed.length === 0 ? 0 : bestFrom, bestSeat))
			return null;
		placed.push(bestGroup);
		pending.splice(pending.indexOf(bestGroup), 1);
	}
	return { nodes };
}

/**
 * How much of `line` is laid ON one of the rows — within half a cell of a row's
 * own line, along the ground that row's pull covers, meters.
 *
 * The borrowed approach is a walk the GRID router already laid, and on a long
 * thin lawn that walk usually comes in down a row, because a row is where the
 * heads are. Rooting the comb on the far end of that row then lays the same
 * ground twice: the approach runs the length of the lawn, the row's own pull
 * runs straight back down it, and what the raster makes of the two is one run
 * with a stub hanging off the end of it. So the overlap is measured before a
 * cell is traced, and an approach that lays a row twice is not borrowed at all
 * — this router plans its own over free ground instead.
 */
function alongRowsM(
	line: readonly Vec2[],
	f: Frame,
	rows: readonly RowLine[],
	cellM: number
): number {
	let total = 0;
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1];
		const b = line[i];
		const ua = alongOf(f, a);
		const ub = alongOf(f, b);
		const va = acrossOf(f, a);
		const vb = acrossOf(f, b);
		// Square across a row is not "down" it, however close it passes.
		if (Math.abs(ub - ua) <= Math.abs(vb - va)) continue;
		for (const row of rows) {
			if (Math.abs(va - row.v) > cellM / 2 || Math.abs(vb - row.v) > cellM / 2) continue;
			const lo = Math.max(Math.min(ua, ub), row.minU);
			const hi = Math.min(Math.max(ua, ub), row.maxU);
			if (hi > lo) total += hi - lo;
		}
	}
	return total;
}

// ---------------------------------------------------------------------------
// routeRowLines
// ---------------------------------------------------------------------------

/**
 * Lay one supply run as row lines: one straight pull down each row of heads,
 * and one header joining their ends.
 *
 * Both header sides are built, traced onto the raster and priced by the same
 * pass-aware {@link installerScore} the selector uses; the cheaper comes back,
 * and a tie goes to the low side, which is the first candidate.
 *
 * Null where this shape is not an answer for this ground: nothing to water, no
 * yard to read the ground off, no rows handed over, rows that do not cover
 * every head on the run, rows that are not parallel to one another, a head
 * further off its row's line than its swing reaches, a leg over ground no
 * trench may open, or anything the raster then refuses.
 */
export function routeRowLines(input: DripInput, opts: RowLineOptions = {}): DripNetwork | null {
	const yard = opts.yard ?? input.yard;
	if (!yard) return null;
	const rows = input.headRows;
	if (!rows || rows.length === 0) return null;
	const { grid, passable } = input;
	const { cols, rows: gridRows, cellM } = grid;
	if (input.emitters.length === 0) return null;
	const inGrid = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < gridRows;
	if (!inGrid(input.source.col, input.source.row)) return null;
	if (!passable[input.source.row * cols + input.source.col]) return null;

	// Every head on this run has to stand in a row, or the rows are not the
	// structure of this run and a comb built from them would leave heads with no
	// pipe. The trident and the Steiner tree both answer for the whole run;
	// so does this, or it does not answer at all.
	const covered = new Set<number>();
	for (const row of rows)
		for (const i of row.emitters) {
			if (!Number.isInteger(i) || i < 0 || i >= input.emitters.length) return null;
			covered.add(i);
		}
	if (covered.size !== input.emitters.length) return null;

	// One header means one bearing. Rows of one lawn share their frame exactly;
	// two lawns in one zone need not, and a header raked across rows at two
	// angles is not the shape this module claims to lay.
	const bearingDeg = fold180(rows[0].bearingDeg);
	for (const row of rows)
		if (Math.abs(fold180(row.bearingDeg) - bearingDeg) > ROW_BEARING_TOLERANCE_DEG) return null;

	const fs = freeSpaceFor(yard, {
		cellM,
		...(input.surfaceCross === true ? { surfaceCross: true } : {}),
		...(input.grainWeight === undefined ? {} : { grainWeight: input.grainWeight }),
		...(input.risk === undefined ? {} : { riskFactor: input.risk.factor })
	});
	const sourceAt = centerOf(grid, input.source.col, input.source.row);
	const sourceAnchor = anchorFor(fs, sourceAt, cellM);
	if (!sourceAnchor) return null;

	// The terminals, read exactly as the free-space router and the trident read
	// them — in the input's own order, because that is the order the rows index.
	const terminals: Terminal[] = [];
	const trueAt = new Map<string, Vec2>();
	for (const e of input.emitters) {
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

	const f = frameFor(bearingDeg);
	const lines = rowLines(f, rows, terminals, cellM);
	if (!lines) return null;

	const openOpts: OpenRouteOptions = {
		yard,
		maxBands: opts.maxBands ?? input.maxBands,
		gate: opts.gate ?? input.portals ?? null
	};
	// The borrowed approach, remembered per seat it is asked about: both
	// candidates ask for the same handful of them, and walking the run back and
	// pulling it taut is the dearest thing in this router.
	const walked = new Map<string, Vec2[] | null>();
	const approachAt = opts.approach
		? (to: Vec2): Vec2[] | null => {
				const key = `${to[0]},${to[1]}`;
				if (!walked.has(key)) walked.set(key, borrowedApproach(opts.approach!, to, yard));
				return walked.get(key)!;
			}
		: null;

	/**
	 * The approach as this shape will actually use it: borrowed where the walk
	 * comes in off the rows, and planned fresh over free ground where it comes
	 * in down one of them (see {@link alongRowsM}). The fresh plan is only the
	 * FIRST choice there — where the raster cannot carry it, the borrowed walk
	 * is laid after all, because a run with a doubled row is still a run and no
	 * run at all is not.
	 */
	const approachOrder = (comb: Comb): Array<((to: Vec2) => Vec2[] | null) | null> => {
		if (!approachAt) return [null];
		const worst = comb.groups.flat().reduce((most, st) => {
			const walk = approachAt(st.at);
			return walk ? Math.max(most, alongRowsM(walk, f, lines, cellM)) : most;
		}, 0);
		return worst > cellM ? [null, approachAt] : [approachAt];
	};

	let best: DripNetwork | null = null;
	let bestScore = Infinity;
	let bestDoubleM = Infinity;
	for (const side of ['low', 'high'] as const) {
		const comb = combFor(fs, f, lines, terminals, side, grid);
		if (!comb) continue;
		if (!reachesEveryone(comb, terminals, cellM)) continue;
		const pulls = comb.groups.flat().filter((st) => st.line).length;
		const said =
			`row lines: one straight pull down each of ${lines.length} head ` +
			`${lines.length === 1 ? 'row' : 'rows'} on bearing ${bearingDeg.toFixed(1)}°, ` +
			`${pulls} of them cut, with the header along their ${side === 'low' ? 'near' : 'far'} ends`;
		for (const approach of approachOrder(comb)) {
			const tree = combTree(fs, sourceAnchor, comb, approach);
			if (!tree) continue;
			const net = emitOpenTree(tree, input, openOpts, trueAt, (deepest, cellCount, tautM) => [
				said,
				`${cellCount} pipe cells, ${tautM.toFixed(2)} m laid, deepest band ${deepest}/${input.maxBands}`,
				'the rows come from the head layout itself (heads.ts `HeadRow`), so no connector ever ' +
					'tees into the middle of a row this router did not know was there',
				`each line is held THROUGH the heads' swing disks, so a row a hand's width off true is ` +
					'still one pull and the flexible tail closes the rest (T-023-01)',
				'the grid is the validator here, not the router: the cells carry the tree, the bands ' +
					'and the diggability, and the polylines are what gets built',
				'deterministic: no rng, no sampling, no restarts — one input, one network'
			]);
			if (!net) continue;
			const score = installerScore(
				net,
				input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
				input.openGround,
				undefined,
				undefined,
				yard
			);
			// Which end the header sits on decides where the water ARRIVES on this
			// comb, and a header at the far end can make the approach cross the
			// whole lawn only for the first row line to come straight back down
			// it. Two trenches a cell apart is one trench nobody wanted, and the
			// price list charges it by the pair of cells — far too little to stop
			// a stretch like that on its own. So the doubling is read off the laid
			// run and the side that does less of it wins whatever it prices; the
			// bill decides between sides that double back the same.
			const doubleM = selfParallelStretches(net, { yard })[0]?.meters ?? 0;
			const better =
				doubleM < bestDoubleM - 1e-9 ||
				(Math.abs(doubleM - bestDoubleM) <= 1e-9 && score < bestScore - 1e-9);
			if (better) {
				best = net;
				bestScore = score;
				bestDoubleM = doubleM;
			}
			break; // the first approach the raster carries is this side's answer
		}
	}
	return best;
}
