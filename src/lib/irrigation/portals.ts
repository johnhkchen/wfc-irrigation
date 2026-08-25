/**
 * One way in: where a zone's supply crosses into the ground it waters.
 *
 * A router left to itself grows a tree toward whatever it is reaching for, and
 * on a wide lawn that means it walks in from the valve two and three times
 * over — one approach per cluster of heads, near-parallel runs a meter apart,
 * each breaking the turf on its own. Nobody installs a lawn that way. An
 * installer brings ONE pipe across the edge of the grass and branches once he
 * is inside it, because the expensive thing is not the tubing, it is the cut
 * across the boundary and the second trench beside the first.
 *
 * So the crossing is decided BEFORE the run is routed, and then enforced by
 * the router rather than hoped for afterwards. Two pieces:
 *
 * - **The areas.** A zone is plots, and plots are ground: {@link zoneAreas}
 *   rasters the zone's plots onto the routing grid and cuts what may be dug
 *   into connected areas. A lawn split down the middle by a paved walk is two
 *   areas and honestly needs two pipes; an L-shaped lawn wrapping a patio is
 *   one area and needs one.
 *
 * - **The portal.** {@link planPortals} picks, per area, the single boundary
 *   cell the pipe crosses at: the one minimizing the hops it takes to walk
 *   there from the valve OUTSIDE the zone, plus the worst path from it to
 *   anything inside the area that wants water. Ties go to the lowest row-major
 *   cell index, so the same yard picks the same portal every time. Near-side
 *   entries win the first term, middle-of-the-edge entries win the second, and
 *   the sum is what an installer is actually trading off.
 *
 * {@link PortalGate} is the answer in the form the deterministic router reads
 * (steiner.ts): a per-cell area id and one portal cell per area. The router
 * refuses any step that would take pipe INTO an area anywhere else, in the
 * greedy build and in the refinement sweeps alike, so a run cannot pick up a
 * second entrance later. Coming out is free — a run that pops off the lawn to
 * feed a head standing on its edge has not opened a second way in, and on a
 * half-meter raster whether that head's own cell counts as on the grass is the
 * raster's opinion rather than the installer's. What the rule forbids is
 * coming BACK.
 *
 * An area with nothing in it to water is gated shut rather than given a
 * portal — a run has no business inside ground this zone is not watering.
 *
 * The gate is a fallback, not a first move. `routeSupply` lays every run FREE
 * first and asks {@link crossesOnce} whether it already came onto the ground
 * once, which is usually the answer; only the run that walked in twice is laid
 * again under the gate. That is what keeps the rule from costing meters on the
 * runs it has nothing to say about. Where even the gated run cannot be laid,
 * the free one ships with the reason in its notes: a plan that refuses the
 * yard is worse than one that crosses twice and admits it.
 *
 * {@link boundaryCrossings} reads a finished network back and reports every
 * cell its pipe crosses into one of those areas at, which is what a test
 * walks.
 *
 * Pure and framework-free TS: meters, y down, no DOM, no `Math.random` — the
 * same zone always picks the same portal.
 */
import { pointInRing } from './geometry';
import type { DripCell, DripNetwork, GridSpec, Vec2, Yard } from './types';
import { E, N, S, W } from './types';
import type { DripInput } from './wfc';

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/** The area id of ground this zone does not water: no gate, nothing to cross. */
export const OUTSIDE = 0;

/** A portal slot saying "no one cell can serve this area" — cross it anywhere. */
export const OPEN_AREA = -2;

/** A portal slot saying "nothing in here wants water" — cross it nowhere. */
export const SEALED_AREA = -1;

/** The zone's ground, cut into the pieces a pipe can actually get around inside. */
export interface ZoneAreas {
	/**
	 * Area id per cell, row-major (`r * cols + c`): 1..{@link ZoneAreas.count}
	 * inside one of the zone's areas, {@link OUTSIDE} everywhere else —
	 * including cells inside a zone plot that nothing may dig, since a pipe
	 * cannot be there and cannot cross there either.
	 */
	areaOf: Int32Array;
	/** How many separate areas the zone's diggable ground falls into. */
	count: number;
}

/**
 * Cut a zone's plots into diggable areas on a routing grid.
 *
 * A cell belongs to the zone when its center lands in one of the zone's plots
 * and the passability mask says a pipe may be there; areas are the
 * 4-connected components of those cells, numbered in row-major order of their
 * first cell so two runs on one yard agree about which area is which.
 *
 * The cells a run's own terminals stand in are folded in afterwards by
 * {@link planPortals} — see the note there about the edge of the grass.
 */
