/**
 * Feed the middle: WHERE a zone's supply is brought onto the ground it waters.
 *
 * T-016-01 settled that a run crosses onto the grass ONCE (portals.ts). It
 * chose that one cell by hops — near-side approach plus worst branch inside —
 * which is the installer's argument about digging and says nothing at all
 * about water. This module asks the other half of the question.
 *
 * An end-fed run of k heads pushes the whole zone's flow down the whole length
 * of the lateral, and the last head pays for every meter of it. The plumber's
 * move is a T into the MIDDLE: each side then carries about half the heads
 * over about half the length, and since friction goes as flow^1.852 × length
 * the worst path collapses by roughly four-fold for the price of one fitting.
 * `installerScore` prices that fitting at {@link TEE_COST} and, until the
 * pressure term arrived with it, could not see the earning side at all.
 *
 * So the pass here is: take the run as it was laid, look at every cell of it
 * inside the zone's own ground, ask what bringing the supply in THERE would
 * cost in pressure, and re-lay the run through the best answer. Two stages,
 * because re-routing is not free:
 *
 * - **Screen.** Every candidate is priced without routing anything: the
 *   interior pipe re-rooted at that cell (feed-point.ts `walkPipe`), plus the
 *   approach from the valve walked outside the zone at the run's full flow.
 *   That is exact for a run whose interior does not change shape, which is the
 *   case the whole move is about, and it is cheap enough to ask of every cell.
 * - **Confirm.** The few best screens are actually re-routed under a gate
 *   pinned to that cell, and priced by the real {@link installerScore}, pressure term and all.
 *
 * A candidate ships only if it BOTH lowers the worst path's loss and does not
 * cost the installer more than the run already in hand. That second half is
 * what keeps the pass honest: the pressure term is inside the score, so a tee
 * that pays for itself in pressure clears the bar and a tee that does not
 * never gets cut.
 *
 * Pure and framework-free TS: meters, y down, no DOM, no `Math.random` — the
 * same run always picks the same feed point.
 */
import type { DripCell, DripNetwork } from './types';
import type { NetworkFlows } from './feed-point';
import { pipePressure, walkPipe, worstPathLossKPa, pressureSpreadKPa } from './feed-point';
import type { PortalGate } from './portals';
import { OPEN_AREA, OUTSIDE, SEALED_AREA, boundaryCrossings } from './portals';
import { frictionLossKPa } from './hydraulic-audit';
import type { DripInput, PressureContext } from './wfc';
import { PARALLEL_RUN_PENALTY, TEE_COST, installerScore } from './wfc';
import type { SupplyRouteOptions } from './steiner';
import { routeSupply } from './steiner';

const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/**
 * How many screened feed points are actually re-routed and priced: **3**.
 *
 * The screen orders every cell of the run's interior by what it would cost in
 * pressure, and the answer it is looking for — the middle of the long arm — is
 * at the top of that order or very near it. Confirming three is enough to
 * survive the screen being a little wrong about a run whose shape changes when
 * it is re-fed, and small enough that the pass costs a station three routes
 * rather than a hundred.
 */
export const FEED_CANDIDATES = 3;

/** What the feed-point pass needs beyond the run itself. */
export interface FeedChoiceOptions {
	/** What feeds this run and what it is laid in — without it, nothing moves. */
	pressure?: PressureContext;
	/** Passed straight through to {@link routeSupply} for every candidate route. */
	route?: SupplyRouteOptions;
}

/** What the feed-point pass did to one run. */
export interface FeedChoice {
	/** The run that ships — the one handed in, where nothing was worth moving. */
	net: DripNetwork;
	/** True when the supply was brought in somewhere new. */
	moved: boolean;
	/** Friction to the worst device before and after, kPa. */
	worstLossKPa: { before: number; after: number };
	/** How far apart the devices sit in pressure before and after, kPa. */
	spreadKPa: { before: number; after: number };
	/** What a person should know about the move, in plain words. */
	notes: string[];
}

const round = (kPa: number): string => kPa.toFixed(0);

/** How many tees a network cuts — a pipe cell with three legs out of it. */
function teeCount(net: DripNetwork): number {
	let tees = 0;
	for (const cell of net.cells) {
		const legs =
			(cell.connections & 1) +
			((cell.connections >> 1) & 1) +
			((cell.connections >> 2) & 1) +
			((cell.connections >> 3) & 1);
		if (legs === 3) tees++;
	}
	return tees;
}

