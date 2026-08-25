/**
 * Bend rules: which direction changes in a materialized `DripSystem` really
 * need a fitting, and which the pipe just sweeps through.
 *
 * A solver cell with two connections that do not face each other is a turn.
 * materialize.ts places a fitting at every one of them, which is right for
 * rigid pipe and wrong for everything else — real materials disagree:
 *
 * - **`mainline`** is rigid. It turns ONLY at a fitting, so every turn keeps
 *   its elbow and a run between two fittings is straight by construction.
 * - **`lateral-19mm`** is the same poly a size up, and behaves the same way:
 *   ten diameters is ≈ 0.19 m, still well inside a solver cell, so a lone turn
 *   in a sprinkler lateral is swept and a staircase still needs its elbows.
 * - **`lateral-13mm`** poly sweeps a gentle corner with no fitting at all: its
 *   minimum bend radius is about ten diameters (≈ 0.14 m), which fits inside a
 *   0.4 m cell with room to spare. One isolated turn is therefore a **swept
 *   bend** — counted, not bought. What poly cannot do is zigzag: two turn
 *   cells back to back (a staircase kink) crush the tubing, so every turn in
 *   such a **kink chain** keeps its elbow and the system is noted, because the
 *   honest fix is a re-route, not a bag of elbows.
 * - **`feeder-6mm`** micro tubing and **`drip-tape`** bend freely at this
 *   scale — no fitting, and nothing worth counting either.
 *
 * Tees and crosses are junctions, not direction changes: they are untouched in
 * every class, as are the hillside and end-of-run fittings.
 *
 * This is materialization-side semantics only. The solver still prices kinked
 * elbow pairs (wfc.ts `scoreNetwork`) so it avoids staircases in the first
 * place, and `validateNetwork` is not involved.
 *
 * Units follow types.ts: meters, y-down. Pure and framework-free.
 */
import type { DripEdge, DripPartRef, DripSystem, PipeClass, PipeSegment } from './components';
import { PIPE_CLASSES } from './components';
import type { Vec2 } from './types';

/** How a pipe class behaves at a corner. */
export type BendPolicy =
	/** Turns only at a fitting. */
	| 'rigid'
	/** Sweeps an isolated turn on its own, but cannot zigzag. */
	| 'sweepable'
	/** Bends freely at cell scale — nothing to buy, nothing to count. */
	| 'flexible';

/** The bend policy of every pipe class. */
export const PIPE_BEND_POLICY: Readonly<Record<PipeClass, BendPolicy>> = {
	mainline: 'rigid',
	'lateral-19mm': 'sweepable',
	'lateral-13mm': 'sweepable',
	'feeder-6mm': 'flexible',
	'drip-tape': 'flexible'
} as const;

/**
 * Minimum bend radius as a multiple of inside diameter — the ten-diameters
 * rule of thumb poly tubing is specified by.
 */
export const MIN_BEND_DIAMETERS = 10;

/** Tightest corner a pipe class can be swept around without kinking, meters. */
export function minBendRadiusM(cls: PipeClass): number {
	return (MIN_BEND_DIAMETERS * PIPE_CLASSES[cls].innerDiameterMm) / 1000;
}

/** Float slack for the one-cell and radius comparisons, meters. */
const EPS_M = 1e-9;

/** The note a kink chain leaves on the system. */
export function kinkNote(at: Vec2, elbows: number): string {
	return `kinked run near (${at[0].toFixed(2)}, ${at[1].toFixed(2)}) — ${elbows} elbows; consider re-routing`;
}

const refKey = (ref: DripPartRef): string => `${ref.kind}:${ref.id}`;

/**
 * Re-classify a materialized system's turns by the bend rules above.
 *
 * The input is left untouched; the result is a new system where fittings that
 * the pipe can sweep through are gone, their children re-parented onto
 * whatever fed the fitting, `bends` carries the swept count, and every kink
 * chain has added a note.
 *
 * `cellM` is the solver grid's cell size — the distance between two turn cells
 * that sit next to each other, and the room a sweep has to happen in.
 */
