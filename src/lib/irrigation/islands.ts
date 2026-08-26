/**
 * Islands: the pockets of dirt a slab cuts the yard into.
 *
 * A pipe is buried, and buried ground is `diggableMask` (keep-out.ts). On an
 * ordinary yard that mask is one connected piece and nobody has to think about
 * it. On a concrete-partitioned lot it is not: the driveway, the patio and the
 * path between them cut the diggable ground into separate pockets, and a run
 * leaving the bib in one pocket has no route to the next. Neither does the
 * WIRE, which is trenched in the same ditch beside the pipe.
 *
 * So an ISLAND is a connected component (4-neighbor) of the diggable mask, and
 * it is the unit the planner has to plan: its own tap, its own valves, its own
 * timer, its own everything. This module says where the islands are, which tap
 * stands on which one, and which piece of which zone falls on which — and
 * nothing more. It routes nothing and decides nothing about water.
 *
 * The independence is BY CONSTRUCTION rather than by rule. Every router in
 * this folder walks diggable cells and only diggable cells, so a supply run
 * that started on one island cannot arrive on another however hard it searches
 * — there is no path of diggable cells between them. `assertIslandBound`
 * re-asks that of a finished plan rather than trusting it.
 *
 * Pure, framework-free TS. Meters, y down (see types.ts).
 */
import { pointInRing } from './geometry';
import { diggableMask } from './keep-out';
import { yardTaps } from './supply';
import type { GridSpec, Hydrozone, Plot, Tap, Vec2, Yard } from './types';

/** One connected pocket of ground a pipe may be buried in. */
export interface Island {
	/** `island-1`, `island-2` — numbered in row-major order of their first cell. */
	id: string;
	/** Its position in {@link IslandMap.list}, from 0. */
	index: number;
	/** Diggable cells it holds. */
	cells: number;
	/** What that comes to on the ground, square meters. */
	areaM2: number;
	/** Center of its cells, plan meters — a place to point at, not a feed point. */
	centroid: Vec2;
	/** The taps standing on it, by their index in `yardTaps(yard)`, ascending. */
	tapIndexes: number[];
}

/** One zone's share of one island: the plots of it that fall on that ground. */
export interface ZonePortion {
	/** The zone this came off, by its original id. */
	sourceZoneId: string;
	islandId: string;
	/**
	 * The zone as the planner should see it. Where the whole zone lands on one
	 * island this IS the original object, identity and all, so a one-island
	 * yard is planned from exactly the zones it was handed. Where the zone
	 * spans two, each portion is its own entry with its own id and a name that
	 * says which patch it is: "Herb bed — west patch".
	 */
	zone: Hydrozone;
	/** True where {@link ZonePortion.zone} is a fresh split rather than the original. */
	split: boolean;
}

/** Every island of one yard, and what stands on each. */
export interface IslandMap {
	/** The raster the components were found on. */
	grid: GridSpec;
	/** Island index per cell, row-major; `-1` where nothing may be dug. */
	at: Int32Array;
	/** The islands, `island-1` first. */
	list: Island[];
	/**
	 * Island id per tap, indexed as `yardTaps(yard)` — the island the tap's own
	 * cell belongs to, or the nearest diggable cell's where the tap itself
	 * stands on hard standing (a bib on the house wall is the ordinary case).
	 * `null` only where the whole yard is off limits.
	 */
	tapIslands: (string | null)[];
	/** Every zone's share of every island it reaches, in zone order then island order. */
	portions: ZonePortion[];
}

/** The zones a plan should actually be built from, in {@link IslandMap.portions} order. */
export function portionZones(map: IslandMap): Hydrozone[] {
	return map.portions.map((p) => p.zone);
}

/** The portions that fall on one island, in map order. */
export function portionsOn(map: IslandMap, islandId: string): ZonePortion[] {
	return map.portions.filter((p) => p.islandId === islandId);
}

/** The island a tap stands on, or null where there is no diggable ground at all. */
export function islandOfTap(map: IslandMap, tapIndex: number): Island | null {
	const id = map.tapIslands[tapIndex];
	return id === null ? null : (map.list.find((i) => i.id === id) ?? null);
}

