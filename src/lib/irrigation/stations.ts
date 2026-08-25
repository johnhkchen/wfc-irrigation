/**
 * Valve stations: splitting a zone that draws more water than the tap can give
 * into groups that take turns.
 *
 * The front lawn of the sample yard asks for ~70.9 Lpm against a 30 Lpm
 * supply. You cannot run it in one go, and you do not need to: the trade fix
 * is to put the zone on several valves and let them run one after another.
 * How many is arithmetic — sum the zone's flow, divide by the design capacity,
 * round UP to whole stations (Hunter Step E, docs/knowledge/irrigation-numbers.md
 * §"Sprinkler layout"). Which head goes on which valve is geometry, and the
 * geometry a pro uses is a BAND: straight cut lines across the short way of the
 * plot, so each valve waters one strip of ground end to end. Salt-and-pepper
 * stations are what makes a lawn look like half of it is being watered; bands
 * keep the feed pipe short and the wet patch legible.
 *
 * A station always belongs to exactly one zone. Zones are never merged onto a
 * shared valve even when two of them would fit together — a zone is one
 * hydrozone with one schedule, and mixing schedules onto one valve is what
 * zoning exists to prevent.
 *
 * Units follow types.ts: head and station flow in liters/minute (Lpm), emitter
 * flow in liters/hour (Lph). Pure and framework-free — no DOM, no `Math.random`
 * (the banding is not random at all), same layout for the same seed.
 */
import type { DripNetwork, SprinklerHead, SprinklerLayout, Vec2 } from './types';
import { emitterFlowLph } from './types';

/** Liters/hour in one liter/minute — the only unit bridge in this module. */
const LPH_PER_LPM = 60;

/**
 * Two heads whose projections onto the long axis sit this close (as a fraction
 * of the lattice spacing) are on the same cut line. Lattice rows land on the
 * same tick exactly; perimeter heads on a notched plot land a few centimeters
 * off, and they still belong to the same band.
 */
const CUT_LINE_FRACTION = 0.35;

/** One valve's worth of a zone: what it turns on, and what that draws. */
export interface Station {
	/** `${zoneId}-s1`, `-s2`, … numbered west-to-east across the plan. */
	id: string;
	/** The zone this station is part of. A station never spans zones. */
	zoneId: string;
	/** Sprinkler stations: the heads on this valve. */
	headIds?: string[];
	/** Drip stations: the pipe cells of the network this valve feeds. */
	emitterCells?: Array<{ col: number; row: number }>;
	/** What this station draws while it runs, liters/minute. */
	flowLpm: number;
}

/**
 * One thing that has to land on some station: a head, or a cell of drip pipe.
 * Both are just a position, a draw, and a stable id to break ties with.
 */
interface Item {
	id: string;
	at: Vec2;
	flowLpm: number;
	/** Position in the zone's own list, so station members keep plan order. */
	index: number;
}

const totalFlow = (items: Item[]): number => items.reduce((sum, it) => sum + it.flowLpm, 0);

/** How many valves this zone needs: Hunter Step E, rounded UP to whole stations. */
export function stationCount(zoneFlowLpm: number, capacityLpm: number): number {
	return Math.ceil(zoneFlowLpm / capacityLpm);
}

/**
 * Direction of the long axis of a cloud of points, degrees in [0, 180).
 *
 * `heads.ts` lays every plot out in its longest-edge frame, so the head lattice
 * it produces is already aligned to the plot's long axis — the major axis of
 * the heads themselves recovers that frame without needing the plot ring back.
 * This is the principal component: the eigenvector of the position covariance
 * with the larger eigenvalue, which for a symmetric 2×2 is one atan2.
 */
