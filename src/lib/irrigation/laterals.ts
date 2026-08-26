/**
 * Laterals: the pipe from a valve out to the sprinklers it turns on.
 *
 * Heads get placed (heads.ts) and grouped onto valves (stations.ts), and then
 * nothing feeds them. This module fills that gap, and since T-013-02 it does it
 * with the DETERMINISTIC router (steiner.ts): a station's terminals are fixed —
 * the valve box at one end, the heads at the other — so there is no layout to
 * discover, and the refined greedy tree is the best known run. It still speaks
 * the same solver input the banded-WFC solver takes, because the question is
 * the same question: run one connected tree from one source to a set of points,
 * through ground you are allowed to dig, without staircasing. Reading that
 * input's words for a sprinkler station:
 *
 * - **source** — the station's valve, which sits in one of the manifold's
 *   valve boxes (manifold.ts). Without a manifold in hand it falls back to the
 *   diggable cell nearest the tap, and every station shares it.
 * - **must-reach cell** (the solver calls it an emitter) — the cell a head
 *   stands in. Two heads in one cell is fine; that is one tee with two risers.
 * - **passable** — `isDiggable` (keep-out.ts), the one place that decides where
 *   a pipe may be buried.
 * - **band** — distance from the valve in cells, capped at a 90 m lateral run.
 *
 * Connectivity, tree topology and turn pricing all come free from that. The
 * router is not forked and not copied: what is here is the translation. What
 * banded WFC would have laid instead is priced once per station and written
 * into the run's notes — information for a person reading the plan, never a
 * vote on what ships.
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
	HeadRow,
	Hydrozone,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	Yard
} from './types';
import type { DripSystem, PipeClass, SwingConnection } from './components';
import { SWING_PIPE_MAX_M } from './components';
import type { DripInput } from './wfc';
import type { Station } from './stations';
import type { Manifold } from './manifold';
import type { SupplyRouter } from './steiner';
import { routeSupply } from './steiner';
import type { OpenGround } from './trenches';
import { openGroundMask, recordTrench } from './trenches';
import { riskFor } from './risk';
import { diggableMask } from './keep-out';
import { portalGateFor } from './portals';
import { chooseFeedPoint } from './feed-choice';
import { tapPressureKPa } from './supply';
import { materialize } from './materialize';
import type { Profiler } from './profile';
import { dist } from './geometry';
import { nearestOnLines, networkPolylines, servingCell } from './taut';
import { TRENCH_CELL_M, cellCenter, nearestDiggableCell, trenchGrid, valveBoxOf } from './manifold';

/** Liters/hour in one liter/minute — heads are labeled Lpm, the solver reads Lph. */
const LPH_PER_LPM = 60;

/**
 * Lateral grid resolution, meters — the trench raster itself (manifold.ts), so
 * a meter of ground a lateral opens is the same meter the mainline opened.
 */
export const LATERAL_CELL_M = TRENCH_CELL_M;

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
	/**
	 * The rows those heads stand in (heads.ts `HeadRow`), narrowed to this
	 * valve — indices into {@link heads}, in order along each row.
	 *
	 * A station is a slice of a zone's heads, so a row of the LAYOUT can land
	 * on two valves; each keeps the part of it that is really on its own run,
	 * and a row left with nothing on this valve is dropped. Empty where the
	 * layout laid no rows at all — a curved lawn paced out along its boundary —
	 * which is the honest answer and not a missing lookup.
	 */
	rows: HeadRow[];
}