/** Center of a cell on any raster, plan meters. */
function centerOf(grid: GridSpec, col: number, row: number): Vec2 {
	return [grid.origin[0] + (col + 0.5) * grid.cellM, grid.origin[1] + (row + 0.5) * grid.cellM];
}

/**
 * Which island a point falls on: the one holding its own cell, or — where the
 * point is on hard standing, which is where taps usually are — the one holding
 * the nearest diggable cell. Ties go to the lowest cell index, so the answer
 * never depends on scan order.
 */
export function islandAt(map: IslandMap, p: Vec2): Island | null {
	const { grid, at } = map;
	const col = Math.floor((p[0] - grid.origin[0]) / grid.cellM);
	const row = Math.floor((p[1] - grid.origin[1]) / grid.cellM);
	if (col >= 0 && row >= 0 && col < grid.cols && row < grid.rows) {
		const label = at[row * grid.cols + col];
		if (label >= 0) return map.list[label];
	}
	let best = -1;
	let bestD = Infinity;
	for (let i = 0; i < at.length; i++) {
		if (at[i] < 0) continue;
		const c = centerOf(grid, i % grid.cols, (i / grid.cols) | 0);
		const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
		if (d < bestD - 1e-12) {
			bestD = d;
			best = i;
		}
	}
	return best < 0 ? null : map.list[at[best]];
}

/** Straight-line meters from a point to the nearest cell of an island. */
export function distanceToIsland(map: IslandMap, island: Island, p: Vec2): number {
	const { grid, at } = map;
	let best = Infinity;
	for (let i = 0; i < at.length; i++) {
		if (at[i] !== island.index) continue;
		const c = centerOf(grid, i % grid.cols, (i / grid.cols) | 0);
		best = Math.min(best, Math.hypot(c[0] - p[0], c[1] - p[1]));
	}
	return best;
}

/**
 * The tap nearest an island that has none, and how far off it is as the crow
 * flies — which is the only way it is near, because the ground between is
 * slab. Null where the yard has no taps at all.
 */
export function nearestTapTo(
	map: IslandMap,
	island: Island,
	taps: readonly Tap[]
): { tap: Tap; index: number; straightM: number } | null {
	let best: { tap: Tap; index: number; straightM: number } | null = null;
	for (let i = 0; i < taps.length; i++) {
		const straightM = distanceToIsland(map, island, taps[i].at);
		if (!best || straightM < best.straightM - 1e-12) best = { tap: taps[i], index: i, straightM };
	}
	return best;
}

/** One decimal is as honest as a tape measure gets, for prose. */
function say(n: number): string {
	return (Math.round(n * 10) / 10).toString();
}

/**
 * The plain refusal an island with planting and no tap earns: what is wrong,
 * where the nearest water is, and why that is not an answer.
 */
export function noWaterNote(map: IslandMap, island: Island, taps: readonly Tap[]): string {
	const near = nearestTapTo(map, island, taps);
	if (!near) return 'No water on this patch — this yard names no tap at all.';
	const what = near.tap.kind === 'main-tap' ? 'tap' : 'bib';
	return `No water on this patch — nearest ${what} is ${say(near.straightM)} m away across the slab.`;
}

// ---------------------------------------------------------------------------
// Finding the islands
// ---------------------------------------------------------------------------

/**
 * Cut the yard's diggable ground into its connected pockets, and say what
 * stands on each.
 *
 * The components are 4-neighbor: a pipe turns square corners on a raster and
 * two cells touching only at a corner are two cells with a slab between them,
 * not a route. Islands are numbered in row-major order of their first cell, so
 * `island-1` is the top-left-most pocket and the numbering never depends on
 * which tap or which zone was looked at first.
 */