export function zoneAreas(
	grid: GridSpec,
	passable: Uint8Array,
	yard: Yard,
	plotIds: readonly string[]
): ZoneAreas {
	const { cols, rows, cellM, origin } = grid;
	const n = cols * rows;
	const inZone = new Uint8Array(n);
	for (const plot of yard.plots) {
		if (!plotIds.includes(plot.id)) continue;
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const i = r * cols + c;
				if (!passable[i] || inZone[i]) continue;
				const p: Vec2 = [origin[0] + (c + 0.5) * cellM, origin[1] + (r + 0.5) * cellM];
				if (pointInRing(p, plot.ring)) inZone[i] = 1;
			}
	}

	const areaOf = new Int32Array(n);
	const queue = new Int32Array(n);
	let count = 0;
	for (let seed = 0; seed < n; seed++) {
		if (!inZone[seed] || areaOf[seed] !== OUTSIDE) continue;
		const id = ++count;
		areaOf[seed] = id;
		let head = 0,
			tail = 0;
		queue[tail++] = seed;
		while (head < tail) {
			const i = queue[head++];
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
				const j = nr * cols + nc;
				if (!inZone[j] || areaOf[j] !== OUTSIDE) continue;
				areaOf[j] = id;
				queue[tail++] = j;
			}
		}
	}
	return { areaOf, count };
}

/** Which cell one of a zone's areas is entered at, and what that cost. */
export interface PortalChoice {
	/** The area this is the way into. */
	area: number;
	/** Row-major index of the portal cell, or -1 where the area is sealed. */
	cell: number;
	col: number;
	row: number;
	/** Hops from the source to the portal without setting foot in the zone. */
	approachCells: number;
	/** Hops from the portal to the area's farthest thirsty cell, inside it. */
	worstInAreaCells: number;
	/** Plain words for the plan's notes. */
	why: string;
}

/** The crossing rule one run is routed under. */
export interface PortalGate {
	/** Area id per cell, row-major — {@link ZoneAreas.areaOf}. */
	areaOf: Int32Array;
	/**
	 * The one cell each area may be crossed at, indexed by area id (slot 0 is
	 * unused). {@link SEALED_AREA} seals it: no step may cross its edge at all,
	 * which is what an area with nothing to water gets. {@link OPEN_AREA} leaves
	 * it uncontrolled, the honest fallback where no one cell can serve it. A gate is
	 * only ever read by the deterministic router, which refuses every crossing
	 * step that is not exactly this cell.
	 */
	portalOf: Int32Array;
	/** The choices behind it, area order — what to tell a person reading the plan. */
	choices: PortalChoice[];
	/** What a person should know about this gate, in plain words. */
	notes: string[];
}

/**
 * The same input with no crossing rule on it — the run as it would have been
 * laid before T-016-01.
 *
 * Every arm that measures something ELSE about a run (a price list, a turn
 * cost, the sampler against the router) takes its input through here, because
 * a rule that re-routes only the arm that happens to break it would have the
 * two arms answering different questions.
 */
export function withoutGate(input: DripInput): DripInput {
	const free = { ...input };
	delete free.portals;
	return free;
}

/** Breadth-first hop counts over the cells `open` allows, from `starts`. */
function hops(
	cols: number,
	rows: number,
	open: (i: number) => boolean,
	starts: readonly number[]
): Int32Array {
	const n = cols * rows;
	const dist = new Int32Array(n).fill(-1);
	const queue = new Int32Array(n);
	let head = 0,
		tail = 0;
	for (const s of starts)
		if (s >= 0 && s < n && dist[s] < 0 && open(s)) {
			dist[s] = 0;
			queue[tail++] = s;
		}
	while (head < tail) {
		const i = queue[head++];
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
			const j = nr * cols + nc;
			if (dist[j] >= 0 || !open(j)) continue;
			dist[j] = dist[i] + 1;
			queue[tail++] = j;
		}
	}
	return dist;
}

/**
 * Pick the one cell each of a zone's areas is fed through.
 *
 * The score is the criterion in one line: **hops from the valve to the portal,
 * walked outside the zone, plus the worst hop count from the portal to
 * anything inside the area that wants water.** The first term is what the
 * approach costs, the second is what the branching inside costs, and an entry
 * that wins one by wrecking the other is not the entry an installer picks.
 * The lowest row-major index breaks a tie, so the choice never depends on
 * which order the cells were walked in.
 *
 * An area holding nothing to water is sealed (portal -1): a run has no
 * business crossing ground this zone is not watering. An area whose thirsty
 * cells cannot all be reached from any single boundary cell — a lawn a
 * keep-out cuts in half after the areas were cut — is left OPEN with the
 * reason in `notes`, because refusing a zone outright is a worse answer than
 * crossing it twice and saying so.
 */