/** Where one head takes its water off the lateral. */
export interface LateralHead {
	headId: string;
	/** The pipe cell the head is fed from. */
	col: number;
	row: number;
	/**
	 * How far the pipe really passes from the head, meters — the length of
	 * swing pipe between the two ({@link SWING_PIPE_MAX_M}). Measured on the
	 * run as it is LAID once there is one, and off the feeding cell's center
	 * before that. Larger than the swing's own ceiling only where the head
	 * stands on ground that may not be dug and the pipe had to stop short.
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
	/**
	 * The last eighteen inches, one per head (T-023-01): where the lateral
	 * passes, where the head stands, and the flexible swing pipe between them.
	 * Empty where the run would not solve. Never pipe to buy by the meter and
	 * never ground to open — see components.ts `SWING_ASSEMBLY`.
	 */
	swings: SwingConnection[];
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
	/**
	 * The manifold the valves live in (manifold.ts). Each station's run opens
	 * at the box its own solenoid sits in. Absent, every station falls back to
	 * the diggable cell nearest the tap — the pre-manifold behavior, kept so a
	 * caller holding only a station list can still route it.
	 */
	manifold?: Manifold;
	/**
	 * The yard's open ground (trenches.ts) — the mainline's trench, and every
	 * station routed before this one. Present, {@link routeLaterals} lays the
	 * stations THIRSTIEST FIRST and hands each solve the ground its
	 * predecessors opened, so the runs collapse onto shared corridors instead
	 * of each digging its own. Absent, every station is routed as a stranger,
	 * exactly as it was before T-011-03.
	 */
	openGround?: OpenGround;
	/**
	 * Which router lays the run (default `steiner`, and nothing shipping ever
	 * asks for anything else). A station's terminals are fixed — the valve box
	 * at one end, the heads at the other — so the deterministic tree is simply
	 * the best known route. The `wfc` setting is here so a test can dig the
	 * same yard the old way and measure the difference.
	 */
	router?: SupplyRouter;
	/**
	 * Plan supply runs in the OPEN — on true free-space Euclidean distances —
	 * before validating them on the grid (T-019-01, open-tree.ts). Default true,
	 * and true is the shipping behavior.
	 *
	 * Only a test standing up the pre-T-019-01 control has any business turning
	 * it off. Routing only: no hard rule, no domain and no validator reads it,
	 * and the banded-WFC solver does not read it at all.
	 */
	openRoute?: boolean;
	/**
	 * Offer every station's run as a constructed TRIDENT as well as a
	 * free-space Steiner tree, and ship whichever costs the installer less
	 * (T-024-02, trident.ts). Default true, and true is the shipping behavior.
	 *
	 * Only a test standing up the pre-T-024-02 control has any business turning
	 * it off. Routing only: no hard rule, no domain and no validator reads it,
	 * and both shapes are held to exactly the same validator.
	 */
	trident?: boolean;
	/**
	 * Offer every station's run as constructed ROW LINES as well — one straight
	 * pull down each row of heads the layout laid, with a header joining their
	 * ends (T-026-02, row-lines.ts). Default true, and true is the shipping
	 * behavior; it changes nothing on a station whose heads stand in no rows.
	 *
	 * Only a test standing up the pre-T-026-02 control has any business turning
	 * it off. Routing only: no hard rule, no domain and no validator reads it.
	 */
	rowLines?: boolean;
	/**
	 * What a meter of 19 mm lateral inside a TREE'S RISK DISK costs, as a
	 * multiple of the same meter on ordinary ground (risk.ts). Default
	 * `RISK_COST_FACTOR`, and that is the shipping behavior: a sprinkler
	 * lateral is pressurized pipe, always dug, and the trench beside a trunk is
	 * the one somebody has to reopen through roots.
	 *
	 * Only a test standing up the pre-T-023-02 control has any business setting
	 * it to 1. Routing only: no hard rule and no validator reads it.
	 */
	riskFactor?: number;
	/**
	 * The zones the stations belong to, so a run knows which ground is the
	 * ground it waters and can be brought across its edge ONCE (portals.ts).
	 * Absent — a caller holding only stations — the run falls back to the plots
	 * its own heads stand in, which is the same answer wherever a station
	 * covers its whole zone.
	 */
	zones?: readonly Hydrozone[];
	/**
	 * Whether a head is reached through its SWING PIPE (T-023-01, default true
	 * — the shipping behavior): the run satisfies a head by passing within
	 * {@link SWING_PIPE_MAX_M} of it rather than by bending to touch it, so a
	 * trunk holds its line past a row of slightly offset heads.
	 *
	 * Only a test standing up the pre-T-023-01 control, where every head bent
	 * the trunk to itself, has any business turning this off. Routing only: no
	 * hard rule and no validator reads it, and the swing assemblies are counted
	 * either way — they are how a head is plumbed, not how it is routed to.
	 */
	swing?: boolean;
	/**
	 * Whether a run is held to ONE way into each piece of the ground it waters
	 * (portals.ts, default true — the shipping behavior).
	 *
	 * Only a test standing up the pre-T-016-01 control, where a run walked onto
	 * the grass as many times as the search felt like, has any business turning
	 * this off.
	 */
	portals?: boolean;
	/**
	 * Pressure at the valve, kPa — what the run is fed at, and the number the
	 * even-watering band is a fraction of. Defaults to what the yard's tap can
	 * lean on ({@link tapPressureKPa}), which is what the rest of the plan
	 * prices against.
	 */
	inletKPa?: number;
	/**
	 * Whether the run's feed point is chosen for the pressure it saves
	 * (feed-choice.ts, default true — the shipping behavior).
	 *
	 * Only a test standing up the pre-T-016-02 control, where a run was fed
	 * wherever the shortest approach happened to land, has any business turning
	 * this off.
	 */
	feedPoint?: boolean;
}

