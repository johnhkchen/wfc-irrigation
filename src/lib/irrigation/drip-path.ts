/**
 * Drawing geometry for laid drip tubing: a solved `DripNetwork` becomes a
 * handful of continuous polylines with the corners already resolved, so the
 * plan can draw poly the way poly behaves.
 *
 * The rule is the one bends.ts already applies to the parts list, read here
 * for the picture instead of the invoice: a lateral sweeps an isolated turn on
 * its own (`swept`), and a turn that sits right next to another turn is a
 * staircase the tubing cannot make — those keep a real elbow (`fitting`) and
 * are drawn square, with a dot where the part goes. The source cell is the
 * kit, never a fitting, so a turn there is simply swept.
 *
 * Nothing here decides hardware. It reads a network and hands back path data;
 * the counted, purchased truth stays with materialize.ts + bends.ts.
 *
 * Units follow types.ts: meters, plan-local, y down. Pure and framework-free.
 */
import { PIPE_BEND_POLICY, minBendRadiusM } from './bends';
import type { PipeClass } from './components';
import type { DripCell, DripNetwork, Vec2 } from './types';
import { E, N, S, W } from './types';

/**
 * How far back from a swept corner the curve starts, meters. Sub-cell by a
 * wide margin (cells are 0.4 m), so a rounded turn never reaches into the
 * neighboring cell's geometry, and comfortably above 13 mm poly's own
 * minimum bend radius (≈ 0.14 m) so the drawn curve is one the pipe could
 * really take.
 */
export const SWEEP_RADIUS_M = 0.18;

/**
 * The pipe class a solved network's runs are laid in, unless the caller names
 * another. Drip is 13 mm poly; a sprinkler lateral (laterals.ts) is the same
 * solver's network laid in 19 mm poly, and the mainline (manifold.ts) is rigid
 * PVC that elbows every corner rather than sweeping it — which is exactly what
 * this constant decides, so it is a parameter rather than a fact.
 */
const RUN_CLASS: PipeClass = 'lateral-13mm';

/** What happens to the tubing where a run changes direction. */
export type TurnKind =
	/** The pipe sweeps it — drawn as a curve, no part to buy. */
	| 'swept'
	/** A real elbow — drawn square, with a fitting dot. */
	| 'fitting';

/** One continuous stretch of tubing, source-end first. */
export interface DripRun {
	/** Cell centers along the run, ordered source → leaf. */
	points: Vec2[];
	/** SVG path data for `points`, corners already resolved. */
	d: string;
}

/** Everything the plan needs to draw one zone's tubing. */
export interface DripDrawing {
	/** Continuous runs; every piece of tubing appears in exactly one. */
	runs: DripRun[];
	/** Where a turn really needs an elbow — one dot each. */
	fittings: Vec2[];
}

// Direction indices, N E S W — same order and deltas as wfc.ts (y is down).
const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const;

const key = (col: number, row: number): string => `${col},${row}`;

const popc4 = (m: number): number => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

/** Two connections facing each other — the pipe runs straight through. */
const isStraight = (mask: number): boolean => mask === (N | S) || mask === (E | W);

/** A cell where the pipe changes direction: two connections, not opposed. */
const isTurn = (cell: DripCell): boolean =>
	popc4(cell.connections) === 2 && !isStraight(cell.connections);

/** Three or four ways out — a tee or a cross, where runs meet rather than turn. */
const isJunction = (cell: DripCell): boolean => popc4(cell.connections) >= 3;

const round3 = (n: number): number => Number(n.toFixed(3));

const pt = (p: Vec2): string => `${round3(p[0])} ${round3(p[1])}`;

/**
 * Resolve one zone's tubing into drawable runs.
 *
 * `radiusM` is how far back from a corner a sweep starts; it is clamped per
 * corner to half of the shorter leg, so a short run cannot round itself away.
 *
 * `cls` is what the run is made of — it decides which corners the pipe can
 * sweep and which have to buy an elbow. Poly sweeps, PVC does not.
 */