function longAxisDeg(points: Vec2[]): number {
	if (points.length < 2) return 0;
	let mx = 0;
	let my = 0;
	for (const [x, y] of points) {
		mx += x;
		my += y;
	}
	mx /= points.length;
	my /= points.length;
	let sxx = 0;
	let syy = 0;
	let sxy = 0;
	for (const [x, y] of points) {
		sxx += (x - mx) * (x - mx);
		syy += (y - my) * (y - my);
		sxy += (x - mx) * (y - my);
	}
	// Perfectly isotropic (one head, or a square with no preference): call it +x.
	if (Math.abs(sxy) < 1e-12 && Math.abs(sxx - syy) < 1e-12) return 0;
	const deg = (Math.atan2(2 * sxy, sxx - syy) * 90) / Math.PI;
	return ((deg % 180) + 180) % 180;
}

/**
 * Put the items in band order: along the long axis, and within one cut line
 * across it, alternating direction line by line.
 *
 * Sorting by the long axis alone is what makes a contiguous run of this list a
 * BAND — every band is then a strip of ground with straight edges, and no two
 * bands' projections overlap. The serpentine turn at each cut line is what
 * keeps the run CONNECTED: the last head of one line sits beside the first head
 * of the next, one lattice step away, instead of a whole plot width away.
 */
function bandOrder(items: Item[], axisDeg: number, spacingM: number): Item[] {
	const rad = (axisDeg * Math.PI) / 180;
	const ax = Math.cos(rad);
	const ay = Math.sin(rad);
	const along = (it: Item): number => it.at[0] * ax + it.at[1] * ay;
	const across = (it: Item): number => -it.at[0] * ay + it.at[1] * ax;

	const sorted = items
		.slice()
		.sort((a, b) => along(a) - along(b) || across(a) - across(b) || (a.id < b.id ? -1 : 1));

	// Group into cut lines: everything within a fraction of the spacing of the
	// line's first item is on that line.
	const tolM = Math.max(1e-9, CUT_LINE_FRACTION * spacingM);
	const lines: Item[][] = [];
	for (const it of sorted) {
		const line = lines[lines.length - 1];
		if (line && along(it) - along(line[0]) <= tolM) line.push(it);
		else lines.push([it]);
	}
	return lines.flatMap((line, i) => (i % 2 === 0 ? line : line.slice().reverse()));
}

/**
 * Where to cut the ordered list into `count` contiguous bands.
 *
 * Every band has to fit under the tap (`capacityLpm`) — that is the whole
 * reason stations exist — and among the ways to do that we want the bands as
 * even as possible, so no valve runs a sliver while its neighbor runs half the
 * lawn. "As even as possible" here is minimax: push the WORST band's distance
 * from the even share as low as it will go. Exact, by dynamic programming over
 * cut positions; the list is a few dozen items, so the cubic loop is free.
 *
 * Returns the start index of each band, or null when no contiguous split into
 * `count` bands keeps every band under the cap.
 */
function bandCuts(
	prefix: number[],
	count: number,
	share: number,
	capacityLpm: number
): number[] | null {
	const n = prefix.length - 1;
	const dp: number[][] = Array.from({ length: count + 1 }, () =>
		new Array<number>(n + 1).fill(Infinity)
	);
	const from: number[][] = Array.from({ length: count + 1 }, () =>
		new Array<number>(n + 1).fill(-1)
	);
	dp[0][0] = 0;

	for (let k = 1; k <= count; k++) {
		for (let i = k; i <= n - (count - k); i++) {
			for (let m = k - 1; m < i; m++) {
				if (dp[k - 1][m] === Infinity) continue;
				const flow = prefix[i] - prefix[m];
				if (flow > capacityLpm + 1e-9) continue;
				const worst = Math.max(dp[k - 1][m], Math.abs(flow - share));
				// Strictly better only, so ties keep the earliest cut: deterministic.
				if (worst < dp[k][i] - 1e-12) {
					dp[k][i] = worst;
					from[k][i] = m;
				}
			}
		}
	}
	if (dp[count][n] === Infinity) return null;

	const starts: number[] = [];
	let i = n;
	for (let k = count; k >= 1; k--) {
		starts.push(from[k][i]);
		i = from[k][i];
	}
	return starts.reverse();
}

/** Mean position of a band — what the west-to-east numbering sorts on. */
function centroid(members: Item[]): Vec2 {
	let x = 0;
	let y = 0;
	for (const m of members) {
		x += m.at[0];
		y += m.at[1];
	}
	return [x / members.length, y / members.length];
}

