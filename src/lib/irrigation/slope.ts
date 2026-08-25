/**
 * The two fittings a hillside needs, added to a materialized `DripSystem`.
 *
 * A drip lateral on a slope has one problem the flat version does not: when
 * the valve shuts, every liter above the low end drains out of the lowest
 * emitters. That puddles the bottom of the run, starves the top of it, and
 * sucks grit back through the emitters as the line empties. Two parts fix it:
 *
 * - a **check valve**, which holds the water above it in the pipe. One holds
 *   about `CHECK_VALVE_DROP_M` of head, so a lateral gets one for every metre
 *   it falls (irrigation-numbers.md, Slopes: check valves roughly every 3 ft
 *   / 1 m of elevation change on drip hillsides).
 * - an **air relief**, which lets air in at a high point so the line does not
 *   pull a vacuum behind the draining water (NRCS CPS 441: air/vacuum relief
 *   at lateral summits).
 *
 * This is a pass OVER a solved system, not part of solving: the pipe route is
 * already decided, and all we do is walk it downstream and note where the
 * ground makes these two parts necessary. Pure and framework-free — reads
 * `terrain.ts` for ground height, adds fittings and edges, changes nothing
 * that was already there.
 *
 * Units follow types.ts: meters, y-down.
 */
import type { DripEdge, DripPartRef, DripSystem, Fitting, PipeSegment } from './components';
import type { Terrain } from './terrain';
import { elevationAt } from './terrain';
import type { Vec2 } from './types';

/**
 * How much fall one check valve is asked to hold, meters — **1 m** (the 3 ft
 * of elevation change the drip-hillside guidance spaces them at).
 */
export const CHECK_VALVE_DROP_M = 1;

/** Ground heights closer than this count as the same height, meters. */
const FLAT_EPS_M = 1e-6;

const posKey = (p: Vec2): string => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;

/**
 * One point along the pipe: where a run starts, turns, splits, or stops. The
 * check-valve tally and the summit test both walk this graph, not the raw
 * segment list, so a lateral that passes through three elbows still reads as
 * one continuous descent.
 */
interface PathNode {
	at: Vec2;
	elevationM: number;
	children: number[];
	/** The segment that feeds this node — what a fitting here hangs off. */
	feedId: string | null;
}

/**
 * Add the hillside fittings a solved system needs, and return a new system.
 * The input is left untouched.
 *
 * Micro-feeder stubs (`feeder-6mm`) are skipped: they are 30 cm jumps off the
 * lateral to a single emitter, not runs that drain.
 */
export function applySlopeFittings(system: DripSystem, terrain: Terrain): DripSystem {
	// -- Build the node graph out of the lateral segments. A segment's `from`
	//    is always a point some upstream segment already ended at (or the kit),
	//    so keying nodes by position stitches the runs back together.
	const laterals = system.segments.filter((s) => s.class !== 'feeder-6mm');
	const nodes: PathNode[] = [];
	const indexOf = new Map<string, number>();
	const nodeAt = (p: Vec2): number => {
		const k = posKey(p);
		const found = indexOf.get(k);
		if (found !== undefined) return found;
		const i = nodes.length;
		nodes.push({ at: p, elevationM: elevationAt(terrain, p), children: [], feedId: null });
		indexOf.set(k, i);
		return i;
	};
	for (const seg of laterals) {
		const a = nodeAt(seg.from);
		const b = nodeAt(seg.to);
		if (a === b) continue; // a zero-length run joins nothing
		nodes[a].children.push(b);
		nodes[b].feedId = seg.id;
	}

	// Roots: every node nothing feeds. Normally just the kit.
	const fed = new Set<number>();
	for (const n of nodes) for (const c of n.children) fed.add(c);
	const roots = nodes.map((_, i) => i).filter((i) => !fed.has(i));

	const added: Fitting[] = [];
	const addedEdges: DripEdge[] = [];
	const usedIds = new Set(system.fittings.map((f) => f.id));
	let nextId = system.fittings.length + 1;
	const freshId = (): string => {
		let id = `fit-${nextId}`;
		while (usedIds.has(id)) id = `fit-${++nextId}`;
		usedIds.add(id);
		nextId++;
		return id;
	};
	const place = (kind: 'check-valve' | 'air-relief', node: PathNode): void => {
		const ref: DripPartRef = { kind: 'fitting', id: freshId() };
		added.push({ id: ref.id, kind, at: node.at });
		if (node.feedId) addedEdges.push({ child: ref, parent: { kind: 'segment', id: node.feedId } });
	};

	// -- Walk downstream. `highSinceReset` is the highest ground the water in
	//    this stretch of pipe has to fall from: the source, the last check
	//    valve, or any summit passed on the way. When the fall from it reaches
	//    a metre, that is a check valve, and the count starts again from there.
	const seen = new Uint8Array(nodes.length);
	for (const root of roots) {
		const stack: Array<{ i: number; highSinceReset: number; parentElev: number | null }> = [
			{ i: root, highSinceReset: nodes[root].elevationM, parentElev: null }
		];
		while (stack.length > 0) {
			const { i, highSinceReset, parentElev } = stack.pop()!;
			if (seen[i]) continue;
			seen[i] = 1;
			const node = nodes[i];

			// A summit: ground here is at least as high as the pipe either side,
			// and strictly higher than one of them — a plateau is not a summit,
			// and neither is a flat lateral.
			if (parentElev !== null && node.children.length > 0) {
				let atLeast = node.elevationM >= parentElev - FLAT_EPS_M;
				let strictly = node.elevationM > parentElev + FLAT_EPS_M;
				for (const c of node.children) {
					const ce = nodes[c].elevationM;
					if (node.elevationM < ce - FLAT_EPS_M) atLeast = false;
					if (node.elevationM > ce + FLAT_EPS_M) strictly = true;
				}
				if (atLeast && strictly) place('air-relief', node);
			}

			let high = Math.max(highSinceReset, node.elevationM);
			if (parentElev !== null && high - node.elevationM >= CHECK_VALVE_DROP_M - FLAT_EPS_M) {
				place('check-valve', node);
				high = node.elevationM; // the valve holds everything above it
			}
			for (const c of node.children)
				stack.push({ i: c, highSinceReset: high, parentElev: node.elevationM });
		}
	}

	const checkValves = added.filter((f) => f.kind === 'check-valve').length;
	const airReliefs = added.length - checkValves;
	const notes = [...system.notes];
	if (added.length > 0)
		notes.push(
			`hill fittings: ${checkValves} check valve${checkValves === 1 ? '' : 's'} so the line does not drain out of the low emitters every time the valve shuts, and ${airReliefs} air relief${airReliefs === 1 ? '' : 's'} at the high points so it can let air in while it empties`
		);

	return {
		...system,
		segments: system.segments.map((s): PipeSegment => ({ ...s })),
		fittings: [...system.fittings, ...added],
		edges: [...system.edges, ...addedEdges],
		notes
	};
}