export function applyBendRules(system: DripSystem, cellM: number): DripSystem {
	const parentOf = new Map<string, DripPartRef>();
	for (const e of system.edges) parentOf.set(refKey(e.child), e.parent);
	const segmentById = new Map(system.segments.map((s) => [s.id, s]));
	const fittingById = new Map(system.fittings.map((f) => [f.id, f]));
	const elbows = system.fittings.filter((f) => f.kind === 'elbow');

	// The segment feeding an elbow is what decides its class: a fitting is made
	// of the pipe that arrives at it.
	const feedOf = new Map<string, PipeSegment>();
	for (const f of elbows) {
		const up = parentOf.get(refKey({ kind: 'fitting', id: f.id }));
		const seg = up?.kind === 'segment' ? segmentById.get(up.id) : undefined;
		if (seg) feedOf.set(f.id, seg);
	}

	// -- Kink chains. Two turn cells are connected when the run between them is
	//    a single cell long, so an elbow fed by a one-cell segment that leaves
	//    another elbow of the same class continues that elbow's chain.
	const upstreamElbow = new Map<string, string>();
	for (const f of elbows) {
		const seg = feedOf.get(f.id);
		if (!seg || PIPE_BEND_POLICY[seg.class] !== 'sweepable') continue;
		if (seg.lengthM > cellM + EPS_M) continue;
		const up = parentOf.get(refKey({ kind: 'segment', id: seg.id }));
		if (up?.kind !== 'fitting') continue;
		const parent = fittingById.get(up.id);
		if (parent?.kind !== 'elbow') continue;
		if (feedOf.get(parent.id)?.class !== seg.class) continue;
		upstreamElbow.set(f.id, parent.id);
	}

	// Each chain is named by its most upstream elbow. Ids are followed with a
	// visited set so a malformed cycle cannot spin here.
	const chainOf = new Map<string, string>();
	for (const f of elbows) {
		let root = f.id;
		const seen = new Set<string>([root]);
		for (
			let up = upstreamElbow.get(root);
			up !== undefined && !seen.has(up);
			up = upstreamElbow.get(root)
		) {
			root = up;
			seen.add(root);
		}
		chainOf.set(f.id, root);
	}
	const chainSize = new Map<string, number>();
	for (const root of chainOf.values()) chainSize.set(root, (chainSize.get(root) ?? 0) + 1);

	// -- Classify. `swept` are the fittings that stop existing.
	const swept = new Set<string>();
	let bends = 0;
	for (const f of elbows) {
		const seg = feedOf.get(f.id);
		if (!seg) continue; // nothing feeds it — leave the fitting alone rather than guess
		const policy = PIPE_BEND_POLICY[seg.class];
		if (policy === 'rigid') continue;
		if (policy === 'flexible') {
			swept.add(f.id);
			continue;
		}
		if ((chainSize.get(chainOf.get(f.id)!) ?? 1) > 1) continue; // a staircase needs real elbows
		if (cellM + EPS_M < minBendRadiusM(seg.class)) continue; // no room to sweep it
		swept.add(f.id);
		bends++;
	}

	// -- Notes, in the fittings' own order so two runs read the same.
	const notes = [...system.notes];
	for (const f of system.fittings) {
		const size = chainSize.get(f.id) ?? 0;
		if (f.kind === 'elbow' && chainOf.get(f.id) === f.id && size > 1)
			notes.push(kinkNote(f.at, size));
	}

	// -- Re-parent whatever hung off a swept fitting onto what fed it, so every
	//    device still walks back to the kit.
	const resolve = (ref: DripPartRef): DripPartRef => {
		let at = ref;
		for (let hops = 0; hops <= system.edges.length; hops++) {
			if (at.kind !== 'fitting' || !swept.has(at.id)) return at;
			const up = parentOf.get(refKey(at));
			if (!up) return at;
			at = up;
		}
		return at;
	};
	const edges: DripEdge[] = [];
	for (const e of system.edges) {
		if (e.child.kind === 'fitting' && swept.has(e.child.id)) continue;
		edges.push(
			e.parent.kind === 'fitting' && swept.has(e.parent.id)
				? { child: e.child, parent: resolve(e.parent) }
				: e
		);
	}

	return {
		...system,
		fittings: system.fittings.filter((f) => !swept.has(f.id)),
		edges,
		bends: system.bends + bends,
		notes
	};
}