/**
 * Cut a zone's band-ordered items into stations and label them `-s1`, `-s2`, …
 * west to east.
 *
 * The count is Hunter Step E, but arithmetic can promise a split that geometry
 * cannot deliver: a band has to be contiguous, so a lumpy run of flows may need
 * one more valve than `ceil(flow / capacity)` to keep every band under the cap.
 * When that happens we add a station rather than overload one.
 */
function stationsForZone(
	zoneId: string,
	ordered: Item[],
	capacityLpm: number
): Array<{ zoneId: string; id: string; members: Item[]; flowLpm: number }> {
	if (ordered.length === 0) return [];
	const prefix = [0];
	for (const it of ordered) prefix.push(prefix[prefix.length - 1] + it.flowLpm);
	const total = prefix[prefix.length - 1];

	// At least one station: a zone with pipe but no emitters still has to go
	// somewhere, and `ceil(0 / capacity)` is zero.
	const wanted = Math.max(1, stationCount(total, capacityLpm));
	let bands: Item[][] | null = null;
	for (let count = Math.min(ordered.length, wanted); count <= ordered.length; count++) {
		const starts = bandCuts(prefix, count, total / count, capacityLpm);
		if (!starts) continue;
		bands = starts.map((s, i) =>
			ordered.slice(s, i + 1 < starts.length ? starts[i + 1] : ordered.length)
		);
		break;
	}
	// Nothing fits: a single head draws more than the whole tap. One valve each is
	// the most we can do about it, and hydraulic-audit.ts is where that gets said.
	if (!bands) bands = ordered.map((it) => [it]);

	const westToEast = bands
		.map((members) => ({ members, c: centroid(members) }))
		.sort((a, b) => a.c[0] - b.c[0] || a.c[1] - b.c[1]);
	return westToEast.map(({ members }, i) => ({
		zoneId,
		id: `${zoneId}-s${i + 1}`,
		members: members.slice().sort((a, b) => a.index - b.index),
		flowLpm: totalFlow(members)
	}));
}

/**
 * A zone whose valves the remediation ladder has already cut, by item id.
 *
 * Rung 3 (T-016-03) divides a failing station at its HYDRAULIC midpoint, which
 * is not where geometry would put a band edge — so once it has decided, the
 * banding must not re-decide. The map is zone id → groups of item ids (head ids
 * for a sprinkler zone, `c{col}-r{row}` cell ids for a drip one), and a zone
 * that appears in it is cut exactly that way. Numbering stays west-to-east, so
 * the ids downstream — program packing, electrical, the valve boxes — are the
 * ones they would always have been.
 */
export type StationSplits = ReadonlyMap<string, readonly (readonly string[])[]>;

/** What {@link buildStations} takes beyond the layouts themselves. */
export interface StationOptions {
	/** Valve cuts the remediation ladder has already made. */
	splits?: StationSplits;
}

/**
 * Cut a zone into the groups the ladder decided on, in the zone's own item
 * order. Items no group names keep their place by falling onto the group
 * nearest them in the list — in practice there are none, since a split is a
 * partition of the station's own members.
 */
function stationsFromSplit(
	zoneId: string,
	items: Item[],
	groups: readonly (readonly string[])[]
): Array<{ zoneId: string; id: string; members: Item[]; flowLpm: number }> {
	const byId = new Map(items.map((it) => [it.id, it]));
	const claimed = new Set<string>();
	const bands: Item[][] = [];
	for (const group of groups) {
		const members: Item[] = [];
		for (const id of group) {
			const it = byId.get(id);
			if (!it || claimed.has(id)) continue;
			claimed.add(id);
			members.push(it);
		}
		if (members.length > 0) bands.push(members);
	}
	const leftovers = items.filter((it) => !claimed.has(it.id));
	if (leftovers.length > 0) {
		if (bands.length === 0) bands.push(leftovers);
		else bands[bands.length - 1].push(...leftovers);
	}
	if (bands.length === 0) return [];

	const westToEast = bands
		.map((members) => ({ members, c: centroid(members) }))
		.sort((a, b) => a.c[0] - b.c[0] || a.c[1] - b.c[1]);
	return westToEast.map(({ members }, i) => ({
		zoneId,
		id: `${zoneId}-s${i + 1}`,
		members: members.slice().sort((a, b) => a.index - b.index),
		flowLpm: totalFlow(members)
	}));
}

