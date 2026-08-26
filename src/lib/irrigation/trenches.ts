/**
 * Shared trenches: the yard's networks are routed one after another, and each
 * one is told where the ground is already open.
 *
 * Until now every network was routed as a stranger. Station 2's lateral dug
 * its own corridor a cell away from station 1's, the drip line crossed both
 * without noticing, and the parts list added the three lengths up as though a
 * trencher charges by the pipe. None of that is how an install goes: you open
 * one trench and lay pipe beside pipe beside wire in it.
 *
 * This module is the memory that makes that possible. It holds the ground the
 * yard has opened so far — which cells, which edges, and WHOSE pipe is in
 * them — and answers two questions with it:
 *
 * - **To the OPEN planner, before a run is planned:** {@link OpenGround.lines}
 *   holds the polylines of the runs already laid, and the free space cuts them
 *   into corridors a meter a node the way it already cuts a plot boundary
 *   (freespace.ts `TRENCH_FOLLOW_FACTOR`). Until T-026-03 only the grid router
 *   knew about opened ground, so every station after the first shipped as the
 *   staircase that happened to be cheap; now the planner that chooses the
 *   SHAPE knows it too, and sharing decides which corridor a sweep takes
 *   rather than buying a comb.
 *
 * - **To the solver, before a run is routed:** {@link openGroundMask} says, on
 *   whatever raster that run is being solved on, which cells already have a
 *   trench in them (level {@link OPEN_TRENCH}) and which are beside one
 *   (level {@link BESIDE_TRENCH}). The solver reads that as a preference —
 *   `SHARED_TRENCH_WEIGHT` on the sampler, `SHARED_COST` in the deterministic
 *   router — never as a rule.
 *
 * - **To the parts list, after everything is routed:** {@link trenchLedger}
 *   counts a meter of ground ONCE no matter how many runs follow it, and says
 *   who is sharing it, so the person with the trencher is quoting from the
 *   ground they actually open.
 *
 * A trench is an edge between two neighboring cells, not a cell, which is why
 * meters are counted off edges: two cells touching diagonally are two dots on
 * a raster, not a trench between them. Networks laid on a DIFFERENT raster
 * (a drip net has its own, and dripline in a bed is not trench) are welcome to
 * read the mask — a drip line is glad to follow the corridor the mainline
 * opened — but contribute no meters to the ledger, because there is no honest
 * way to say a 0.4 m cell and a 0.5 m cell are the same ground.
 *
 * Units follow types.ts: meters, plan-local, y DOWN. Pure and framework-free —
 * no DOM, no `Math.random`; the same routing order always gives the same
 * ledger.
 */
import { networkPolylines } from './taut';
import type { DripNetwork, GridSpec, Vec2 } from './types';
import { E, N, S, W } from './types';
import { BESIDE_TRENCH, OPEN_TRENCH } from './wfc';

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/**
 * The ground a yard has opened so far, and whose pipe is in it.
 *
 * `cells` is what a later solve is offered; `edges` is what the parts list
 * counts. Both map to the labels of the runs that occupy them, in the order
 * the runs were laid, without repeats — so a cell reads "z-front-s1, then the
 * drip line came through too".
 */
export interface OpenGround {
	/** The raster meters are counted on — the yard's trench raster. */
	grid: GridSpec;
	/** Cell index (`row * cols + col`) → the runs whose pipe passes through it. */
	cells: Map<number, string[]>;
	/** Edge key (see {@link edgeKey}) → the runs that follow that edge. */
	edges: Map<string, string[]>;
	/**
	 * The trenches as they were really LAID — one polyline per run of every
	 * network recorded, in the order they went in the ground.
	 *
	 * The cells and the edges above are the raster's account of the same
	 * ground, and they are what a raster solver can read. A planner working in
	 * continuous space cannot use them: a chain of cells is a staircase, and
	 * offering a staircase as a corridor is offering the very shape this
	 * project spent T-019-01 getting rid of. So the line itself is kept, and
	 * freespace.ts walks it at a node a meter.
	 */
	lines: Vec2[][];
}