export function islands(grid: GridSpec, yard: Yard): IslandMap {
	const mask = diggableMask(grid, yard);
	const { cols, rows } = grid;
	const at = new Int32Array(cols * rows).fill(-1);
	const list: Island[] = [];
	const stack: number[] = [];

	for (let seed = 0; seed < mask.length; seed++) {
		if (!mask[seed] || at[seed] >= 0) continue;
		const index = list.length;
		let cells = 0;
		let sx = 0;
		let sy = 0;
		const push = (j: number): void => {
			if (mask[j] && at[j] < 0) {
				at[j] = index;
				stack.push(j);
			}
		};
		at[seed] = index;
		stack.push(seed);
		while (stack.length > 0) {
			const i = stack.pop()!;
			const col = i % cols;
			const row = (i / cols) | 0;
			cells++;
			const c = centerOf(grid, col, row);
			sx += c[0];
			sy += c[1];
			if (col > 0) push(i - 1);
			if (col + 1 < cols) push(i + 1);
			if (row > 0) push(i - cols);
			if (row + 1 < rows) push(i + cols);
		}
		list.push({
			id: `island-${index + 1}`,
			index,
			cells,
			areaM2: cells * grid.cellM * grid.cellM,
			centroid: [sx / cells, sy / cells],
			tapIndexes: []
		});
	}

	const map: IslandMap = { grid, at, list, tapIslands: [], portions: [] };

	const taps = yardTaps(yard);
	map.tapIslands = taps.map((tap) => islandAt(map, tap.at)?.id ?? null);
	for (let i = 0; i < taps.length; i++) {
		const island = islandOfTap(map, i);
		if (island) island.tapIndexes.push(i);
	}

	return map;
}

// ---------------------------------------------------------------------------
// Cutting the zones up to match
// ---------------------------------------------------------------------------

/**
 * Which island a plot's ground mostly falls on — the one holding the most of
 * its diggable cells.
 *
 * A plot cut clean in two by a path is the case this is here for and it comes
 * out right: the two halves are two plots on a drawing anybody would draw. A
 * plot the slab runs THROUGH — one bed, half on each side — is a plot whose
 * ring is a lie about the ground, and this hands it to the island holding more
 * of it rather than inventing a ring nobody drew. `plotIslandSpread` is what
 * says so out loud.
 */
export function plotIsland(map: IslandMap, plot: Plot): Island | null {
	const spread = plotIslandSpread(map, plot);
	let best: Island | null = null;
	let bestCells = 0;
	for (const [index, cells] of spread) {
		if (cells > bestCells || (cells === bestCells && best !== null && index < best.index)) {
			best = map.list[index];
			bestCells = cells;
		}
	}
	// A plot standing entirely on hard standing (a tree well cut into paving)
	// holds no diggable cell of its own; it belongs to the ground around it.
	return best ?? islandAt(map, plotCenter(plot));
}

/** Diggable cells of a plot, island index → count. */
export function plotIslandSpread(map: IslandMap, plot: Plot): Map<number, number> {
	const { grid, at } = map;
	const out = new Map<number, number>();
	for (let r = 0; r < grid.rows; r++) {
		for (let c = 0; c < grid.cols; c++) {
			const i = r * grid.cols + c;
			if (at[i] < 0) continue;
			if (!pointInRing(centerOf(grid, c, r), plot.ring)) continue;
			out.set(at[i], (out.get(at[i]) ?? 0) + 1);
		}
	}
	return out;
}

/** Mean of a ring's vertices — enough to point at a plot with. */
function plotCenter(plot: Plot): Vec2 {
	let sx = 0;
	let sy = 0;
	for (const v of plot.ring) {
		sx += v[0];
		sy += v[1];
	}
	const n = Math.max(1, plot.ring.length);
	return [sx / n, sy / n];
}

/**
 * Which patch this one is, said the way somebody standing in the yard would:
 * "west", "north". y is DOWN, so smaller y is north.
 */
function compassWord(from: Vec2, to: Vec2): string {
	const dx = to[0] - from[0];
	const dy = to[1] - from[1];
	if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'west' : 'east';
	return dy < 0 ? 'north' : 'south';
}

/**
 * Cut every zone into the portions of it that fall on each island.
 *
 * A zone whose plots all land on one island comes through UNTOUCHED — the same
 * object, the same id, the same name — because on a yard with one island that
 * is every zone, and a yard with one island must plan exactly as it always
 * did. A zone that spans two becomes two plan-level zones, each named for
 * where it is, so a person reading a station list can tell which side of the
 * concrete the valve is on.
 */
