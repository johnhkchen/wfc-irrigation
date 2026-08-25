/**
 * Laterals: the pipe from a valve out to the sprinklers it turns on.
 *
 * Heads get placed (heads.ts) and grouped onto valves (stations.ts), and then
 * nothing feeds them. This module fills that gap, and it does it with the SAME
 * banded-WFC solver that lays drip — because the question is the same question:
 * run one connected tree from one source to a set of points, through ground you
 * are allowed to dig, without staircasing. Reading the solver's words for a
 * sprinkler station:
 *
 * - **source** — the station's valve. Until T-009-02 places a real manifold,
 *   that is the diggable cell nearest the tap, and every station shares it.
 * - **must-reach cell** (the solver calls it an emitter) — the cell a head
 *   stands in. Two heads in one cell is fine; that is one tee with two risers.
 * - **passable** — `isDiggable` (keep-out.ts), the one place that decides where
 *   a pipe may be buried.
 * - **band** — distance from the valve in cells, capped at a 90 m lateral run.
 *
 * Connectivity, tree topology and turn pricing all come free from that. The
 * solver is not forked and not copied: what is here is the translation.
 *
 * A head standing on ground nobody may dig — a spray in the middle of a paved
 * strip, or inside a keep-out someone drew after the heads were placed — is
 * fed to the nearest cell that CAN be dug, and the run is noted. The riser
 * covers the last few centimeters; refusing to plan the station would not.
 *
 * Laterals carry no emitters in the water-analysis sense. Nothing here reaches
 * analysis.ts: a lateral is pipe, and the water it delivers was already counted
 * when the head that delivers it was placed.
 *
 * Units follow types.ts: meters, plan-local, y down. Head flow is Lpm, and the
 * solver speaks Lph, so the one unit bridge is spelled out below. Pure and
 * framework-free — no DOM, no `Math.random`; same stations, same routes.
 */
import type {
	DripCell,
	DripNetwork,
	GridSpec,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	Yard
} from './types';
import type { DripSystem, PipeClass } from './components';
import type { DripInput } from './wfc';
import type { Station } from './stations';
import { solveDrip } from './wfc';
import { diggableMask } from './keep-out';
import { materialize } from './materialize';
import { dist } from './geometry';

/** Liters/hour in one liter/minute — heads are labeled Lpm, the solver reads Lph. */
const LPH_PER_LPM = 60;

/**
 * Lateral grid resolution, meters. Half a meter is the trencher's own
 * granularity: fine enough that a route can thread the gap beside a house, and
 * coarse enough that a whole yard is a few thousand cells.
 */
export const LATERAL_CELL_M = 0.5;

/**
 * Longest run of lateral from one valve, meters — the `lateral-19mm` cap in
 * components.ts, said again here because it is what sets the solver's band
 * ceiling. Past it the last head on the run no longer sees its nozzle pressure.
 */
export const LATERAL_MAX_RUN_M = 90;

/** What a lateral is made of. */
export const LATERAL_PIPE_CLASS: PipeClass = 'lateral-19mm';

/**
 * A valve station with its heads in hand.
 *
 * `Station` carries head IDs; routing needs the heads themselves. Rather than
 * hand every function a layout list to look them up in, resolve once —
 * `lateralStations` does it — and pass the result around.
 */
export interface LateralStation {
	/** The station id from stations.ts: `${zoneId}-s1`, `-s2`, … */
	id: string;
	/** The zone the station is part of. A station never spans zones. */
	zoneId: string;
	/** The heads on this valve, in the station's own order. */
	heads: SprinklerHead[];
}

/** Where one head takes its water off the lateral. */
export interface LateralHead {
	headId: string;
	/** The pipe cell the head is fed from. */
	col: number;
	row: number;
	/**
	 * How far that cell's center is from the head itself, meters — the riser's
	 * reach. Ordinarily under a cell; larger only where the head stands on
	 * ground that may not be dug and the pipe had to stop short.
	 */
	offsetM: number;
	/** True when the head's own cell was un-diggable and the feed moved. */
	snapped: boolean;
}

/**
 * One station's lateral run.
 *
 * `net` is the solver's network with the station id in its `zoneId` field —
 * that is the network's identity here, since a zone can hold several stations
 * and each one is its own tree. `zoneId` above keeps the zone itself.
 */