/** Resolve `Station.headIds` against the layouts the heads came from. */
export function lateralStations(
	stations: readonly Station[],
	sprinklers: readonly SprinklerLayout[]
): LateralStation[] {
	const byId = new Map<string, SprinklerHead>();
	// Which row of which layout each head stands in, by head id — the layout's
	// own answer, carried across rather than re-derived from the positions.
	const rowOf = new Map<string, { key: string; bearingDeg: number; order: number }>();
	for (const layout of sprinklers) {
		for (const head of layout.heads) byId.set(head.id, head);
		layout.rows.forEach((row, ri) => {
			row.heads.forEach((hi, order) => {
				const head = layout.heads[hi];
				if (head)
					rowOf.set(head.id, { key: `${layout.zoneId}#${ri}`, bearingDeg: row.bearingDeg, order });
			});
		});
	}
	const out: LateralStation[] = [];
	for (const station of stations) {
		if (!station.headIds) continue; // a drip station: its pipe is the network itself
		const heads: SprinklerHead[] = [];
		for (const id of station.headIds) {
			const head = byId.get(id);
			if (head) heads.push(head);
		}
		// The layout's rows, narrowed to the heads this valve actually turns on
		// and kept in the layout's own order — across the lawn, and along each
		// row. A row with nothing left on this station is not a row here.
		const buckets = new Map<
			string,
			{ bearingDeg: number; on: Array<{ i: number; order: number }> }
		>();
		const keyOrder: string[] = [];
		heads.forEach((head, i) => {
			const row = rowOf.get(head.id);
			if (!row) return;
			let bucket = buckets.get(row.key);
			if (!bucket) {
				bucket = { bearingDeg: row.bearingDeg, on: [] };
				buckets.set(row.key, bucket);
				keyOrder.push(row.key);
			}
			bucket.on.push({ i, order: row.order });
		});
		const rows: HeadRow[] = keyOrder.map((key) => {
			const bucket = buckets.get(key)!;
			return {
				heads: [...bucket.on].sort((a, b) => a.order - b.order).map((m) => m.i),
				bearingDeg: bucket.bearingDeg
			};
		});
		out.push({ id: station.id, zoneId: station.zoneId, heads, rows });
	}
	return out;
}

/** The grid every station of one yard is routed on — the yard's trench raster. */
const lateralGrid = trenchGrid;

/**
 * The valve this station is fed from, as a cell: the box its solenoid sits in.
 *
 * Without a manifold — or for a station no box claims — the run opens at the
 * diggable cell nearest the tap, which is where every station opened before
 * T-009-02 put the valves in boxes.
 */