/** Hops from the valve to every cell reachable without setting foot in `areaOf`. */
function outsideHops(input: DripInput, gate: PortalGate): Int32Array {
	const { cols, rows } = input.grid;
	const n = cols * rows;
	const srcI = input.source.row * cols + input.source.col;
	const open = (i: number): boolean =>
		i === srcI || (input.passable[i] === 1 && gate.areaOf[i] === OUTSIDE);
	const dist = new Int32Array(n).fill(-1);
	const queue = new Int32Array(n);
	let head = 0,
		tail = 0;
	if (open(srcI)) {
		dist[srcI] = 0;
		queue[tail++] = srcI;
	}
	while (head < tail) {
		const i = queue[head++];
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
			const j = nr * cols + nc;
			if (dist[j] >= 0 || !open(j)) continue;
			dist[j] = dist[i] + 1;
			queue[tail++] = j;
		}
	}
	return dist;
}

/** The one cell a finished run crosses into `area` at, or -1 where it does not. */
function feedCellOf(net: DripNetwork, gate: PortalGate, area: number): number {
	const { cols } = net.grid;
	for (const crossing of boundaryCrossings(net, gate.areaOf))
		if (crossing.area === area) return crossing.row * cols + crossing.col;
	return -1;
}

/**
 * Move a run's feed point to wherever the pressure says it belongs.
 *
 * `input` is the run's own solver input, gate and all; `baseline` is the run
 * as it was already laid from it. Nothing happens without a
 * {@link DripInput.pressure} — a caller that cannot say what feeds this run or
 * what it is laid in has not asked a question this module can answer — and
 * nothing happens without a portal gate, since a run with no boundary to cross
 * has no feed point to choose.
 */