export interface LateralNetwork {
	stationId: string;
	zoneId: string;
	/** Every head of the station, and the cell feeding it. */
	heads: LateralHead[];
	/** The solved run, or null when no route reaches every head. */
	net: DripNetwork | null;
	/** What a person should know about this run, in plain words. */
	notes: string[];
}

/** Options both entry points take. */
export interface LateralOptions {
	/** Grid resolution, meters (default {@link LATERAL_CELL_M}). */
	cellM?: number;
	/** Longest run from the valve, meters (default {@link LATERAL_MAX_RUN_M}). */
	maxRunM?: number;
	/** Solver seed; a new seed is a new layout ("reshuffle"). */
	seed?: number;
}

/** Resolve `Station.headIds` against the layouts the heads came from. */
export function lateralStations(
	stations: readonly Station[],
	sprinklers: readonly SprinklerLayout[]
): LateralStation[] {
	const byId = new Map<string, SprinklerHead>();
	for (const layout of sprinklers) for (const head of layout.heads) byId.set(head.id, head);
	const out: LateralStation[] = [];
	for (const station of stations) {
		if (!station.headIds) continue; // a drip station: its pipe is the network itself
		const heads: SprinklerHead[] = [];
		for (const id of station.headIds) {
			const head = byId.get(id);
			if (head) heads.push(head);
		}
		out.push({ id: station.id, zoneId: station.zoneId, heads });
	}
	return out;
}

/** The grid every station of one yard is routed on. */
function lateralGrid(yard: Yard, cellM: number): GridSpec {
	return {
		origin: [0, 0],
		cellM,
		cols: Math.max(1, Math.round(yard.size[0] / cellM)),
		rows: Math.max(1, Math.round(yard.size[1] / cellM))
	};
}

const cellCenter = (grid: GridSpec, col: number, row: number): Vec2 => [
	grid.origin[0] + (col + 0.5) * grid.cellM,
	grid.origin[1] + (row + 0.5) * grid.cellM
];

/**
 * The diggable cell nearest a point, or -1 when the whole yard is off limits.
 * Ties go to the lowest index, so the answer never depends on scan order.
 */
function nearestDiggable(grid: GridSpec, passable: Uint8Array, p: Vec2): number {
	let best = -1;
	let bestD = Infinity;
	for (let i = 0; i < passable.length; i++) {
		if (!passable[i]) continue;
		const d = dist(cellCenter(grid, i % grid.cols, (i / grid.cols) | 0), p);
		if (d < bestD - 1e-12) {
			bestD = d;
			best = i;
		}
	}
	return best;
}

/**
 * The valve this station is fed from, as a cell.
 *
 * One manifold at the tap, for now: every station opens off the same point of
 * connection, which is what a hose-bib retrofit really looks like before
 * anybody digs a valve box. T-009-02 is where the manifold gets placed
 * properly, and this is the single line that changes when it does.
 */
function valveCell(grid: GridSpec, passable: Uint8Array, yard: Yard): { col: number; row: number } {
	const i = nearestDiggable(grid, passable, yard.poc);
	if (i < 0) return { col: 0, row: 0 }; // no diggable ground at all; solveDrip refuses it
	return { col: i % grid.cols, row: (i / grid.cols) | 0 };
}

/** Which cell each head is fed from, snapping off un-diggable ground. */
function feedCells(station: LateralStation, grid: GridSpec, passable: Uint8Array): LateralHead[] {
	const { cols, rows, cellM, origin } = grid;
	return station.heads.map((head) => {
		const col = Math.min(cols - 1, Math.max(0, Math.floor((head.at[0] - origin[0]) / cellM)));
		const row = Math.min(rows - 1, Math.max(0, Math.floor((head.at[1] - origin[1]) / cellM)));
		let i = row * cols + col;
		let snapped = false;
		if (!passable[i]) {
			const near = nearestDiggable(grid, passable, head.at);
			if (near >= 0) {
				i = near;
				snapped = true;
			}
		}
		const c = i % cols;
		const r = (i / cols) | 0;
		return {
			headId: head.id,
			col: c,
			row: r,
			offsetM: dist(cellCenter(grid, c, r), head.at),
			snapped
		};
	});
}

/**
 * The solver input for one station's laterals.
 *
 * Must-reach cells carry what the heads standing in them draw, in Lph, so a
 * later hydraulic pass reads the real number off the network rather than
 * guessing from a count. `emitterLph` — the network default — is 0 precisely
 * because nothing should ever fall back to it: every must-reach cell here has
 * at least one head in it and names its own flow.
 */