function valveCell(
	grid: GridSpec,
	passable: Uint8Array,
	yard: Yard,
	stationId: string,
	manifold?: Manifold
): { col: number; row: number } {
	const box = manifold ? valveBoxOf(manifold, stationId) : null;
	if (box && passable[box.cell.row * grid.cols + box.cell.col]) return box.cell;
	const i = nearestDiggableCell(grid, passable, yard.poc);
	if (i < 0) return { col: 0, row: 0 }; // no diggable ground at all; the router refuses it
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
			const near = nearestDiggableCell(grid, passable, head.at);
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
	const atCell = new Map<number, { lph: number; heads: SprinklerHead[] }>();
	/** Which cell each head of the station is fed from, by its own index. */
	const cellOfHead: number[] = [];
	feedCells(station, grid, passable).forEach((feed, k) => {
		const i = feed.row * grid.cols + feed.col;
		cellOfHead[k] = i;
		const seen = atCell.get(i) ?? { lph: 0, heads: [] };
		seen.lph += station.heads[k].flowLpm * LPH_PER_LPM;
		seen.heads.push(station.heads[k]);
		atCell.set(i, seen);
	});

	// The last eighteen inches (T-023-01): a head is REACHED, not plumbed to.
	// The terminal it stands for is a disk of swing pipe around where it really
	// stands, so a trunk can hold its line past a row of heads a hand's width
	// either side of it instead of bending to touch each one. A cell holding two
	// heads is left as a plain cell — that is one tee with two risers, and there
	// is no single point to aim a disk at.
	const relax = opts.swing !== false;
	const input: DripInput = {
		zoneId: station.id,
		grid,
		passable,
		source: valveCell(grid, passable, yard, station.id, opts.manifold),
		emitters: [...atCell.keys()]
			.sort((a, b) => a - b)
			.map((i) => {
				const seen = atCell.get(i)!;
				const cell = { col: i % grid.cols, row: (i / grid.cols) | 0, lph: seen.lph };
				if (!relax || seen.heads.length !== 1) return cell;
				return { ...cell, at: seen.heads[0].at, reachM: SWING_PIPE_MAX_M };
			}),
		maxBands: Math.floor((opts.maxRunM ?? LATERAL_MAX_RUN_M) / cellM),
		emitterLph: 0
	};
	// The rows, translated from heads to the TERMINALS the router speaks in:
	// one entry per emitter, in order along the row. Two heads sharing a cell
	// share an emitter and the row names it once — that is one tee with two
	// risers, and the row still runs straight through it.
	const emitterAt = new Map<number, number>();
	input.emitters.forEach((e, i) => emitterAt.set(e.row * grid.cols + e.col, i));
	const headRows = station.rows
		.map((row) => {
			const seen = new Set<number>();
			const emitters: number[] = [];
			for (const hi of row.heads) {
				const at = emitterAt.get(cellOfHead[hi]);
				if (at === undefined || seen.has(at)) continue;
				seen.add(at);
				emitters.push(at);
			}
			return { emitters, bearingDeg: row.bearingDeg };
		})
		.filter((row) => row.emitters.length > 0);
	if (headRows.length > 0) input.headRows = headRows;
	if (opts.seed !== undefined) input.seed = opts.seed;
	// The trees (T-023-02). A lateral holds line pressure and lives in a trench,
	// so its meters under a tree are meters somebody reopens through roots.
	input.risk = riskFor(yard, grid, opts.riskFactor);
	// The hard rail (T-016-03): a path that would eat the zone's WHOLE pressure
	// budget before the water gets there is not a run, it is a fantasy — there
	// is nothing left at the end of it — so the router refuses to grow one, the
	// same kind of ceiling as `maxBands` and enforced in the same place.
	//
	// Priced at the SMALLEST draw on the run, which makes the rail a genuine
	// lower bound: every meter of pipe carries at least what the one device on
	// the end of it takes, so a path the rail refuses is a path no honest
	// accounting of the flow could have saved. Pricing at the station's whole
	// flow would be arithmetic about a pipe that does not exist — only the
	// first meter carries the whole station — and it refuses runs that audit
	// green. This is a rail, not the audit: it exists so the remediation ladder
	// starts from trees that could plausibly hold water, and hydraulic-audit.ts,
	// walking the real flow down the real pipe, is what decides whether they do.
	const inletKPa = opts.inletKPa ?? tapPressureKPa(yard);
	const leastLph = Math.min(...input.emitters.map((e) => e.lph ?? input.emitterLph));
	if (inletKPa > 0 && leastLph > 0)
		input.lossRail = { cls: LATERAL_PIPE_CLASS, flowLph: leastLph, budgetKPa: inletKPa };
	// Ground the mainline and the earlier stations already opened, as of right
	// now: the mask is read fresh per station, because the station before this
	// one has just added its own trench to it.
	if (opts.openGround) input.openGround = openGroundMask(opts.openGround, grid);
	// One way in (T-016-01): where this run crosses onto the grass it feeds is
	// decided here, before a cell of it is routed.
	const gate =
		opts.portals === false ? null : portalGateFor(input, yard, zonePlotIds(station, opts));
	if (gate) input.portals = gate;
	return input;
}

/**
 * The plots this station's run is crossing into: its zone's, where the caller
 * handed the zones over, and otherwise the plots its own heads stand in.
 */