/** An empty record of open ground on one raster: nothing dug yet. */
export function openGround(grid: GridSpec): OpenGround {
	return { grid, cells: new Map(), edges: new Map(), lines: [] };
}

/** Name an edge from its lower end, so both of its cells agree on the name. */
function edgeKey(aC: number, aR: number, bC: number, bR: number): string {
	return bR < aR || (bR === aR && bC < aC) ? `${bC},${bR}>${aC},${aR}` : `${aC},${aR}>${bC},${bR}`;
}

/** Add `label` to a list, keeping first-seen order and never repeating it. */
function claim<K>(map: Map<K, string[]>, key: K, label: string): void {
	const owners = map.get(key);
	if (!owners) map.set(key, [label]);
	else if (!owners.includes(label)) owners.push(label);
}

/** Whether a network is laid on the very same raster the ground is counted on. */
function sameRaster(a: GridSpec, b: GridSpec): boolean {
	return a.cellM === b.cellM && a.origin[0] === b.origin[0] && a.origin[1] === b.origin[1];
}

/**
 * Record one routed run: its cells become ground later runs may share, and its
 * edges become meters the ledger counts once.
 *
 * `label` is what the parts list will call this run out loud — a station id,
 * `the mainline`, `the valve wire`. A null network (a run that would not
 * solve, or a leg with nothing to dig) records nothing. A network on another
 * raster records nothing either: see the module note.
 */
export function recordTrench(
	ground: OpenGround,
	label: string,
	net: DripNetwork | null | undefined
): void {
	if (!net || !sameRaster(net.grid, ground.grid)) return;
	// The lines first, and under the very same raster gate the meters are: a
	// network laid on another raster is dripline on a bed, not trench, and
	// there is no ground open along it to drop a second pipe into.
	for (const line of networkPolylines(net)) if (line.length >= 2) ground.lines.push(line);
	const { cols } = ground.grid;
	for (const cell of net.cells) {
		claim(ground.cells, cell.row * cols + cell.col, label);
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			const nc = cell.col + DC[d];
			const nr = cell.row + DR[d];
			claim(ground.edges, edgeKey(cell.col, cell.row, nc, nr), label);
		}
	}
	// A looped ladder's return header is pipe outside the cell tree (types.ts,
	// `ClosureSegment`) — the band walk never sees it, but a trencher does. So
	// its ground is claimed like any other run's: the two cells each leg joins,
	// and the edge between them where they are neighbors.
	for (const leg of net.closureSegments ?? []) {
		claim(ground.cells, leg.from.row * cols + leg.from.col, label);
		claim(ground.cells, leg.to.row * cols + leg.to.col, label);
		const dc = Math.abs(leg.to.col - leg.from.col);
		const dr = Math.abs(leg.to.row - leg.from.row);
		if (dc + dr === 1)
			claim(ground.edges, edgeKey(leg.from.col, leg.from.row, leg.to.col, leg.to.row), label);
		if (leg.points.length >= 2) ground.lines.push(leg.points.map((p) => [p[0], p[1]] as Vec2));
	}
}

/**
 * What the next solve on `grid` should be told about ground already opened:
 * {@link OPEN_TRENCH} where a trench runs through the cell,
 * {@link BESIDE_TRENCH} within one cell of one, 0 on fresh ground.
 *
 * `grid` need not be the raster the ground is counted on. A cell is looked up
 * by where its center falls in the world, so a drip zone solving on its own
 * finer raster still sees the mainline corridor as ground worth following —
 * it simply contributes no meters back (see {@link recordTrench}).
 */
