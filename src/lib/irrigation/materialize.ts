/**
 * Materialization: a solved `DripNetwork` (bare cells with connection masks and
 * bands) becomes a `DripSystem` (pipe you can cut, fittings you can buy, devices
 * you can point at a plant, and the tree that says what feeds what).
 *
 * The whole pass is one walk of the network's tree, rooted at the band-0 source:
 * - the source cell hosts the control-zone kit;
 * - a cell with three connections is a `tee`, four a `cross`, and those are
 *   where one run ends and the next begins;
 * - everything between two of them is ONE run, turns and all. The run is
 *   pulled taut inside its own corridor (taut.ts) and then laid as one
 *   segment per taut leg, so a solver staircase is billed and drawn as the
 *   diagonal it always was rather than as 41% more pipe;
 * - a corner that survives the pull is an `elbow`, and bends.ts then decides
 *   which of those the pipe can simply sweep through instead of buying — in
 *   rigid PVC, which sweeps nothing, the corner snaps to a real fitting angle
 *   instead and the parts list says which;
 * - an emitter cell hangs a device off whatever part covers it.
 *
 * Units follow types.ts: meters, y-down, degrees clockwise-on-screen from +x,
 * device flow in liters/hour. Pure and framework-free — no DOM, no `Math.random`.
 */
import type {
	ControlZoneKit,
	DeviceKind,
	PipeClass,
	DripEdge,
	DripPartRef,
	DripSystem,
	Fitting,
	FittingKind,
	PipeSegment,
	PlacedDevice
} from './components';
import { DEVICE_CATALOG, POINT_EMITTER_REGULATOR_KPA, controlZoneKit } from './components';
import type { SourceSpec } from './components';
import { DRIPPER_LPH } from './catalog';
import type { DripCell, DripNetwork, Hydrozone, PlotKind, Vec2, Yard } from './types';
import { E, emitterFlowLph, N, S, W } from './types';
import { angleOfDeg, dist, distToSegment, normDeg, pointInRing } from './geometry';
import { PIPE_BEND_POLICY, applyBendRules, snapRigidPolyline } from './bends';
import type { SnappedTurn } from './bends';
import { corridorOf, plannedRun, pullTautIndices } from './taut';
import { spaceJunctions } from './repair';
import type { Profiler } from './profile';
import { NOOP_PROFILER } from './profile';

/** The id the control-zone kit is referenced by in `DripSystem.edges`. */
export const KIT_NODE_ID = 'kit';

/** Length of the ¼″ stub that jumps a point emitter off its lateral, meters. */
export const FEEDER_STUB_M = 0.3;

/** How far the first segment may swing off the tap's facing before it is noted, degrees. */
export const FACING_TOLERANCE_DEG = 90;

/** The note appended when the supply line leaves the tap the wrong way. */
export const FACING_NOTE = 'supply line leaves the tap against its facing';

// Direction indices, N E S W — same order and deltas as wfc.ts (y is down).
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;
const OPP = [2, 3, 0, 1] as const;

const key = (col: number, row: number): string => `${col},${row}`;

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

/**
 * Catalog discharge at (or nearest to) a working pressure. The curves here are
 * coarse planning figures, so nearest-point is honest enough and keeps the flow
 * numbers in one place instead of re-typing them.
 */
function catalogFlowLph(kind: DeviceKind, kPa: number): number {
	const curve = DEVICE_CATALOG[kind].flowLphAtPressure;
	let best = curve[0];
	for (const p of curve) if (Math.abs(p.kPa - kPa) < Math.abs(best.kPa - kPa)) best = p;
	return best.lph;
}

/** Angular distance on the circle, degrees in [0, 180]. */
function angleGapDeg(a: number, b: number): number {
	const d = normDeg(a - b);
	return d > 180 ? 360 - d : d;
}