function zonePlotIds(station: LateralStation, opts: LateralOptions): string[] {
	const zone = opts.zones?.find((z) => z.id === station.zoneId);
	if (zone) return zone.plotIds;
	const ids = new Set<string>();
	for (const head of station.heads) ids.add(head.plotId);
	return [...ids].sort();
}

/** What one valve draws, Lpm — the heads on it, added up. */
export function stationFlowLpm(station: LateralStation): number {
	return station.heads.reduce((sum, head) => sum + head.flowLpm, 0);
}

/**
 * The order the yard's laterals are laid: thirstiest valve first, ties by
 * station id so the same yard always digs in the same order.
 *
 * Thirstiest first because the biggest station's run is the one with the least
 * room to wander — it feeds the most heads over the longest pipe — so it
 * should pick its corridor while the yard is still open, and the smaller runs
 * should be the ones bending to join it.
 */
export function lateralOrder(stations: readonly LateralStation[]): LateralStation[] {
	return [...stations].sort(
		(a, b) => stationFlowLpm(b) - stationFlowLpm(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
	);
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

	// The DIGGING order and the LIST order are two different things: the yard
	// is dug thirstiest valve first so the later runs can share what the
	// earlier ones opened, and the list comes back in the caller's own order so
	// nothing downstream has to care which run went in the ground first.
	const routed = new Map<string, LateralNetwork>();
	for (const station of lateralOrder(stations)) {
		const lateral = routeOne(station, yard, grid, passable, maxRunM, opts);
		if (opts.openGround) recordTrench(opts.openGround, station.id, lateral.net);
		routed.set(station.id, lateral);
	}
	return stations.map((station) => routed.get(station.id)!);
}

/** One station's run, solved against the ground as it stands right now. */
function routeOne(
	station: LateralStation,
	yard: Yard,
	grid: GridSpec,
	passable: Uint8Array,
	maxRunM: number,
	opts: LateralOptions
): LateralNetwork {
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
		return { stationId: station.id, zoneId: station.zoneId, heads, net: null, swings: [], notes };
	}

	// The input carries the one way in this station's ground is crossed at
	// (portals.ts); routeSupply is what decides whether the run needs holding
	// to it.
	const input = buildLateralInput(station, yard, opts);
	const route = {
		tubing: LATERAL_PIPE_CLASS,
		yard,
		// A lateral is trenched end to end and runs out to a lattice of heads,
		// so the constructed trident (trident.ts) is a real answer for it and
		// gets to compete with the free-space tree on the installer's bill
		// (T-024-02).
		trident: opts.trident !== false,
		rowLines: opts.rowLines !== false,
		// The trenches the mainline and the earlier stations have already cut,
		// as they were laid — read fresh per station off the same record the
		// mask above comes from, so the open planner and the grid router are
		// looking at the one yard (T-026-03, trenches.ts).
		...(opts.openGround ? { trenchLines: opts.openGround.lines } : {}),
		...(opts.router ? { router: opts.router } : {}),
		...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute })
	};
	let net = routeSupply(input, route);
	if (!net)
		notes.push(
			`No run from the valve reaches all ${station.heads.length} sprinklers on ${station.id} ` +
				`within ${maxRunM} m while staying off the ground that may not be dug. Either those ` +
				`sprinklers need their own supply, or somewhere along the way has to be diggable.`
		);

	// Feed the middle (T-016-02): the run is laid, so now ask whether bringing
	// the supply onto this ground somewhere else would cost the last head less
	// pressure — and whether that is worth what it costs to install.
	if (net && opts.feedPoint !== false) {
		const choice = chooseFeedPoint(input, net, {
			pressure: {
				cls: LATERAL_PIPE_CLASS,
				inletKPa: opts.inletKPa ?? tapPressureKPa(yard)
			},
			route
		});
		net = choice.net;
		notes.push(...choice.notes);
	}

	// The run is laid, so now the last eighteen inches can be measured on the
	// pipe as it really lies rather than on the cell the router stepped through.
	const closed = net ? closeTheGap(station, heads, net, yard) : { heads, swings: [] };
	return {
		stationId: station.id,
		zoneId: station.zoneId,
		heads: closed.heads,
		net,
		swings: closed.swings,
		notes
	};
}

