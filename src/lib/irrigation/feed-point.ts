/**
 * What the pipe inside a zone costs in pressure, and where its feed should
 * enter.
 *
 * `hydraulic-audit.ts` walks a MATERIALIZED system — parts, fittings, devices
 * — and says what every one of them sees. This module asks the same physics of
 * the thing one step earlier: a solved `DripNetwork`, cells on a raster, before
 * anything has been turned into segments and barbs. That is the form the
 * routers hand each other, so it is the form a router has to be able to price.
 *
 * The whole module rests on one fact about a solved network: it is a TREE
 * rooted at its source, with every cell's parent the connected neighbour one
 * band nearer (types.ts). So the flow in the pipe feeding a cell is exactly
 * what hangs below that cell — a rollup, not a solve, the same one
 * hydraulic-flow.ts does over parts — and the friction loss down to any cell is
 * its parent's loss plus Hazen-Williams
 * ({@link frictionLossKPa}) for one cell-step of pipe at that flow.
 *
 * SIMPLIFICATION, and it is worth saying out loud: a step from one cell to the
 * next is priced at `grid.cellM` of pipe. A network's `tautM` knows better —
 * a solver staircase is really laid as the diagonal it always was — but taut
 * meters are a per-RUN measurement (taut.ts) and there is no per-cell length to
 * read off them. Every comparison this module makes is between layouts on the
 * same raster, so the same measure is on both sides of it, and the number that
 * ships to a person still comes from the audit walking the real parts.
 *
 * Elevation is deliberately absent: this is friction only. Two feed points on
 * one zone's own ground differ in pipe, not in the hill under the yard, and
 * the elevation term is the same on both sides of that comparison.
 *
 * Units follow types.ts: meters, y down, pressure kPa, device and pipe flow in
 * liters/hour. Pure and framework-free — no DOM, no `Math.random`.
 */
import type { PipeClass } from './components';
import { ZONE_VARIATION_FRACTION, frictionLossKPa } from './hydraulic-audit';
import type { DripCell, DripNetwork } from './types';
import { E, N, S, W, emitterFlowLph } from './types';

const DIR_BITS = [N, E, S, W] as const;
const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/**
 * What a network is carrying, in the terms friction needs: the pipe it is laid
 * in, and what each cell's devices draw.
 *
 * The draws are optional because a solved network already knows them —
 * `emitterFlowLph` reads a cell's own `emitterLph` or the network's default.
 * A caller holding better numbers (two heads sharing one cell, a station whose
 * heads were resolved elsewhere) passes them in by row-major cell index and
 * they win.
 */
export interface NetworkFlows {
	/** What this run is made of — friction is a property of the pipe. */
	cls: PipeClass;
	/** Device draw per cell, Lph, by row-major index (`row * cols + col`). */
	deviceLph?: ReadonlyMap<number, number>;
}

/** Row-major index of a cell on its own grid. */
const idx = (cell: DripCell, cols: number): number => cell.row * cols + cell.col;

/** What one cell's devices draw, Lph: the caller's number, or the network's own. */
function drawAt(net: DripNetwork, cell: DripCell, flows: NetworkFlows): number {
	const given = flows.deviceLph?.get(idx(cell, net.grid.cols));
	if (given !== undefined) return given;
	return cell.emitter ? emitterFlowLph(net, cell) : 0;
}

/** Every cell's connected neighbours that are themselves in `cells`. */
function adjacency(cells: readonly DripCell[], cols: number): Map<number, number[]> {
	const present = new Set(cells.map((c) => idx(c, cols)));
	const adj = new Map<number, number[]>();
	for (const cell of cells) {
		const i = idx(cell, cols);
		const near: number[] = [];
		for (let d = 0; d < 4; d++) {
			if (!(cell.connections & DIR_BITS[d])) continue;
			const nc = cell.col + DC[d];
			const nr = cell.row + DR[d];
			if (nc < 0 || nc >= cols || nr < 0) continue;
			const j = nr * cols + nc;
			if (present.has(j)) near.push(j);
		}
		adj.set(i, near);
	}
	return adj;
}

