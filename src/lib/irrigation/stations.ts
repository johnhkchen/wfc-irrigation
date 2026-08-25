/**
 * Valve stations: splitting a zone that draws more water than the tap can give
 * into groups that take turns.
 *
 * The front lawn of the sample yard asks for ~70.9 Lpm against a 30 Lpm
 * supply. You cannot run it in one go, and you do not need to: the trade fix
 * is to put the zone on several valves and let them run one after another.
 * How many is arithmetic — sum the zone's flow, divide by the design capacity,
 * round UP to whole stations (Hunter Step E, docs/knowledge/irrigation-numbers.md
 * §"Sprinkler layout"). Which head goes on which valve is geometry: a station
 * should be a patch of ground, not heads scattered across the lawn, so the
 * pipe that feeds it stays short.
 *
 * A station always belongs to exactly one zone. Zones are never merged onto a
 * shared valve even when two of them would fit together — a zone is one
 * hydrozone with one schedule, and mixing schedules onto one valve is what
 * zoning exists to prevent.
 *
 * Units follow types.ts: head and station flow in liters/minute (Lpm), emitter
 * flow in liters/hour (Lph). Pure and framework-free — no DOM, no `Math.random`
 * (seeded `makeRng` only), same layout for the same seed.
 */
import type { DripNetwork, SprinklerHead, SprinklerLayout, Vec2 } from './types';
import { makeRng } from './geometry';

/** Liters/hour in one liter/minute — the only unit bridge in this module. */
const LPH_PER_LPM = 60;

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

const dist2 = (a: Vec2, b: Vec2): number => {
	const dx = a[0] - b[0];
	const dy = a[1] - b[1];
	return dx * dx + dy * dy;
};

const totalFlow = (items: Item[]): number => items.reduce((sum, it) => sum + it.flowLpm, 0);

/** How many valves this zone needs: Hunter Step E, rounded UP to whole stations. */
export function stationCount(zoneFlowLpm: number, capacityLpm: number): number {
	return Math.ceil(zoneFlowLpm / capacityLpm);
}

/**
 * Pick the cluster seeds: one at random from the seeded stream, then the
 * point furthest from everything already picked, repeatedly. Random-only seeds
 * can land on top of each other and hand one cluster the whole lawn; spreading
 * the rest out gives every cluster somewhere of its own to grow from.
 */
function pickSeeds(items: Item[], count: number, seed: number): Item[] {
	const rng = makeRng(seed);
	const seeds: Item[] = [items[Math.min(items.length - 1, Math.floor(rng() * items.length))]];
	while (seeds.length < count) {
		let best: Item | null = null;
		let bestD = -1;
		for (const it of items) {
			if (seeds.includes(it)) continue;
			let d = Infinity;
			for (const s of seeds) d = Math.min(d, dist2(it.at, s.at));
			// Ties by id, so the pick never depends on list order.
			if (d > bestD || (d === bestD && best !== null && it.id < best.id)) {
				best = it;
				bestD = d;
			}
		}
		if (!best) break;
		seeds.push(best);
	}
	return seeds;
}

/**
 * Greedy nearest-neighbor clustering: each cluster starts on a seed and keeps
 * absorbing the unassigned item nearest to anything it already holds, until it
 * carries its share of the zone (`zoneFlow / count`). The last cluster takes
 * whatever is left.
 *
 * Two guards on top of that sketch. A cluster never absorbs an item that would
 * push it past `capacityLpm` — overshooting the share is fine, overshooting the
 * tap is the whole thing we are fixing. And because every earlier cluster
 * reaches at least its share, what falls to the last one is at most one share,
 * which is at most the capacity.
 */
function cluster(items: Item[], count: number, capacityLpm: number, seed: number): Item[][] {
	if (count <= 1) return [items.slice()];
	const share = totalFlow(items) / count;
	const seeds = pickSeeds(items, count, seed);
	const assigned = new Set<string>();
	const clusters: Item[][] = [];

	for (let i = 0; i < seeds.length - 1; i++) {
		const members = [seeds[i]];
		assigned.add(seeds[i].id);
		let flow = seeds[i].flowLpm;
		while (flow < share) {
			let best: Item | null = null;
			let bestD = Infinity;
			for (const it of items) {
				if (assigned.has(it.id)) continue;
				if (flow + it.flowLpm > capacityLpm) continue;
				let d = Infinity;
				for (const m of members) d = Math.min(d, dist2(it.at, m.at));
				if (d < bestD || (d === bestD && best !== null && it.id < best.id)) {
					best = it;
					bestD = d;
				}
			}
			if (!best) break; // Nothing left that fits under the cap.
			members.push(best);
			assigned.add(best.id);
			flow += best.flowLpm;
		}
		clusters.push(members);
	}

	// The remainder — including any seed we never grew — is the last station.
	const rest = items.filter((it) => !assigned.has(it.id));
	clusters.push(rest);
	return clusters;
}

/** Mean position of a cluster — what the west-to-east numbering sorts on. */
function centroid(members: Item[]): Vec2 {
	let x = 0;
	let y = 0;
	for (const m of members) {
		x += m.at[0];
		y += m.at[1];
	}
	return [x / members.length, y / members.length];
}

/** Cluster a zone's items and label the results `-s1`, `-s2`, … west to east. */
function stationsForZone(
	zoneId: string,
	items: Item[],
	capacityLpm: number,
	seed: number
): Array<{ zoneId: string; id: string; members: Item[]; flowLpm: number }> {
	if (items.length === 0) return [];
	// At least one station: a zone with pipe but no emitters still has to go
	// somewhere, and `ceil(0 / capacity)` is zero.
	const count = Math.min(items.length, Math.max(1, stationCount(totalFlow(items), capacityLpm)));
	const clusters = cluster(items, count, capacityLpm, seed).filter((c) => c.length > 0);
	const ordered = clusters
		.map((members) => ({ members, c: centroid(members) }))
		.sort((a, b) => a.c[0] - b.c[0] || a.c[1] - b.c[1]);
	return ordered.map(({ members }, i) => ({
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
 * Split every zone into as many stations as its flow needs.
 *
 * A sprinkler zone's flow is the sum of its heads; a drip zone's is its
 * emitter count times the emitter flow, converted from Lph to Lpm. Drip
 * stations carry the network's pipe cells (an emitterless cell draws nothing
 * but still has to be on a valve), so a zone that fits in one station holds
 * every cell of its network.
 *
 * Same seed, same stations.
 */
export function buildStations(
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	capacityLpm: number,
	seed = 1
): Station[] {
	if (!(capacityLpm > 0)) {
		throw new Error(`buildStations: capacityLpm must be positive, got ${capacityLpm}`);
	}
	const out: Station[] = [];

	for (const layout of sprinklers) {
		const items = layout.heads.map(headItem);
		for (const s of stationsForZone(layout.zoneId, items, capacityLpm, seed)) {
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
		const emitterLpm = net.emitterLph / LPH_PER_LPM;
		const items: Item[] = net.cells.map((cell, index) => ({
			id: `c${cell.col}-r${cell.row}`,
			at: [origin[0] + (cell.col + 0.5) * cellM, origin[1] + (cell.row + 0.5) * cellM],
			flowLpm: cell.emitter ? emitterLpm : 0,
			index
		}));
		for (const s of stationsForZone(net.zoneId, items, capacityLpm, seed)) {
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