export function planPortals(input: DripInput, areas: ZoneAreas): PortalGate {
	const { cols, rows } = input.grid;
	const { areaOf, count } = areas;
	const passable = input.passable;
	const portalOf = new Int32Array(count + 1).fill(SEALED_AREA);
	const choices: PortalChoice[] = [];
	const notes: string[] = [];

	const srcI = input.source.row * cols + input.source.col;
	// Thirsty cells, per area — a cell that has to be pipe is what the portal
	// is being chosen for.
	const wanted: number[][] = Array.from({ length: count + 1 }, () => []);
	for (const e of input.emitters) {
		const i = e.row * cols + e.col;
		const a = areaOf[i];
		if (a !== OUTSIDE) wanted[a].push(i);
	}

	// The run starts inside one of the zone's own areas — a valve box standing
	// on the grass it feeds. There is no crossing to choose: the pipe is
	// already in.
	const sourceArea = areaOf[srcI] ?? OUTSIDE;
	if (sourceArea !== OUTSIDE)
		notes.push(
			`the valve for ${input.zoneId} already stands inside the ground it waters, so that ` +
				`area has no boundary for its own supply to cross`
		);

	// How far the valve is from every candidate, walked WITHOUT entering the
	// zone: one fan-out over the ground outside it answers every candidate at
	// once, and a candidate is one step further than the outside cell beside it.
	// The valve's own cell is always walkable even where it stands on the grass
	// it feeds — leaving is free, and a run has to start somewhere.
	const outside = hops(
		cols,
		rows,
		(i) => i === srcI || (passable[i] === 1 && areaOf[i] === OUTSIDE),
		[srcI]
	);

	for (let area = 1; area <= count; area++) {
		if (area === sourceArea) {
			// The pipe starts inside: there is no way in to choose, and the valve's
			// own cell is the one place the run may cross back in if it ever leaves.
			portalOf[area] = srcI;
			choices.push({
				area,
				cell: srcI,
				col: srcI % cols,
				row: (srcI / cols) | 0,
				approachCells: 0,
				worstInAreaCells: 0,
				why: 'the valve stands in this area already, so its supply crosses nothing to get in'
			});
			continue;
		}
		if (wanted[area].length === 0) {
			choices.push({
				area,
				cell: -1,
				col: -1,
				row: -1,
				approachCells: -1,
				worstInAreaCells: -1,
				why: 'nothing in this area wants water, so no pipe crosses into it at all'
			});
			continue;
		}

		let best = -1;
		let bestScore = Infinity;
		let bestApproach = -1;
		let bestWorst = -1;
		for (let i = 0; i < areaOf.length; i++) {
			if (areaOf[i] !== area || !passable[i]) continue;
			// A portal is a cell of the area that can be stepped into from
			// outside it — its own edge, read off the grid rather than the ring.
			let approach = Infinity;
			const c = i % cols,
				r = (i / cols) | 0;
			for (let d = 0; d < 4; d++) {
				const nc = c + DC[d],
					nr = r + DR[d];
				if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
				const j = nr * cols + nc;
				if (areaOf[j] !== OUTSIDE || outside[j] < 0) continue;
				if (outside[j] + 1 < approach) approach = outside[j] + 1;
			}
			if (!Number.isFinite(approach)) continue;

			// What branching inside costs from here: the worst of this area's own
			// thirsty cells, walked only over the area.
			const inside = hops(cols, rows, (k) => areaOf[k] === area, [i]);
			let worst = 0;
			let reachedAll = true;
			for (const w of wanted[area]) {
				if (inside[w] < 0) {
					reachedAll = false;
					break;
				}
				if (inside[w] > worst) worst = inside[w];
			}
			if (!reachedAll) continue;

			const score = approach + worst;
			// Ties by lowest row-major index: `i` climbs, so the first cell to
			// reach a score keeps it.
			if (score < bestScore) {
				bestScore = score;
				best = i;
				bestApproach = approach;
				bestWorst = worst;
			}
		}

		if (best < 0) {
			// No single cell of this area reaches everything thirsty in it. Leave
			// it open rather than refuse the zone, and say why.
			portalOf[area] = OPEN_AREA;
			choices.push({
				area,
				cell: -1,
				col: -1,
				row: -1,
				approachCells: -1,
				worstInAreaCells: -1,
				why: 'no one boundary cell of this area reaches everything in it that wants water'
			});
			notes.push(
				`area ${area} of ${input.zoneId} has no single way in that reaches all ` +
					`${wanted[area].length} of its thirsty cells, so its edge is left uncontrolled`
			);
			continue;
		}

		portalOf[area] = best;
		choices.push({
			area,
			cell: best,
			col: best % cols,
			row: (best / cols) | 0,
			approachCells: bestApproach,
			worstInAreaCells: bestWorst,
			why:
				`${bestApproach} cells from the valve to the edge plus ${bestWorst} cells to the ` +
				`farthest thing it waters — the cheapest way in for its ${wanted[area].length} thirsty cells`
		});
	}

	if (count > 0)
		notes.push(
			`one way in: ${input.zoneId} waters ${count} ` +
				`${count === 1 ? 'area' : 'separate areas'}, and its supply crosses into ` +
				`${count === 1 ? 'it' : 'each of them'} at exactly one cell`
		);
	return { areaOf, portalOf, choices, notes };
}