/** What one walk of a network's tree found. */
export interface PipePressure {
	/** Cell index → the flow, Lph, in the pipe feeding that cell. */
	carriedLph: Map<number, number>;
	/** Cell index → friction loss from the root down to it, kPa. */
	lossKPa: Map<number, number>;
	/** Cell index → what its own devices draw, Lph. Only cells that draw appear. */
	drawLph: Map<number, number>;
	/** Cell index → the cell one step nearer the root; the root is absent. */
	parentOf: Map<number, number>;
}

/**
 * Roll flow up a tree of cells and price the friction down to each of them.
 *
 * `root` is the cell the water enters at — a network's own source ordinarily,
 * and a candidate feed point when this is being asked what a different one
 * would cost. The tree is read off the CONNECTIONS rather than the bands, so a
 * network re-rooted somewhere other than where it was solved still walks.
 *
 * Cells the walk cannot reach from `root` are simply absent from the result:
 * a caller comparing feed points is asking about one connected piece of pipe,
 * and a cell no water reaches has no pressure to report.
 */
export function walkPipe(
	cells: readonly DripCell[],
	cols: number,
	cellM: number,
	root: number,
	flows: NetworkFlows,
	drawOf: (i: number) => number
): PipePressure {
	const adj = adjacency(cells, cols);
	const parentOf = new Map<number, number>();
	const order: number[] = [];
	const seen = new Set<number>([root]);
	if (adj.has(root)) {
		const queue = [root];
		while (queue.length > 0) {
			const i = queue.shift()!;
			order.push(i);
			for (const j of adj.get(i) ?? []) {
				if (seen.has(j)) continue;
				seen.add(j);
				parentOf.set(j, i);
				queue.push(j);
			}
		}
	}

	const drawLph = new Map<number, number>();
	const carriedLph = new Map<number, number>();
	for (const i of order) {
		const own = drawOf(i);
		if (own > 0) drawLph.set(i, own);
		carriedLph.set(i, own);
	}
	// Breadth-first order runs root-first, so rolling it up backwards adds every
	// child into its parent before the parent is itself added into its own.
	for (let k = order.length - 1; k > 0; k--) {
		const i = order[k];
		const p = parentOf.get(i);
		if (p === undefined) continue;
		carriedLph.set(p, (carriedLph.get(p) ?? 0) + (carriedLph.get(i) ?? 0));
	}

	const lossKPa = new Map<number, number>([[root, 0]]);
	for (const i of order) {
		const p = parentOf.get(i);
		if (p === undefined) continue;
		lossKPa.set(
			i,
			(lossKPa.get(p) ?? 0) + frictionLossKPa(flows.cls, carriedLph.get(i) ?? 0, cellM)
		);
	}

	return { carriedLph, lossKPa, drawLph, parentOf };
}

/** The same walk, over a whole network from its own source. */
export function pipePressure(net: DripNetwork, flows: NetworkFlows): PipePressure {
	const { cols, cellM } = net.grid;
	const byIndex = new Map<number, DripCell>();
	for (const cell of net.cells) byIndex.set(idx(cell, cols), cell);
	const root = net.source.row * cols + net.source.col;
	const walk = walkPipe(net.cells, cols, cellM, root, flows, (i) => {
		const cell = byIndex.get(i);
		return cell ? drawAt(net, cell, flows) : 0;
	});
	priceClosedRows(net, flows, walk);
	return walk;
}