/** The two things a network that is not drip decides differently. */
export interface MaterializeOptions {
	/**
	 * Pipe class for the runs. Defaults to the ½″ drip lateral; a sprinkler
	 * station's laterals are `lateral-19mm` (see laterals.ts). The ¼″ stub out
	 * to a point emitter is `feeder-6mm` either way — it is not a run.
	 */
	runClass?: PipeClass;
	/**
	 * What sits at a must-reach cell, when the answer is not a dripper: the
	 * device kind and the flow it really draws, `null` to let the plot kinds
	 * decide as usual, or `'none'` for a cell that is a destination without
	 * being a device — the valve box a mainline leg terminates in. This is how
	 * a sprinkler head gets on the end of a lateral without materialization
	 * having to know what a head is.
	 */
	deviceAt?: (
		cell: DripCell,
		at: Vec2
	) => { kind: DeviceKind; flowLph: number; at?: Vec2 } | 'none' | null;
	/**
	 * Where the time goes (profile.ts). Materializing is where the taut pass
	 * runs, and the taut pass is the expensive half — so a caller that is
	 * measuring hands one in and gets that stretch named. Default: measures
	 * nothing.
	 */
	profiler?: Profiler;
}

/**
 * Turn a solved network into the part graph the bill of materials and the flow
 * checks read.
 *
 * `zone` selects which of the yard's plots decide device kinds (only plots in
 * `zone.plotIds` count). Passing `source` turns on the facing check: a layout
 * whose first segment leaves the tap the wrong way is left exactly as it is and
 * gets a note, because the fix is a human moving the tap, not the solver.
 */