export function dripDrawing(
	net: DripNetwork,
	radiusM: number = SWEEP_RADIUS_M,
	cls: PipeClass = RUN_CLASS
): DripDrawing {
	const { cellM, origin } = net.grid;
	const center = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];

	const byCell = new Map<string, DripCell>();
	for (const c of net.cells) byCell.set(key(c.col, c.row), c);
	const root = byCell.get(key(net.source.col, net.source.row));
	if (!root) return { runs: [], fittings: [] };

	const neighbor = (cell: DripCell, d: number): DripCell | undefined =>
		cell.connections & DIR_BITS[d]
			? byCell.get(key(cell.col + DC[d], cell.row + DR[d]))
			: undefined;

	// -- Which turns the pipe can sweep. A lateral sweeps an isolated corner if
	//    the cell leaves room for its minimum bend radius; two turn cells that
	//    touch are a staircase, and every turn in one keeps its elbow. The
	//    source cell hosts the kit, so it is never an elbow.
	const sweepable = PIPE_BEND_POLICY[cls] === 'sweepable' && cellM >= minBendRadiusM(cls);
	const kindOf = new Map<string, TurnKind>();
	for (const cell of net.cells) {
		if (cell === root || !isTurn(cell)) continue;
		let chained = false;
		for (let d = 0; d < 4 && !chained; d++) {
			const n = neighbor(cell, d);
			if (n && n !== root && isTurn(n)) chained = true;
		}
		kindOf.set(key(cell.col, cell.row), sweepable && !chained ? 'swept' : 'fitting');
	}

	// -- Walk the tree from the source. A run starts wherever pipe leaves the
	//    kit or a junction and follows the band downstream until it reaches the
	//    next junction or a leaf, so turns stay interior to a run and every
	//    stretch of tubing is drawn exactly once, source-end first.
	const runs: DripRun[] = [];
	const anchors: DripCell[] = [root];
	for (let i = 0; i < anchors.length; i++) {
		const anchor = anchors[i];
		for (let d = 0; d < 4; d++) {
			const first = neighbor(anchor, d);
			if (!first || first.band !== anchor.band + 1) continue;

			const points: Vec2[] = [center(anchor.col, anchor.row)];
			const kinds: Array<TurnKind | undefined> = [undefined];
			let cur = first;
			for (;;) {
				points.push(center(cur.col, cur.row));
				kinds.push(kindOf.get(key(cur.col, cur.row)));
				if (isJunction(cur)) {
					anchors.push(cur);
					break;
				}
				let next: DripCell | undefined;
				for (let nd = 0; nd < 4 && !next; nd++) {
					const n = neighbor(cur, nd);
					if (n && n.band === cur.band + 1) next = n;
				}
				if (!next) break; // a leaf end: the run simply stops here
				cur = next;
			}
			runs.push({ points, d: runPath(points, kinds, radiusM) });
		}
	}

	const fittings: Vec2[] = [];
	for (const cell of net.cells)
		if (kindOf.get(key(cell.col, cell.row)) === 'fitting')
			fittings.push(center(cell.col, cell.row));

	return { runs, fittings };
}

/** Unit vector from `a` towards `b`; the zero vector if they coincide. */
function towards(a: Vec2, b: Vec2): Vec2 {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const len = Math.hypot(dx, dy);
	return len === 0 ? [0, 0] : [dx / len, dy / len];
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/**
 * Path data for one run: straight between cell centers, a quadratic sweep
 * through the corners the pipe bends around, square through the ones a fitting
 * turns. `kinds` runs alongside `points`. Drawn in `points` order, so the path
 * runs source → leaf.
 */
function runPath(points: Vec2[], kinds: Array<TurnKind | undefined>, radiusM: number): string {
	let d = `M ${pt(points[0])}`;
	for (let i = 1; i < points.length - 1; i++) {
		const corner = points[i];
		if (kinds[i] !== 'swept') {
			d += ` L ${pt(corner)}`;
			continue;
		}
		const back = towards(corner, points[i - 1]);
		const on = towards(corner, points[i + 1]);
		const r = Math.min(radiusM, dist(corner, points[i - 1]) / 2, dist(corner, points[i + 1]) / 2);
		const a: Vec2 = [corner[0] + back[0] * r, corner[1] + back[1] * r];
		const b: Vec2 = [corner[0] + on[0] * r, corner[1] + on[1] * r];
		d += ` L ${pt(a)} Q ${pt(corner)} ${pt(b)}`;
	}
	if (points.length > 1) d += ` L ${pt(points[points.length - 1])}`;
	return d;
}