export function openGroundMask(ground: OpenGround, grid: GridSpec): Uint8Array {
	const { cols, rows, cellM, origin } = grid;
	const mask = new Uint8Array(cols * rows);
	if (ground.cells.size === 0) return mask;

	const g = ground.grid;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const x = origin[0] + (c + 0.5) * cellM;
			const y = origin[1] + (r + 0.5) * cellM;
			const gc = Math.floor((x - g.origin[0]) / g.cellM);
			const gr = Math.floor((y - g.origin[1]) / g.cellM);
			if (gc < 0 || gc >= g.cols || gr < 0 || gr >= g.rows) continue;
			if (ground.cells.has(gr * g.cols + gc)) mask[r * cols + c] = OPEN_TRENCH;
		}
	}

	// Then the ground beside it, one cell out including the diagonals: that is
	// where a run heading for the shared corridor passes on its way in.
	const beside = new Uint8Array(cols * rows);
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			if (mask[r * cols + c] !== OPEN_TRENCH) continue;
			for (let dr = -1; dr <= 1; dr++) {
				for (let dc = -1; dc <= 1; dc++) {
					const nc = c + dc;
					const nr = r + dr;
					if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
					if (mask[nr * cols + nc] !== OPEN_TRENCH) beside[nr * cols + nc] = BESIDE_TRENCH;
				}
			}
		}
	}
	for (let i = 0; i < mask.length; i++) if (beside[i]) mask[i] = BESIDE_TRENCH;
	return mask;
}

/** One stretch of ground and the runs that all follow it. */
export interface TrenchShare {
	/** The runs sharing it, in the order they were laid. */
	owners: string[];
	/** Ground they share, meters. */
	meters: number;
}

/** What the yard's trenching comes to, and how much of it is shared. */
export interface TrenchLedger {
	/** Ground opened, meters — a meter two runs both follow counted ONCE. */
	totalM: number;
	/** Of that, the meters carrying two or more runs. */
	sharedM: number;
	/** The meters only one run uses: `totalM - sharedM`. */
	soleM: number;
	/** Every distinct set of sharers, longest stretch first. */
	shares: TrenchShare[];
}

/** Ledger order: most ground first, then by the sharers' names, so it never moves. */
function byShare(a: TrenchShare, b: TrenchShare): number {
	if (b.meters !== a.meters) return b.meters - a.meters;
	const an = a.owners.join(', ');
	const bn = b.owners.join(', ');
	return an < bn ? -1 : an > bn ? 1 : 0;
}

/** The ground opened, counted once, with the sharing broken out by who shares it. */
export function trenchLedger(ground: OpenGround): TrenchLedger {
	const { cellM } = ground.grid;
	const byOwners = new Map<string, TrenchShare>();
	let totalM = 0;
	let sharedM = 0;
	for (const owners of ground.edges.values()) {
		totalM += cellM;
		if (owners.length < 2) continue;
		sharedM += cellM;
		const k = owners.join(' ');
		const seen = byOwners.get(k);
		if (seen) seen.meters += cellM;
		else byOwners.set(k, { owners: [...owners], meters: cellM });
	}
	return {
		totalM,
		sharedM,
		soleM: totalM - sharedM,
		shares: [...byOwners.values()].sort(byShare)
	};
}

/** How many sharing groups a sentence names before it starts counting them. */
export const SHARES_NAMED = 3;

/** "a, b and c" — an English list, not a comma-joined one. */
function andList(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? '';
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The sharing, said out loud: "34.0 m of that is trench more than one run
 * follows — 21.5 m shared by the mainline and the valve wire, …".
 *
 * Empty string when nothing is shared, so a caller can drop the whole clause
 * rather than print a sentence saying nothing happened.
 */
export function trenchSharingNote(ledger: TrenchLedger): string {
	if (ledger.shares.length === 0) return '';
	const named = ledger.shares
		.slice(0, SHARES_NAMED)
		.map((share) => `${share.meters.toFixed(1)} m shared by ${andList(share.owners)}`);
	const rest = ledger.shares.length - named.length;
	if (rest > 0) named.push(`and ${rest} more shared stretch${rest === 1 ? '' : 'es'}`);
	return `${ledger.sharedM.toFixed(1)} m of that is trench more than one run follows — ${named.join(', ')}`;
}