export function materialize(
	net: DripNetwork,
	zone: Hydrozone,
	yard: Yard,
	source?: SourceSpec,
	opts: MaterializeOptions = {}
): DripSystem {
	const runClass: PipeClass = opts.runClass ?? 'lateral-13mm';
	const profiler = opts.profiler ?? NOOP_PROFILER;
	const { cellM, origin } = net.grid;
	const center = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];

	const byCell = new Map<string, DripCell>();
	for (const c of net.cells) byCell.set(key(c.col, c.row), c);
	const root = byCell.get(key(net.source.col, net.source.row));
	if (!root) throw new Error(`network ${net.zoneId} has no cell at its band-0 source`);

	/** Which connected neighbor sits at band-1 — the cell this one hangs off. */
	const parentDirOf = (c: DripCell): number => {
		for (let d = 0; d < 4; d++) {
			if (!(c.connections & DIR_BITS[d])) continue;
			const n = byCell.get(key(c.col + DC[d], c.row + DR[d]));
			if (n && n.band === c.band - 1) return d;
		}
		return -1;
	};

	const segments: PipeSegment[] = [];
	const fittings: Fitting[] = [];
	const devices: PlacedDevice[] = [];
	const edges: DripEdge[] = [];
	const notes: string[] = [];

	const kitRef: DripPartRef = { kind: 'kit', id: KIT_NODE_ID };
	/** Ids of the segments leaving the source cell — the ones the facing check reads. */
	const fromKit = new Set<string>();
	/** The part a device at this cell hangs off: its fitting/kit, else its run. */
	const partAtCell = new Map<string, DripPartRef>();
	partAtCell.set(key(root.col, root.row), kitRef);

	const addSegment = (
		cls: PipeSegment['class'],
		from: Vec2,
		to: Vec2,
		lengthM: number,
		parent: DripPartRef
	): DripPartRef => {
		const ref: DripPartRef = { kind: 'segment', id: `seg-${segments.length + 1}` };
		segments.push({ id: ref.id, class: cls, from, to, lengthM });
		edges.push({ child: ref, parent });
		return ref;
	};

	// Walk the tree from the source, one junction-to-junction run at a time.
	// A run is followed THROUGH its turns — turns are what the taut pass has to
	// pull against — and stops only at a tee, a cross or a dead end. Anchors are
	// visited in discovery order and their child directions in N,E,S,W order, so
	// ids are stable for a given network.
	const queue: Array<{ cell: DripCell; ref: DripPartRef }> = [{ cell: root, ref: kitRef }];
	while (queue.length > 0) {
		const { cell: anchor, ref: anchorRef } = queue.shift()!;
		const anchorParentDir = anchor === root ? -1 : parentDirOf(anchor);
		for (let d = 0; d < 4; d++) {
			if (!(anchor.connections & DIR_BITS[d]) || d === anchorParentDir) continue;
			let cur = byCell.get(key(anchor.col + DC[d], anchor.row + DR[d]));
			if (!cur) continue;

			// -- The run as the grid laid it: every cell it covers, and the
			//    corners its straight stretches collapse to.
			const cells: DripCell[] = [anchor];
			const corners: Vec2[] = [center(anchor.col, anchor.row)];
			const cornerOfCell: number[] = [0];
			let dir = d;
			let terminalKind: FittingKind | null = null;
			for (;;) {
				const deg = popc4(cur.connections);
				let nd = -1;
				if (deg < 3) {
					for (let k = 0; k < 4 && nd < 0; k++) {
						if (!(cur.connections & DIR_BITS[k]) || k === OPP[dir]) continue;
						if (byCell.get(key(cur.col + DC[k], cur.row + DR[k]))) nd = k;
					}
				}
				cells.push(cur);
				if (deg >= 3 || nd < 0 || nd !== dir) corners.push(center(cur.col, cur.row));
				cornerOfCell.push(corners.length - 1);
				if (deg >= 3) {
					terminalKind = deg === 4 ? 'cross' : 'tee';
					break;
				}
				if (nd < 0) break; // a dead end: the run simply stops here
				dir = nd;
				cur = byCell.get(key(cur.col + DC[nd], cur.row + DR[nd]))!;
			}

			// -- What this run is made of. Ordinarily the network's own class;
			//    where the remediation ladder promoted a trunk spine a size
			//    coarser (remediate.ts) the cells of that spine say so, and a run
			//    takes its class from its FIRST cell past the anchor — a spine is
			//    made of whole runs, because a run only ever ends at a fitting.
			const runCls = cells[1]?.pipeClass ?? runClass;
			const rigidRun = PIPE_BEND_POLICY[runCls] === 'rigid';

			// -- Pull it taut inside its own corridor, then (for pipe that turns
			//    only at a fitting) snap what is left to angles that exist.
			const endTaut = profiler.start('pull the runs taut');
			const corridor = corridorOf(net.grid, cells, yard);
			// A run planned in the open (open-tree.ts) already IS the polyline —
			// it was chosen in continuous space and the cells under it are the
			// validator's record of it, so there is nothing to pull. Everything
			// else is a grid route and gets the string pull it always did.
			const planned = plannedRun(net, { cells, corners });
			let kept: number[] | null = planned ? null : pullTautIndices(corners, corridor);
			let points = planned ?? kept!.map((i) => corners[i]);
			let turns: SnappedTurn[] | null = null;
			if (rigidRun) {
				const snapped = snapRigidPolyline(points, corridor);
				points = snapped.points;
				turns = snapped.turns;
				kept = kept ? snapped.keep.map((k) => kept![k]) : null;
			}
			endTaut();

			// -- Emit it: one segment per taut leg, a fitting at every corner
			//    that survived, and the junction (if any) it arrives at.
			const legs: DripPartRef[] = [];
			let parentRef = anchorRef;
			for (let leg = 0; leg + 1 < points.length; leg++) {
				const segRef = addSegment(
					runCls,
					points[leg],
					points[leg + 1],
					dist(points[leg], points[leg + 1]),
					parentRef
				);
				legs.push(segRef);
				if (anchor === root && leg === 0) fromKit.add(segRef.id);
				parentRef = segRef;

				const vertex = leg + 1;
				if (vertex >= points.length - 1) continue;
				const angles = turns ? turns[vertex - 1].fittings : [undefined];
				for (const angleDeg of angles) {
					const ref: DripPartRef = { kind: 'fitting', id: `fit-${fittings.length + 1}` };
					fittings.push({
						id: ref.id,
						kind: 'elbow',
						at: points[vertex],
						...(angleDeg === undefined ? {} : { angleDeg })
					});
					edges.push({ child: ref, parent: parentRef });
					parentRef = ref;
				}
			}

			// -- Which leg covers which cell, so a device knows what it hangs off.
			const lastLeg = Math.max(0, legs.length - 1);
			const legOfCorner = (v: number): number => {
				let leg = 0;
				for (let i = 1; i < kept!.length - 1; i++) if (kept![i] <= v) leg = i;
				return Math.min(leg, lastLeg);
			};
			/** Which leg of a planned run passes closest to a cell — the one it hangs off. */
			const legNearest = (at: Vec2): number => {
				let leg = 0;
				let best = Infinity;
				for (let i = 0; i + 1 < points.length; i++) {
					const d = distToSegment(at, points[i], points[i + 1]);
					if (d < best - 1e-9) {
						best = d;
						leg = i;
					}
				}
				return Math.min(leg, lastLeg);
			};
			for (let i = 1; i < cells.length; i++) {
				if (i === cells.length - 1 && terminalKind !== null) continue;
				const c = cells[i];
				if (legs.length === 0) continue;
				const leg = kept ? legOfCorner(cornerOfCell[i]) : legNearest(center(c.col, c.row));
				partAtCell.set(key(c.col, c.row), legs[leg]);
			}

			if (terminalKind !== null) {
				const ref: DripPartRef = { kind: 'fitting', id: `fit-${fittings.length + 1}` };
				fittings.push({ id: ref.id, kind: terminalKind, at: points[points.length - 1] });
				edges.push({ child: ref, parent: parentRef });
				partAtCell.set(key(cur.col, cur.row), ref);
				queue.push({ cell: cur, ref });
			}
		}
	}

	// -- The return header of a looped ladder (T-020-03). It is not in the cell
	//    tree — a loop is not a tree, and `validateNetwork`'s band walk never
	//    sees it — but it is pipe: it is bought, it is dug and it is drawn. So
	//    it materializes here like any other run, one segment per leg and the
	//    fittings the leg says it buys, hanging off the part at the strip end it
	//    leaves. Hanging it off that part rather than joining both of its ends
	//    keeps the part graph a tree too, which is what the flow rollup and the
	//    audit walk; it carries no devices, so it rolls up zero either way.
	for (const leg of net.closureSegments ?? []) {
		const host = partAtCell.get(key(leg.from.col, leg.from.row)) ?? kitRef;
		let parentRef = host;
		for (let k = 0; k + 1 < leg.points.length; k++)
			parentRef = addSegment(
				runClass,
				leg.points[k],
				leg.points[k + 1],
				dist(leg.points[k], leg.points[k + 1]),
				parentRef
			);
		for (const [kind, at] of [
			[leg.startFitting, leg.points[0]],
			[leg.endFitting, leg.points[leg.points.length - 1]]
		] as const) {
			if (!kind) continue;
			const ref: DripPartRef = { kind: 'fitting', id: `fit-${fittings.length + 1}` };
			fittings.push({ id: ref.id, kind, at });
			edges.push({ child: ref, parent: parentRef });
		}
	}

	// Devices, by the plot the emitter cell's center falls in.
	const wandering = net.wanderingLine !== undefined;
	const zonePlots = yard.plots.filter((p) => zone.plotIds.includes(p.id));
	const kindAt = (p: Vec2): PlotKind | null => {
		for (const plot of zonePlots) if (pointInRing(p, plot.ring)) return plot.kind;
		return null;
	};
	for (const cell of net.cells) {
		if (!cell.emitter) continue;
		const at = center(cell.col, cell.row);
		const host = partAtCell.get(key(cell.col, cell.row));
		if (!host) continue; // unreachable cell — validateNetwork rejects these upstream
		const override = opts.deviceAt?.(cell, at) ?? null;
		if (override === 'none') continue; // a destination, not a device — a valve box
		const plotKind = kindAt(at);

		// The device kind follows the ground; the flow follows the cell, which
		// carried it from `buildDripInput` — one dripper, one number, whether
		// the heatmap, the valve or this parts list is the one asking. A caller
		// that already knows what goes here (a sprinkler head) says so instead.
		let kind: DeviceKind;
		if (override) kind = override.kind;
		else if (plotKind === 'tree-well') kind = 'bubbler';
		else if (plotKind === 'bed') kind = wandering ? 'emitter-pc' : 'inline-tape';
		else kind = 'emitter-pc';
		const flowLph = override
			? override.flowLph
			: kind === 'bubbler'
				? catalogFlowLph('bubbler', POINT_EMITTER_REGULATOR_KPA)
				: emitterFlowLph(net, cell);

		// A point emitter jumps off the lateral on a short ¼″ stub; bubblers and
		// tape sit on the line itself. So does a BUTTON DRIPPER on a wandering
		// line — it is a barb pushed through the wall of the coil where the coil
		// already stops at the plant, which is the whole reason that layout buys
		// no fittings.
		let parent = host;
		// Where the device really stands. Ordinarily the middle of its cell,
		// which is as much as the grid knows; a caller holding the real position
		// — a sprinkler head, standing wherever heads.ts put it and reached
		// across its swing pipe (T-023-01) — says so, and the plan draws the head
		// where it is rather than where the raster rounded it to.
		let pos = override?.at ?? at;
		if (kind === 'emitter-pc' && !wandering) {
			const stubDir = stubDirection(cell, parentDirOf(cell));
			pos = [at[0] + DC[stubDir] * FEEDER_STUB_M, at[1] + DR[stubDir] * FEEDER_STUB_M];
			parent = addSegment('feeder-6mm', at, pos, FEEDER_STUB_M, host);
		}

		// One cell, one dripper — unless the plant asked for two, and then the
		// parts list buys two, because two buttons at one shrub is two buttons.
		const count = wandering && !override ? Math.max(1, Math.round(flowLph / DRIPPER_LPH)) : 1;
		for (let k = 0; k < count; k++) {
			const ref: DripPartRef = { kind: 'device', id: `dev-${devices.length + 1}` };
			devices.push({ id: ref.id, kind, at: pos, flowLph: flowLph / count });
			edges.push({ child: ref, parent });
		}
	}

	// Tape wants 55 kPa and cannot survive the point-emitter regulator, so one
	// tape device anywhere in the zone sets the kit for the whole zone.
	const kit: ControlZoneKit = controlZoneKit(
		devices.some((d) => d.kind === 'inline-tape') ? 'tape' : 'point-emitter'
	);

	// Facing: the pipe leaving the tap cannot bend back through the wall it is
	// mounted on. A layout that does is left alone and noted — moving the tap is
	// a human's call, not the solver's.
	if (source) {
		const against = segments.some(
			(s) =>
				fromKit.has(s.id) &&
				angleGapDeg(angleOfDeg([s.to[0] - s.from[0], s.to[1] - s.from[1]]), source.facingDeg) >
					FACING_TOLERANCE_DEG
		);
		if (against) notes.push(FACING_NOTE);
	}

	// Turns are placed as elbows above; the bend rules decide which of them a
	// real pipe actually needs a fitting for. And then room to work (T-023-02):
	// two junctions the raster left stacked inside a spade's width are nudged
	// apart along their own pipe, here rather than in the router, because here
	// is where the fittings exist to be spaced.
	return spaceJunctions(
		applyBendRules(
			{ zoneId: zone.id, kit, segments, fittings, bends: 0, devices, edges, notes },
			cellM
		),
		yard
	);
}

/**
 * Which way a point emitter's stub leaves the lateral: straight on past the
 * cell where it can, otherwise the first free side (N,E,S,W). Deterministic —
 * no layout ever depends on call order.
 */
function stubDirection(cell: DripCell, parentDir: number): number {
	if (parentDir >= 0) {
		const straightOn = OPP[parentDir];
		if (!(cell.connections & DIR_BITS[straightOn])) return straightOn;
	}
	for (let d = 0; d < 4; d++) if (!(cell.connections & DIR_BITS[d])) return d;
	// Every side is piped (a cross), so there is no free direction: continue on.
	return parentDir >= 0 ? OPP[parentDir] : 1;
}