export function buildLateralInput(
	station: LateralStation,
	yard: Yard,
	opts: LateralOptions = {}
): DripInput {
	const cellM = opts.cellM ?? LATERAL_CELL_M;
	const grid = lateralGrid(yard, cellM);
	const passable = diggableMask(grid, yard);

	// feedCells keeps the station's own head order, so the two lists zip.
	const lphAt = new Map<number, number>();
	feedCells(station, grid, passable).forEach((feed, k) => {
		const i = feed.row * grid.cols + feed.col;
		lphAt.set(i, (lphAt.get(i) ?? 0) + station.heads[k].flowLpm * LPH_PER_LPM);
	});

	const input: DripInput = {
		zoneId: station.id,
		grid,
		passable,
		source: valveCell(grid, passable, yard),
		emitters: [...lphAt.keys()]
			.sort((a, b) => a - b)
			.map((i) => ({ col: i % grid.cols, row: (i / grid.cols) | 0, lph: lphAt.get(i)! })),
		maxBands: Math.floor((opts.maxRunM ?? LATERAL_MAX_RUN_M) / cellM),
		emitterLph: 0
	};
	if (opts.seed !== undefined) input.seed = opts.seed;
	return input;
}

/**
 * Route every station's laterals.
 *
 * A station that will not solve keeps its place in the list with a null `net`
 * and a note saying so — the plan is allowed to be honest about a run it cannot
 * lay, and a caller that silently dropped it would leave heads with no pipe and
 * no explanation.
 */
export function routeLaterals(
	stations: readonly LateralStation[],
	yard: Yard,
	opts: LateralOptions = {}
): LateralNetwork[] {
	const cellM = opts.cellM ?? LATERAL_CELL_M;
	const maxRunM = opts.maxRunM ?? LATERAL_MAX_RUN_M;
	const grid = lateralGrid(yard, cellM);
	const passable = diggableMask(grid, yard);

	return stations.map((station) => {
		const heads = feedCells(station, grid, passable);
		const notes: string[] = [];
		for (const feed of heads) {
			if (feed.snapped)
				notes.push(
					`The head ${feed.headId} stands on ground that may not be dug; its pipe stops ` +
						`${feed.offsetM.toFixed(2)} m short and the riser covers the rest.`
				);
		}

		if (station.heads.length === 0) {
			notes.push(`Valve ${station.id} has no heads on it, so there is nothing to run pipe to.`);
			return { stationId: station.id, zoneId: station.zoneId, heads, net: null, notes };
		}

		const input = buildLateralInput(station, yard, opts);
		const net = solveDrip(input);
		if (!net)
			notes.push(
				`No run from the valve reaches all ${station.heads.length} sprinklers on ${station.id} ` +
					`within ${maxRunM} m while staying off the ground that may not be dug. Either those ` +
					`sprinklers need their own supply, or somewhere along the way has to be diggable.`
			);
		return { stationId: station.id, zoneId: station.zoneId, heads, net, notes };
	});
}

/**
 * A routed station as parts: 19 mm poly runs, the fittings that join them, and
 * a head on the end of each. The bend rules apply exactly as they do to drip —
 * poly sweeps a lone turn and buys elbows for a staircase.
 *
 * Throws on an unrouted station; there is nothing to materialize, and a caller
 * holding a `LateralNetwork` can see `net === null` for itself.
 */
export function materializeLaterals(lateral: LateralNetwork, yard: Yard): DripSystem {
	const { net } = lateral;
	if (!net) throw new Error(`station ${lateral.stationId} has no routed lateral to materialize`);

	// The station is not a hydrozone and has no plots of its own; materialize()
	// only reads `zone` to decide device kinds, and `deviceAt` has already
	// decided them, so an empty plot list is the honest thing to hand it.
	return materialize(
		net,
		{
			id: lateral.stationId,
			name: lateral.stationId,
			method: 'spray',
			plotIds: [],
			regimen: { minutes: 0, runsPerWeek: 0 }
		},
		yard,
		undefined,
		{
			runClass: LATERAL_PIPE_CLASS,
			deviceAt: (cell: DripCell) => ({
				kind: 'sprinkler-head',
				flowLph: cell.emitterLph ?? net.emitterLph
			})
		}
	);
}