export function cutZones(map: IslandMap, yard: Yard, zones: readonly Hydrozone[]): ZonePortion[] {
	const plotById = new Map(yard.plots.map((plot) => [plot.id, plot]));
	const out: ZonePortion[] = [];

	for (const zone of zones) {
		/** island index → the zone's plot ids on it, in the zone's own order. */
		const byIsland = new Map<number, string[]>();
		for (const plotId of zone.plotIds) {
			const plot = plotById.get(plotId);
			if (!plot) continue;
			const island = plotIsland(map, plot);
			if (!island) continue;
			const held = byIsland.get(island.index);
			if (held) held.push(plotId);
			else byIsland.set(island.index, [plotId]);
		}

		if (byIsland.size === 0) continue;
		if (byIsland.size === 1) {
			const [index] = [...byIsland.keys()];
			out.push({
				sourceZoneId: zone.id,
				islandId: map.list[index].id,
				zone,
				split: false
			});
			continue;
		}

		const indexes = [...byIsland.keys()].sort((a, b) => a - b);
		const whole = centroidOfPlots(zone.plotIds, plotById);
		for (const index of indexes) {
			const plotIds = byIsland.get(index)!;
			const island = map.list[index];
			const word = compassWord(whole, centroidOfPlots(plotIds, plotById));
			out.push({
				sourceZoneId: zone.id,
				islandId: island.id,
				zone: {
					...zone,
					id: `${zone.id}--${island.id}`,
					name: `${zone.name} — ${word} patch`,
					plotIds: [...plotIds]
				},
				split: true
			});
		}
	}

	return out;
}

/** Mean of the named plots' ring centers. */
function centroidOfPlots(plotIds: readonly string[], plotById: ReadonlyMap<string, Plot>): Vec2 {
	let sx = 0;
	let sy = 0;
	let n = 0;
	for (const id of plotIds) {
		const plot = plotById.get(id);
		if (!plot) continue;
		const c = plotCenter(plot);
		sx += c[0];
		sy += c[1];
		n++;
	}
	return n === 0 ? [0, 0] : [sx / n, sy / n];
}

/**
 * The islands of a yard with its zones already cut to match — the one call
 * `buildPlan` makes.
 */
export function islandsOf(grid: GridSpec, yard: Yard, zones: readonly Hydrozone[]): IslandMap {
	const map = islands(grid, yard);
	map.portions = cutZones(map, yard, zones);
	return map;
}

/**
 * Does this yard have to be planned island by island at all?
 *
 * False — the ordinary answer — when every zone and every tap stands on one
 * island, whatever else the mask is disconnected into. A yard with a bed on
 * the near side of the drive and nothing but lawn beyond it is one system, and
 * planning it as one is what keeps it byte-for-byte the yard it was.
 */
export function isPartitioned(map: IslandMap): boolean {
	const live = new Set<string>();
	for (const portion of map.portions) live.add(portion.islandId);
	for (const id of map.tapIslands) if (id !== null) live.add(id);
	return live.size > 1;
}

// ---------------------------------------------------------------------------
// The guarantee
// ---------------------------------------------------------------------------

/**
 * Every point of a laid run stands on the island it left from — the assertion
 * behind "cross-island supply is impossible by construction".
 *
 * A point on NO island — hard standing — is allowed: a low-pressure line may
 * cross a slab ON GRADE (keep-out.ts `isLayable`), and a crossing lies on
 * ground that belongs to nobody. What stays forbidden is a point on a
 * DIFFERENT island: pipe on somebody else's dirt is the thing this bound
 * exists to make impossible, slab crossing or no.
 *
 * Returns the points that broke it, empty when nothing did. Nothing here fixes
 * anything: a non-empty answer is a routing bug, not a condition to handle.
 */
export function offIsland(map: IslandMap, islandId: string, points: readonly Vec2[]): Vec2[] {
	const out: Vec2[] = [];
	for (const p of points) {
		const island = islandAt(map, p);
		if (island && island.id !== islandId) out.push(p);
	}
	return out;
}

/** {@link offIsland}, thrown rather than returned. */
export function assertIslandBound(
	map: IslandMap,
	islandId: string,
	what: string,
	points: readonly Vec2[]
): void {
	const stray = offIsland(map, islandId, points);
	if (stray.length === 0) return;
	const [x, y] = stray[0];
	throw new Error(
		`${what}: ${stray.length} point(s) left ${islandId} — first at ${say(x)}, ${say(y)}. ` +
			`Supply cannot cross the slab; this is a routing fault, not a plan.`
	);
}