const headItem = (head: SprinklerHead, index: number): Item => ({
	id: head.id,
	at: head.at,
	flowLpm: head.flowLpm,
	index
});

/**
 * Band a sprinkler zone plot by plot.
 *
 * Each plot has its own long axis, so each plot is banded in its own frame and
 * the plots are strung together in layout order. A station that runs off the
 * end of one plot and onto the start of the next is still one strip of ground —
 * what it must never be is two ends of the same plot with somebody else's heads
 * in between.
 */
function orderSprinklerItems(layout: SprinklerLayout): Item[] {
	const byPlot = new Map<string, Item[]>();
	layout.heads.forEach((head, index) => {
		const list = byPlot.get(head.plotId);
		if (list) list.push(headItem(head, index));
		else byPlot.set(head.plotId, [headItem(head, index)]);
	});
	const spacingM = layout.spacingM > 0 ? layout.spacingM : 1;
	return [...byPlot.values()].flatMap((items) =>
		bandOrder(items, longAxisDeg(items.map((it) => it.at)), spacingM)
	);
}

/**
 * Split every zone into as many stations as its flow needs.
 *
 * A sprinkler zone's flow is the sum of its heads; a drip zone's is its
 * emitter count times the emitter flow, converted from Lph to Lpm. Drip
 * stations carry the network's pipe cells (an emitterless cell draws nothing
 * but still has to be on a valve), so a zone that fits in one station holds
 * every cell of its network.
 *
 * `seed` is kept for callers' sake — banding is fully determined by the
 * geometry, so the same plan gives the same stations under any seed.
 */
export function buildStations(
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	capacityLpm: number,
	seed = 1,
	opts: StationOptions = {}
): Station[] {
	void seed; // Accepted so callers need not change; the banding never reads it.
	if (!(capacityLpm > 0)) {
		throw new Error(`buildStations: capacityLpm must be positive, got ${capacityLpm}`);
	}
	const out: Station[] = [];
	/** The ladder's cut where it made one, the banding's otherwise. */
	const cut = (
		zoneId: string,
		items: Item[]
	): Array<{ zoneId: string; id: string; members: Item[]; flowLpm: number }> => {
		const groups = opts.splits?.get(zoneId);
		return groups && groups.length > 0
			? stationsFromSplit(zoneId, items, groups)
			: stationsForZone(zoneId, items, capacityLpm);
	};

	for (const layout of sprinklers) {
		for (const s of cut(layout.zoneId, orderSprinklerItems(layout))) {
			out.push({
				id: s.id,
				zoneId: s.zoneId,
				headIds: s.members.map((m) => m.id),
				flowLpm: s.flowLpm
			});
		}
	}

	for (const net of dripNets) {
		const { origin, cellM } = net.grid;
		const items: Item[] = net.cells.map((cell, index) => ({
			id: `c${cell.col}-r${cell.row}`,
			at: [origin[0] + (cell.col + 0.5) * cellM, origin[1] + (cell.row + 0.5) * cellM],
			// Per cell, not per network: a bed cell is a dripline outlet and a
			// tree well a point emitter, and a valve has to carry what is on it.
			flowLpm: cell.emitter ? emitterFlowLph(net, cell) / LPH_PER_LPM : 0,
			index
		}));
		const ordered = bandOrder(items, longAxisDeg(items.map((it) => it.at)), cellM);
		for (const s of cut(net.zoneId, ordered)) {
			out.push({
				id: s.id,
				zoneId: s.zoneId,
				emitterCells: s.members.map((m) => ({
					col: net.cells[m.index].col,
					row: net.cells[m.index].row
				})),
				flowLpm: s.flowLpm
			});
		}
	}

	return out;
}