/**
 * How many ways the water goes down a row a return header has closed: **2**.
 *
 * A looped bed — a header at both ends of the rows, `DripNetwork.
 * closureSegments` — feeds every row from two sides at once. That halves two
 * things at the same time, and it is worth saying which: HALF THE LENGTH,
 * because the water only ever runs to the middle of a row rather than to its
 * far end, and HALF THE FLOW, because each side carries the outlets on its own
 * half. Friction goes as length times flow to the power of 1.852
 * ({@link frictionLossKPa}, Hazen-Williams, the same table hydraulic-audit.ts
 * walks the finished parts with) — so halving both takes a looped row's worst
 * path to about 0.5 × 0.5^1.852 ≈ 0.14 of what the same row loses fed from one
 * end. That is the whole reason a person pays for a second header.
 *
 * It is an APPROXIMATION, and deliberately the same one an installer makes at
 * the tailgate. A real ladder with two headers is a mesh: the two headers
 * share unevenly, the middle rows carry a little more than the end ones, and
 * solving it honestly is Hardy-Cross over the whole grid. What is priced here
 * is the textbook centre-feed result applied row by row — every cell of a
 * closed row is charged the friction of its own distance from the NEARER of
 * its two feeds, at half the row's flow. At the middle of the row, which is
 * the only place the worst path can be, that is exactly "half length, half
 * flow per side". Everything downstream of a closed row (an infill spur, a
 * pocket the row grew into) is re-priced off its parent's new figure, so the
 * whole network stays consistent with itself.
 *
 * The number that ships to a person still comes from `auditDrip` walking the
 * real parts; this is what a ROUTER compares two layouts by.
 */
export const LOOPED_ROW_FEEDS = 2;

/**
 * Re-price every row a return header has closed as fed from both ends, in
 * place — see {@link LOOPED_ROW_FEEDS}. A network with no closure segments is
 * left exactly as the tree walk found it, which is every network laid before
 * looped headers existed.
 */
function priceClosedRows(net: DripNetwork, flows: NetworkFlows, walk: PipePressure): void {
	const closures = net.closureSegments;
	if (!closures || closures.length === 0) return;
	const { cols, cellM } = net.grid;
	const root = net.source.row * cols + net.source.col;

	const children = new Map<number, number[]>();
	for (const [child, parent] of walk.parentOf) {
		const had = children.get(parent);
		if (had) had.push(child);
		else children.set(parent, [child]);
	}

	/**
	 * The ROW a closure lands on: the straight branch running back from a far
	 * end up to the take-off that hangs it off the header. It stops at the
	 * first cell carrying more than one child, which is that take-off — a comb
	 * has nothing else it could be.
	 */
	const rowFrom = (end: number): number[] => {
		const chain = [end];
		for (;;) {
			const head = chain[chain.length - 1];
			const parent = walk.parentOf.get(head);
			if (parent === undefined || parent === root) break;
			if ((children.get(parent) ?? []).length !== 1) break;
			chain.push(parent);
		}
		return chain.reverse(); // take-off end first
	};

	const done = new Set<number>();
	for (const closure of closures) {
		for (const end of [
			closure.from.row * cols + closure.from.col,
			closure.to.row * cols + closure.to.col
		]) {
			if (!walk.lossKPa.has(end) || done.has(end)) continue;
			done.add(end);
			const chain = rowFrom(end);
			const feed = walk.parentOf.get(chain[0]);
			const feedLoss = feed === undefined ? 0 : (walk.lossKPa.get(feed) ?? 0);
			const carried = walk.carriedLph.get(chain[0]) ?? 0;
			const perSide = carried / LOOPED_ROW_FEEDS;
			const L = chain.length;
			for (let k = 0; k < L; k++) {
				const toNearerFeed = Math.min(k + 1, L - k);
				walk.lossKPa.set(
					chain[k],
					feedLoss + frictionLossKPa(flows.cls, perSide, toNearerFeed * cellM)
				);
			}
			// Anything hanging off the row — an infill spur, a pocket the row
			// grew into — moves with it, so the network stays consistent.
			const onRow = new Set(chain);
			const queue = [...chain];
			for (let head = 0; head < queue.length; head++) {
				for (const kid of children.get(queue[head]) ?? []) {
					if (onRow.has(kid)) continue;
					walk.lossKPa.set(
						kid,
						(walk.lossKPa.get(queue[head]) ?? 0) +
							frictionLossKPa(flows.cls, walk.carriedLph.get(kid) ?? 0, cellM)
					);
					queue.push(kid);
				}
			}
		}
	}
}