/**
 * Close the gap between the laid run and every head on it: the swing assembly.
 *
 * The take-off is the point of the run's own polyline that passes closest to
 * the head — which is where a person cutting a tee into 19 mm poly would
 * actually cut one — and the cell that point falls in is the cell that feeds
 * the head, which is what the remediation ladder and the pressure walk read.
 * Where the run somehow never gets a cell of its own near the head, the feed
 * cell the router was handed stands, and the swing is measured to it; that
 * length is what {@link SWING_PIPE_MAX_M} is checked against.
 */
function closeTheGap(
	station: LateralStation,
	pre: readonly LateralHead[],
	net: DripNetwork,
	yard: Yard
): { heads: LateralHead[]; swings: SwingConnection[] } {
	const lines = networkPolylines(net, yard);
	const { cols } = net.grid;
	const flagged = new Set(net.cells.filter((c) => c.emitter).map((c) => c.row * cols + c.col));
	const heads: LateralHead[] = [];
	const swings: SwingConnection[] = [];
	pre.forEach((feed, k) => {
		const head = station.heads[k];
		const near = nearestOnLines(lines, head.at);
		let { col, row } = feed;
		let from = cellCenter(net.grid, col, row);
		let lengthM = feed.offsetM;
		if (near) {
			// The take-off is where the pipe really passes closest, whether the
			// run was relaxed or plumbed straight to the cell — that is where a
			// person cuts the tee, and it is the length they cut the swing pipe to.
			from = near.at;
			lengthM = near.distM;
		}
		// The CELL, though, is the one the network says serves this head, and a
		// run that came all the way to the head's own cell has already answered
		// that. Only a run that stopped short is asked where it passes closest —
		// the same reading of the reach `validateNetwork` makes.
		if (!flagged.has(row * cols + col) && near) {
			const cell = servingCell(net, near.at);
			if (cell) {
				col = cell.col;
				row = cell.row;
			}
		}
		heads.push({ ...feed, col, row, offsetM: lengthM });
		swings.push({ headId: head.id, from, to: head.at, lengthM });
	});
	return { heads, swings };
}

/**
 * A routed station as parts: 19 mm poly runs, the fittings that join them, and
 * a head on the end of each. The bend rules apply exactly as they do to drip —
 * poly sweeps a lone turn and buys elbows for a staircase.
 *
 * Throws on an unrouted station; there is nothing to materialize, and a caller
 * holding a `LateralNetwork` can see `net === null` for itself.
 */
export function materializeLaterals(
	lateral: LateralNetwork,
	yard: Yard,
	profiler?: Profiler
): DripSystem {
	const { net } = lateral;
	if (!net) throw new Error(`station ${lateral.stationId} has no routed lateral to materialize`);

	// Where each head really stands, by the cell that feeds it — so the head
	// glyph is drawn on the head rather than in the middle of the cell its
	// swing pipe reaches across. A cell feeding two heads has no single place
	// to stand, so it keeps the cell center, which is where its tee goes.
	const { cols } = net.grid;
	const standing = new Map<number, Vec2 | null>();
	for (const feed of lateral.heads) {
		const i = feed.row * cols + feed.col;
		const head = headAt(lateral, feed.headId);
		standing.set(i, standing.has(i) ? null : (head ?? null));
	}

	// The station is not a hydrozone and has no plots of its own; materialize()
	// only reads `zone` to decide device kinds, and `deviceAt` has already
	// decided them, so an empty plot list is the honest thing to hand it.
	const system = materialize(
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
			deviceAt: (cell: DripCell) => {
				const stands = standing.get(cell.row * cols + cell.col) ?? null;
				return {
					kind: 'sprinkler-head' as const,
					flowLph: cell.emitterLph ?? net.emitterLph,
					...(stands ? { at: stands } : {})
				};
			},
			...(profiler ? { profiler } : {})
		}
	);

	// The last eighteen inches ride along on the system, because that is where
	// the parts list and the drawing read them. They are NOT segments: a swing
	// is a kit somebody buys and bends by hand, never meters off the roll and
	// never a meter of trench.
	return { ...system, swings: lateral.swings.map((swing) => ({ ...swing })) };
}

/** Where one head of a routed station stands, or null when the layout lost it. */
function headAt(lateral: LateralNetwork, headId: string): Vec2 | null {
	const swing = lateral.swings.find((s) => s.headId === headId);
	return swing ? swing.to : null;
}