export function chooseFeedPoint(
	input: DripInput,
	baseline: DripNetwork,
	opts: FeedChoiceOptions
): FeedChoice {
	const gate = input.portals;
	const pressure = opts.pressure;
	const flows: NetworkFlows | null = pressure ? { cls: pressure.cls } : null;
	const still = (net: DripNetwork): FeedChoice => {
		const loss = flows ? worstPathLossKPa(net, flows) : 0;
		const spread = flows ? pressureSpreadKPa(net, flows) : 0;
		return {
			net,
			moved: false,
			worstLossKPa: { before: loss, after: loss },
			spreadKPa: { before: spread, after: spread },
			notes: []
		};
	};
	if (!gate || !flows) return still(baseline);

	const { cols, cellM } = input.grid;
	const srcI = input.source.row * cols + input.source.col;

	// The area that owns the worst device is the only one worth re-feeding: it
	// is the one setting the number, and moving a portal that feeds nothing
	// under strain spends routes to change nothing.
	const walk = pipePressure(baseline, flows);
	let worstCell = -1;
	let worstLoss = -Infinity;
	for (const i of walk.drawLph.keys()) {
		const loss = walk.lossKPa.get(i);
		if (loss === undefined || loss <= worstLoss) continue;
		worstLoss = loss;
		worstCell = i;
	}
	const area = worstCell >= 0 ? gate.areaOf[worstCell] : OUTSIDE;
	if (area === OUTSIDE) return still(baseline);
	const portal = gate.portalOf[area];
	// An area with no single way in cannot be pinned to one, and an area the
	// valve already stands in was never crossed into at all.
	if (portal === OPEN_AREA || portal === SEALED_AREA || portal === srcI) return still(baseline);

	const interior: DripCell[] = baseline.cells.filter(
		(cell) => gate.areaOf[cell.row * cols + cell.col] === area
	);
	if (interior.length < 2) return still(baseline);

	const drawOf = (i: number): number => walk.drawLph.get(i) ?? 0;
	const totalLph = [...walk.drawLph.values()].reduce((a, b) => a + b, 0);
	const approach = outsideHops(input, gate);
	const approachOf = (i: number): number => {
		let best = Infinity;
		const c = i % cols,
			r = (i / cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d],
				nr = r + DR[d];
			if (nc < 0 || nc >= cols || nr < 0) continue;
			const j = nr * cols + nc;
			if (gate.areaOf[j] !== OUTSIDE || approach[j] < 0) continue;
			if (approach[j] + 1 < best) best = approach[j] + 1;
		}
		return best;
	};

	// Screen: the interior re-rooted at each candidate, plus the approach to it
	// at the run's whole flow. No routing, so every cell can be asked.
	const was = feedCellOf(baseline, gate, area);
	const screened: Array<{ cell: number; estKPa: number }> = [];
	for (const cell of interior) {
		const i = cell.row * cols + cell.col;
		if (i === was) continue;
		const hops = approachOf(i);
		if (!Number.isFinite(hops)) continue;
		const inside = walkPipe(interior, cols, cellM, i, flows, drawOf);
		let worstInside = 0;
		let reachedAll = true;
		for (const d of walk.drawLph.keys()) {
			if (gate.areaOf[d] !== area) continue;
			const loss = inside.lossKPa.get(d);
			if (loss === undefined) {
				reachedAll = false;
				break;
			}
			if (loss > worstInside) worstInside = loss;
		}
		if (!reachedAll) continue;
		screened.push({
			cell: i,
			estKPa: frictionLossKPa(flows.cls, totalLph, hops * cellM) + worstInside
		});
	}

	const baseLoss = worstPathLossKPa(baseline, flows);
	const baseSpread = pressureSpreadKPa(baseline, flows);
	const price = (net: DripNetwork): number =>
		installerScore(
			net,
			input.parallelRunPenalty ?? PARALLEL_RUN_PENALTY,
			input.openGround,
			pressure
		);
	const baseScore = price(baseline);
	// Ties by lowest row-major cell, so the same run always confirms the same
	// three candidates.
	screened.sort((a, b) => a.estKPa - b.estKPa || a.cell - b.cell);

	let best: { cell: number; net: DripNetwork; loss: number; score: number } | null = null;
	for (const candidate of screened.slice(0, FEED_CANDIDATES)) {
		if (candidate.estKPa >= baseLoss - 1e-9) break; // the screen is sorted; none below is better
		const pinned = pinPortal(input, gate, area, candidate.cell);
		const net = routeSupply(pinned, { ...opts.route, forceGate: true });
		if (!net) continue;
		if (feedCellOf(net, gate, area) !== candidate.cell) continue; // it crossed somewhere else
		const loss = worstPathLossKPa(net, flows);
		const score = price(net);
		if (loss >= baseLoss - 1e-9 || score > baseScore + 1e-9) continue;
		if (
			best === null ||
			loss < best.loss - 1e-9 ||
			(Math.abs(loss - best.loss) <= 1e-9 &&
				(score < best.score - 1e-9 ||
					(Math.abs(score - best.score) <= 1e-9 && candidate.cell < best.cell)))
		) {
			best = { cell: candidate.cell, net, loss, score };
		}
	}

	if (!best) return still(baseline);

	const spread = pressureSpreadKPa(best.net, flows);
	const teesAdded = teeCount(best.net) - teeCount(baseline);
	const notes = [
		teesAdded > 0
			? `tee added at mid-run: spread ${round(baseSpread)} kPa → ${round(spread)} kPa`
			: `feed moved along the run: spread ${round(baseSpread)} kPa → ${round(spread)} kPa`,
		`the supply comes onto this ground at cell ${best.cell % cols},${(best.cell / cols) | 0} ` +
			`instead of ${was % cols},${(was / cols) | 0}: the worst path loses ` +
			`${round(best.loss)} kPa where it used to lose ${round(baseLoss)}, and priced the way ` +
			`it gets installed — ${teesAdded} more ${teesAdded === 1 ? 'tee' : 'tees'} at ` +
			`${TEE_COST} m of tubing each — that is ${best.score.toFixed(2)} against ` +
			`${baseScore.toFixed(2)}`
	];
	best.net.notes.push(...notes);
	return {
		net: best.net,
		moved: true,
		worstLossKPa: { before: baseLoss, after: best.loss },
		spreadKPa: { before: baseSpread, after: spread },
		notes
	};
}

/** The same input with one area's way in pinned to one cell. */
export function pinPortal(
	input: DripInput,
	gate: PortalGate,
	area: number,
	cell: number
): DripInput {
	const portalOf = Int32Array.from(gate.portalOf);
	portalOf[area] = cell;
	return { ...input, portals: { ...gate, portalOf } };
}