/** The loss down to every cell that actually waters something, kPa. */
export function deviceLossesKPa(walk: PipePressure): number[] {
	const out: number[] = [];
	for (const i of walk.drawLph.keys()) {
		const loss = walk.lossKPa.get(i);
		if (loss !== undefined) out.push(loss);
	}
	return out;
}

/**
 * Friction loss from a network's source down to its hydraulically worst
 * device, kPa — the pressure the pipe eats on the longest, thirstiest path in
 * it, and the number a feed point is chosen by.
 *
 * Zero for a network that waters nothing: there is no path to price.
 *
 * A LOOPED network — one a return header has closed, `DripNetwork.
 * closureSegments` — is priced with its closed rows fed from BOTH ends: half
 * the length, half the flow per side, off the same Hazen-Williams table
 * (`frictionLossKPa`, hydraulic-audit.ts) the audit walks the finished parts
 * with. See {@link LOOPED_ROW_FEEDS} for exactly what that approximation
 * charges and where it stops being true.
 */
export function worstPathLossKPa(net: DripNetwork, flows: NetworkFlows): number {
	const losses = deviceLossesKPa(pipePressure(net, flows));
	return losses.length === 0 ? 0 : Math.max(...losses);
}

/**
 * How far apart this network's devices are in pressure, kPa: the worst path's
 * loss less the best one's.
 *
 * Every device on one network hangs off the same inlet, so the spread in what
 * they SEE is exactly the spread in what the pipe took from them — which is
 * why this can be answered without knowing the inlet pressure at all.
 */
export function pressureSpreadKPa(net: DripNetwork, flows: NetworkFlows): number {
	const losses = deviceLossesKPa(pipePressure(net, flows));
	if (losses.length < 2) return 0;
	return Math.max(...losses) - Math.min(...losses);
}

/**
 * The kPa by which a network's device pressures are further apart than the
 * even-watering band allows — {@link ZONE_VARIATION_FRACTION} of the average
 * pressure its devices see — and 0 when it is inside that band.
 *
 * This is the quantity {@link installerScore}'s pressure term is charged on,
 * so it has to be zero for every layout that is already even enough: a rule
 * that priced spread everywhere would buy tees on runs that never needed one.
 *
 * `inletKPa` is what the network's source is fed at. It is needed because the
 * band is a FRACTION of what the devices see, not of what the pipe took: the
 * same 20 kPa spread is fine on a 400 kPa zone and ruinous on a 60 kPa one.
 */
export function bandExcessKPa(net: DripNetwork, flows: NetworkFlows, inletKPa: number): number {
	const losses = deviceLossesKPa(pipePressure(net, flows));
	if (losses.length < 2) return 0;
	const spread = Math.max(...losses) - Math.min(...losses);
	const avg = inletKPa - losses.reduce((a, b) => a + b, 0) / losses.length;
	if (avg <= 0) return 0; // a zone with no pressure left is a different problem
	return Math.max(0, spread - ZONE_VARIATION_FRACTION * avg);
}

/**
 * The cells the water crosses on its way to the worst device, source first —
 * the network's trunk spine.
 *
 * This is what a feed point is chosen from: every cell of it is somewhere the
 * supply could have been brought in instead, and the middle of a long one is
 * the plumber's answer.
 */
export function trunkSpine(net: DripNetwork, flows: NetworkFlows): number[] {
	const walk = pipePressure(net, flows);
	let worst = -1;
	let worstLoss = -Infinity;
	for (const i of walk.drawLph.keys()) {
		const loss = walk.lossKPa.get(i);
		if (loss === undefined || loss <= worstLoss) continue;
		worstLoss = loss;
		worst = i;
	}
	if (worst < 0) return [];
	const path: number[] = [];
	for (let at: number | undefined = worst; at !== undefined; at = walk.parentOf.get(at))
		path.push(at);
	return path.reverse();
}
