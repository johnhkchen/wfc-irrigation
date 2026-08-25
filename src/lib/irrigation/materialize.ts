/**
 * Materialization: a solved `DripNetwork` (bare cells with connection masks and
 * bands) becomes a `DripSystem` (pipe you can cut, fittings you can buy, devices
 * you can point at a plant, and the tree that says what feeds what).
 *
 * The whole pass is one walk of the network's tree, rooted at the band-0 source:
 * - the source cell hosts the control-zone kit;
 * - a cell where the pipe turns is an `elbow`, three connections a `tee`,
 *   four a `cross` — and bends.ts then decides which of those turns the pipe
 *   can simply sweep through instead of buying an elbow for;
 * - everything between two of those is interior to a straight run, and a
 *   maximal straight run collapses to one `lateral-13mm` segment;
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
import type { DripCell, DripNetwork, Hydrozone, PlotKind, Vec2, Yard } from './types';
import { E, emitterFlowLph, N, S, W } from './types';
import { angleOfDeg, normDeg, pointInRing } from './geometry';
import { applyBendRules } from './bends';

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

/** Two connections facing each other — the pipe runs straight through. */
const isStraight = (mask: number): boolean => mask === (N | S) || mask === (E | W);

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
	deviceAt?: (cell: DripCell, at: Vec2) => { kind: DeviceKind; flowLph: number } | 'none' | null;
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

	// An anchor is a cell that gets its own part: the source (the kit) or a
	// fitting. Everything else is either interior to a run or a leaf end.
	const fittingKindOf = (c: DripCell): FittingKind | null => {
		if (c === root) return null;
		const deg = popc4(c.connections);
		if (deg === 4) return 'cross';
		if (deg === 3) return 'tee';
		if (deg === 2 && !isStraight(c.connections)) return 'elbow';
		return null;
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

	// Walk the tree from the source, collapsing straight runs as we go. Anchors
	// are visited in discovery order and their child directions in N,E,S,W order,
	// so ids are stable for a given network.
	const queue: Array<{ cell: DripCell; ref: DripPartRef }> = [{ cell: root, ref: kitRef }];
	while (queue.length > 0) {
		const { cell: anchor, ref: anchorRef } = queue.shift()!;
		const anchorParentDir = anchor === root ? -1 : parentDirOf(anchor);
		for (let d = 0; d < 4; d++) {
			if (!(anchor.connections & DIR_BITS[d]) || d === anchorParentDir) continue;

			// Follow the run downstream until it turns, splits, or dead-ends.
			let cur = byCell.get(key(anchor.col + DC[d], anchor.row + DR[d]));
			if (!cur) continue;
			const covered: DripCell[] = [];
			let steps = 1;
			let kind = fittingKindOf(cur);
			while (kind === null && popc4(cur.connections) === 2) {
				covered.push(cur);
				const next = byCell.get(key(cur.col + DC[d], cur.row + DR[d]));
				if (!next) break;
				cur = next;
				steps++;
				kind = fittingKindOf(cur);
			}

			const segRef = addSegment(
				runClass,
				center(anchor.col, anchor.row),
				center(cur.col, cur.row),
				steps * cellM,
				anchorRef
			);
			if (anchor === root) fromKit.add(segRef.id);
			for (const c of covered) partAtCell.set(key(c.col, c.row), segRef);

			if (kind !== null) {
				const ref: DripPartRef = { kind: 'fitting', id: `fit-${fittings.length + 1}` };
				fittings.push({ id: ref.id, kind, at: center(cur.col, cur.row) });
				edges.push({ child: ref, parent: segRef });
				partAtCell.set(key(cur.col, cur.row), ref);
				queue.push({ cell: cur, ref });
			} else {
				// A leaf end: the run simply stops here, nothing to join.
				partAtCell.set(key(cur.col, cur.row), segRef);
			}
		}
	}

	// Devices, by the plot the emitter cell's center falls in.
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
		else if (plotKind === 'bed') kind = 'inline-tape';
		else kind = 'emitter-pc';
		const flowLph = override
			? override.flowLph
			: kind === 'bubbler'
				? catalogFlowLph('bubbler', POINT_EMITTER_REGULATOR_KPA)
				: emitterFlowLph(net, cell);

		// A point emitter jumps off the lateral on a short ¼″ stub; bubblers and
		// tape sit on the line itself.
		let parent = host;
		let pos = at;
		if (kind === 'emitter-pc') {
			const stubDir = stubDirection(cell, parentDirOf(cell));
			pos = [at[0] + DC[stubDir] * FEEDER_STUB_M, at[1] + DR[stubDir] * FEEDER_STUB_M];
			parent = addSegment('feeder-6mm', at, pos, FEEDER_STUB_M, host);
		}

		const ref: DripPartRef = { kind: 'device', id: `dev-${devices.length + 1}` };
		devices.push({ id: ref.id, kind, at: pos, flowLph });
		edges.push({ child: ref, parent });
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
	// real pipe actually needs a fitting for.
	return applyBendRules(
		{ zoneId: zone.id, kit, segments, fittings, bends: 0, devices, edges, notes },
		cellM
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