/**
 * The gate for one zone's supply run, or null where there is nothing to gate:
 * the zone owns no diggable ground on this grid.
 */
export function portalGateFor(
	input: DripInput,
	yard: Yard,
	plotIds: readonly string[]
): PortalGate | null {
	const areas = zoneAreas(input.grid, input.passable, yard, plotIds);
	if (areas.count === 0) return null;
	return planPortals(input, areas);
}

/**
 * Whether the pipe may run ONWARDS from cell `i` into cell `j` — `i` the cell
 * nearer the valve, `j` the one the run is reaching for.
 *
 * The rule is about coming IN, not about going out. Entering an area is
 * allowed at its portal and nowhere else, and never at all where the area is
 * {@link SEALED_AREA}; an {@link OPEN_AREA} is entered anywhere, which is what
 * {@link planPortals} falls back to when no one cell can serve it. LEAVING is
 * always free, because a run that pops out of the lawn to feed a head standing
 * on its edge has not opened a second way in — and on a half-meter raster,
 * whether that head's own cell counts as on the grass is the raster's opinion,
 * not the installer's. What the rule forbids is coming back: a run that leaves
 * and re-enters is entering twice, and the second entry is gated like any
 * other.
 */
export function gateAllows(gate: PortalGate, i: number, j: number): boolean {
	const into = gate.areaOf[j];
	if (into === OUTSIDE || into === gate.areaOf[i]) return true;
	const portal = gate.portalOf[into];
	if (portal === SEALED_AREA) return false;
	return portal < 0 || portal === j;
}

/** One cell a network's pipe crosses into one of the zone's areas at. */
export interface BoundaryCrossing {
	/** The area being entered. */
	area: number;
	col: number;
	row: number;
	/** How many pieces of pipe enter the area at this cell — always 1 in a tree. */
	edges: number;
}

/**
 * Every cell a finished network's pipe crosses INTO one of the zone's areas
 * at, area order then row-major.
 *
 * This is the audit behind the rule, and it reads the network rather than the
 * router: a pipe that got onto the lawn some other way still shows up here.
 * Direction is read off the bands — a cell's parent is its neighbour one band
 * nearer the source — and only the inward step counts, exactly as
 * {@link gateAllows} prices it.
 */
export function boundaryCrossings(net: DripNetwork, areaOf: Int32Array): BoundaryCrossing[] {
	const { cols } = net.grid;
	const byCell = new Map<number, DripCell>();
	for (const cell of net.cells) byCell.set(cell.row * cols + cell.col, cell);

	const at = new Map<number, BoundaryCrossing>();
	for (const cell of net.cells) {
		const i = cell.row * cols + cell.col;
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			const nc = cell.col + DC[d],
				nr = cell.row + DR[d];
			if (nc < 0 || nc >= cols || nr < 0) continue;
			const j = nr * cols + nc;
			const child = byCell.get(j);
			// Downstream only: the neighbour one band further from the valve.
			if (!child || child.band !== cell.band + 1) continue;
			const into = areaOf[j] ?? OUTSIDE;
			if (into === OUTSIDE || into === (areaOf[i] ?? OUTSIDE)) continue;
			tally(at, cols, j, into);
		}
	}
	return [...at.values()].sort(
		(x, y) => x.area - y.area || x.row * cols + x.col - (y.row * cols + y.col)
	);
}

function tally(at: Map<number, BoundaryCrossing>, cols: number, i: number, area: number): void {
	const found = at.get(i);
	if (found) {
		found.edges++;
		return;
	}
	at.set(i, { area, col: i % cols, row: (i / cols) | 0, edges: 1 });
}

/**
 * Whether a network already obeys the rule: at most one way into each piece of
 * ground the zone waters.
 *
 * This is asked of the UNGATED route first, and it is usually true — a run
 * that walks onto the grass once because that was the cheapest thing to do
 * needs no constraint, and re-routing it under one could only cost meters. The
 * gate is for the runs that answer no.
 */
export function crossesOnce(net: DripNetwork, gate: PortalGate): boolean {
	return crossingsByArea(net, gate).every((cells) => cells <= 1);
}

/**
 * How many distinct cells a network crosses into each of a gate's areas at,
 * indexed by area id (slot 0 is always 0).
 */
export function crossingsByArea(net: DripNetwork, gate: PortalGate): number[] {
	const per = new Array<number>(gate.portalOf.length).fill(0);
	for (const crossing of boundaryCrossings(net, gate.areaOf)) per[crossing.area]++;
	return per;
}
