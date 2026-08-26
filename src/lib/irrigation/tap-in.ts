/**
 * Tap in where it pays: whether a drip zone opens off the manifold by the tap
 * or off its own tee cut into the pressurized line out where the planting is.
 *
 * Until now a drip zone had exactly one origin and nobody chose it: the run
 * started at the diggable cell nearest the spigot and walked to the bed from
 * there, however far that was and whatever it had to shadow on the way. That
 * is one of the two real arrangements, and it is the cheap one only when the
 * planting is near the house.
 *
 * The other one is what a fitter does when it is not. You shut the water down,
 * cut the charged main where it passes closest to the bed, work in a tee, set
 * a valve box over it with the zone's filter-and-reducer kit inside, and the
 * drip leaves from THERE. The long run stops being ½″ dripline under a lawn
 * and becomes buried main; what you pay for the change is a lump
 * ({@link TEE_IN_ASSEMBLY}, laying.ts) and a longer wire home to the timer.
 *
 * With T-022-01's per-meter prices on the shelf the choice is arithmetic, and
 * this module is the arithmetic:
 *
 * - **Candidates.** The zone's own headworks valve box, plus a tee every
 *   {@link TAP_IN_SAMPLE_M} or finer along the mainline's taut polyline, plus
 *   every other cell of diggable ground the main could be carried to — kept
 *   where the ground may be dug and outside the keep-outs.
 * - **What each costs**, in meters-equivalent of plain tubing-laying: the
 *   pressurized run from the existing mainline out to the tee (always dug,
 *   laying.ts rule 1), plus the tee-in assembly where the candidate is remote,
 *   plus the supply run from the candidate to the zone's own ground priced by
 *   the ground it crosses, plus the solenoid wire home.
 * - **What disqualifies one**: no diggable way to the zone at all, a wire run
 *   past what 18 AWG carries ({@link MAX_18_AWG_M}, electrical.ts), a supply
 *   run longer than the drip lateral's own cap, or a main longer than the
 *   mainline class holds.
 * - **The cheapest valid candidate wins**, and ties go to the headworks — a
 *   tee nobody needs is a tee nobody should cut.
 *
 * **On the candidate set.** T-022-02 asks for tap-ins sampled along the
 * mainline's own polyline, and every one of those is here, priced by exactly
 * the formula the ticket writes: a candidate standing ON the line pays no
 * pressurized run, so its cost is assembly + supply + wire and nothing else.
 * The set is a superset because in this planner the mainline never leaves the
 * house: `MANIFOLD_NEAR_TAP_M` keeps every valve box within 6 m of the tap, so
 * a line-only candidate set can never reach far enough out to earn the
 * assembly, and the choice would be "headworks" on every yard forever. Letting
 * the main be CARRIED to the tee — and charging every meter of it at
 * {@link DIG_COST_PER_M} — is what makes the arithmetic bite, and it is the
 * arrangement the ticket's own context is describing: the long ½″ run from the
 * tap becomes buried main, and the step-down happens at the bed.
 *
 * The supply cost is read off ONE Dijkstra per zone rather than by routing
 * each candidate: the field holds, for every cell of the trench raster, what
 * the cheapest priced path from that cell to the zone's ground would cost, so
 * every candidate is a lookup. A second Dijkstra, outward from the mainline,
 * does the same for the pressurized run. Both walk the way `layingMeters`
 * walks — half a meter at a time, each piece priced by the ground under its
 * middle — which is what keeps this estimate and the parts list talking about
 * one number.
 *
 * Units follow types.ts: meters, plan-local, y DOWN. Pure and framework-free —
 * no DOM, no `Math.random`; the same yard always taps in at the same place.
 */
import type { DripNetwork, GridSpec, Hydrozone, Vec2, Yard } from './types';
import type { DripInput } from './wfc';
import type { PipeClass } from './components';
import { PIPE_CLASSES } from './components';
import type { MainlineRun, Manifold, ValveBox } from './manifold';
import {
	MAINLINE_LABEL,
	MAINLINE_PIPE_CLASS,
	buildMainlineInput,
	cellCenter,
	trenchPathToBoxM,
	valveBoxOf
} from './manifold';
import type { WireGauge } from './electrical';
import { MAX_18_AWG_M, WIRE_SLACK_M, wireGauge } from './electrical';
import type { LaidRun } from './laying';
import { DIG_COST_PER_M, TEE_IN_ASSEMBLY, layingCostPerM } from './laying';
import { diggableMask } from './keep-out';
import { networkPolylines } from './taut';
import { dist, distToSegment, lerp, pointInRing } from './geometry';
import type { SupplyRouter } from './steiner';
import { routeSupply } from './steiner';
import { riskFor } from './risk';
import type { OpenGround } from './trenches';
import { recordTrench } from './trenches';

/**
 * How finely the mainline is sampled for tap-in points, meters: **2**.
 *
 * A tee can be cut anywhere along a charged line, so the real candidate set is
 * continuous and the question is only how finely to read it. Two meters is
 * the coarsest reading that never misses a saving worth the assembly: at
 * {@link TEE_IN_ASSEMBLY}'s 25 m-equivalent against a dug meter's 3, a
 * candidate has to beat its neighbour by more than eight meters of trench
 * before the choice moves, and two meters of sampling error is a quarter of
 * that. Finer costs a longer list for an answer that does not change.
 */
export const TAP_IN_SAMPLE_M = 2;

/**
 * What a meter of solenoid wire costs, as a multiple of plain tubing-laying:
 * **0.2**.
 *
 * Wire is not laid, it is dropped: the trench is already open for the pipe
 * beside it (T-011-03 trench sharing), so a meter of wire is a meter off the
 * spool and a hand pushing it down. That is less even than dripline uncoiled
 * on a bed (`SURFACE_COST_PER_M` in laying.ts, 0.3), because the bed meter at
 * least gets a staple.
 *
 * Small, and it still decides things: a remote box out at the far end of the
 * yard buys its wire twice over — once here, and once in the hard limit of
 * what 18 AWG will carry.
 */
export const WIRE_COST_PER_M = 0.2;

/**
 * What a spur's upstream end is called: the line itself, because a tee is cut
 * into the main where it runs and not at either end of a leg.
 */
export const MAINLINE_TEE_ID = 'the mainline';

/** What the pipe from a drip zone's kit out to its planting is made of. */
export const DRIP_SUPPLY_CLASS: PipeClass = 'lateral-13mm';

/** Where a drip zone's supply is allowed to open from. */
export type OriginKind = 'headworks' | 'tap-in';

/** One place a zone's supply could open from. */
export interface OriginCandidate {
	kind: OriginKind;
	/** Center of its trench cell, plan meters. */
	at: Vec2;
	cell: { col: number; row: number };
	/**
	 * How far the water travels from the tap to reach it along pressurized
	 * pipe, meters — the existing mainline out to the branch, then the run
	 * carried on from there. It is where the tee gets cut, and it is the wire
	 * the solenoid needs to get home.
	 */
	alongM: number;
	/** The cell of the existing mainline the pressurized run leaves from. */
	branchCell?: { col: number; row: number };
	/** How far along the existing mainline that branch stands from the tap, meters. */
	branchAlongM?: number;
	/** How much main has to be carried from the branch to the tee, meters — 0 on the line. */
	spurRunM: number;
	/** The headworks box this is, where it is one. */
	boxId?: string;
}

/** What one candidate would cost, and whether it may be used at all. */
export interface OriginCost {
	candidate: OriginCandidate;
	/** The tee-in assembly: {@link TEE_IN_ASSEMBLY} out on the line, 0 at the manifold. */
	teeInM: number;
	/**
	 * The pressurized run out to the tee priced as it is laid, meters-
	 * equivalent — 0 for the headworks and for any tee cut straight into the
	 * mainline where it already runs. Main is always dug (laying.ts rule 1), so
	 * this is {@link DIG_COST_PER_M} a meter wherever it goes.
	 */
	spurM: number;
	/** How long that pressurized run is, meters. */
	spurRunM: number;
	/** The supply run to the zone's ground priced by the ground it crosses, meters-equivalent. */
	supplyM: number;
	/** How long that run actually is, meters. */
	supplyRunM: number;
	/** Wire from the timer to this valve, meters, slack included. */
	wireM: number;
	/** What that wire costs, meters-equivalent. */
	wireCostM: number;
	/** Everything together, meters-equivalent — the number candidates are ranked by. */
	totalM: number;
	gauge: WireGauge;
	valid: boolean;
	/** Why it may not be used, in plain words; null where it may. */
	refused: string | null;
}

/** What the pass decided for one drip station. */
export interface OriginChoice {
	stationId: string;
	zoneId: string;
	/** The candidate that ships. */
	best: OriginCost;
	/** What staying at the manifold would have cost — the control every note quotes. */
	headworks: OriginCost | null;
	/**
	 * The arithmetic worth reading, cheapest first: the winner, the headworks
	 * control, and the next few — at most {@link ORIGIN_SHORTLIST} rows. Every
	 * diggable cell was priced; this is the part a person checks.
	 */
	candidates: OriginCost[];
	/** True where the winner is a tee cut into the mainline. */
	remote: boolean;
	/** What a person should know about the choice, in plain words. */
	notes: string[];
}

// ---------------------------------------------------------------------------
// The mainline, as one line
// ---------------------------------------------------------------------------

/**
 * The mainline as ONE taut polyline from the tap outward, legs joined in the
 * order the water takes them.
 *
 * A leg that would not route contributes the straight line between its two
 * ends: there is still a pipe there, and a candidate list that skipped it
 * would quietly stop offering tap-ins past the first awkward trench.
 */
export function mainlinePolyline(manifold: Manifold, yard?: Yard): Vec2[] {
	const line: Vec2[] = [manifold.tapAt];
	const push = (p: Vec2): void => {
		const last = line[line.length - 1];
		if (dist(last, p) > 1e-9) line.push(p);
	};
	for (const run of manifold.runs) {
		// A spur is a BRANCH off this line, not the next stretch of it: threading
		// one in here would make every tee cut after the first read its distance
		// from the tap off a line that doubles back on itself.
		if (run.spur) continue;
		if (run.net) {
			// The mainline is one run of pipe: its first polyline is the leg itself.
			for (const poly of networkPolylines(run.net, yard).slice(0, 1)) for (const p of poly) push(p);
		}
		const box = manifold.boxes.find((b) => b.id === run.toId);
		if (box) push(box.at);
	}
	return line;
}

/** Every point a tee could be cut at, sampled every {@link TAP_IN_SAMPLE_M} or finer. */
function sampleMainline(line: readonly Vec2[], stepM: number): Array<{ at: Vec2; alongM: number }> {
	const out: Array<{ at: Vec2; alongM: number }> = [];
	let walked = 0;
	for (let i = 1; i < line.length; i++) {
		const from = line[i - 1];
		const to = line[i];
		const legM = dist(from, to);
		const steps = Math.max(1, Math.ceil(legM / stepM));
		for (let k = 0; k <= steps; k++) {
			const t = k / steps;
			out.push({
				at: [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t],
				alongM: walked + legM * t
			});
		}
		walked += legM;
	}
	if (out.length === 0 && line.length > 0) out.push({ at: line[0], alongM: 0 });
	return out;
}

/**
 * The cells the pressurized mainline already runs through, each with how far
 * along the line from the tap it stands.
 *
 * The line is walked finely enough that no cell it passes through is missed
 * (half a cell at a time), and a cell the line enters twice keeps the SMALLER
 * distance — the water reaches it the first time, and that is the wire.
 */
export function mainlineCells(manifold: Manifold, yard?: Yard): Map<number, number> {
	const grid = manifold.grid;
	const out = new Map<number, number>();
	for (const sample of sampleMainline(mainlinePolyline(manifold, yard), grid.cellM / 2)) {
		const col = Math.floor((sample.at[0] - grid.origin[0]) / grid.cellM);
		const row = Math.floor((sample.at[1] - grid.origin[1]) / grid.cellM);
		if (col < 0 || col >= grid.cols || row < 0 || row >= grid.rows) continue;
		const i = row * grid.cols + col;
		const had = out.get(i);
		if (had === undefined || sample.alongM < had) out.set(i, sample.alongM);
	}
	return out;
}

/**
 * What carrying the pressurized main out to each cell of the yard would cost.
 *
 * One Dijkstra outward from every cell the mainline already occupies, over
 * ground that may be dug. Main is buried whatever it crosses — laying.ts rule
 * 1, "pressurized pipe is always dug" — so every step is {@link
 * DIG_COST_PER_M} a meter and the field is the same shape for every zone in a
 * yard. Ties go to the lower cell index, so it never depends on queue order.
 */
export interface SpurField {
	grid: GridSpec;
	/** Meters-equivalent of main to carry from the line to each cell; Infinity where it cannot go. */
	costM: Float64Array;
	/** How long that carried run is, meters. Zero on the line itself. */
	runM: Float64Array;
	/** How far along the EXISTING line the run leaves from, meters. */
	branchAlongM: Float64Array;
	/** Which cell of the existing line it leaves from, or -1. */
	branchCell: Int32Array;
}

/** Cheapest-first walk over a cost array, ties to the lower cell index. */
function cheapestFirst(
	costM: Float64Array,
	seeds: readonly number[]
): {
	pop: () => number;
	push: (i: number) => void;
	size: () => number;
} {
	const heap: number[] = [...seeds];
	const less = (a: number, b: number): boolean =>
		costM[a] < costM[b] || (costM[a] === costM[b] && a < b);
	const up = (k: number): void => {
		while (k > 0) {
			const parent = (k - 1) >> 1;
			if (!less(heap[k], heap[parent])) break;
			[heap[k], heap[parent]] = [heap[parent], heap[k]];
			k = parent;
		}
	};
	const down = (k: number): void => {
		for (;;) {
			const l = 2 * k + 1;
			const r = l + 1;
			let small = k;
			if (l < heap.length && less(heap[l], heap[small])) small = l;
			if (r < heap.length && less(heap[r], heap[small])) small = r;
			if (small === k) break;
			[heap[k], heap[small]] = [heap[small], heap[k]];
			k = small;
		}
	};
	for (let k = (heap.length >> 1) - 1; k >= 0; k--) down(k);
	return {
		size: () => heap.length,
		push: (i: number): void => {
			heap.push(i);
			up(heap.length - 1);
		},
		pop: (): number => {
			const top = heap[0];
			const last = heap.pop()!;
			if (heap.length > 0) {
				heap[0] = last;
				down(0);
			}
			return top;
		}
	};
}

/** What it costs to carry the main from the line to every cell of the yard. */
export function spurCostField(
	grid: GridSpec,
	passable: Uint8Array,
	seeds: ReadonlyMap<number, number>
): SpurField {
	const n = grid.cols * grid.rows;
	const costM = new Float64Array(n).fill(Infinity);
	const runM = new Float64Array(n).fill(Infinity);
	const branchAlongM = new Float64Array(n).fill(Infinity);
	const branchCell = new Int32Array(n).fill(-1);
	const done = new Uint8Array(n);
	const start: number[] = [];
	for (const [i, alongM] of [...seeds.entries()].sort((a, b) => a[0] - b[0])) {
		if (i < 0 || i >= n || !passable[i]) continue;
		costM[i] = 0;
		runM[i] = 0;
		branchAlongM[i] = alongM;
		branchCell[i] = i;
		start.push(i);
	}
	const heap = cheapestFirst(costM, start);
	const stepM = grid.cellM * DIG_COST_PER_M;
	while (heap.size() > 0) {
		const i = heap.pop();
		if (done[i]) continue;
		done[i] = 1;
		const c = i % grid.cols;
		const r = (i / grid.cols) | 0;
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d];
			const nr = r + DR[d];
			if (nc < 0 || nc >= grid.cols || nr < 0 || nr >= grid.rows) continue;
			const j = nr * grid.cols + nc;
			if (done[j] || !passable[j]) continue;
			const next = costM[i] + stepM;
			if (next < costM[j] - 1e-12) {
				costM[j] = next;
				runM[j] = runM[i] + grid.cellM;
				branchAlongM[j] = branchAlongM[i];
				branchCell[j] = branchCell[i];
				heap.push(j);
			}
		}
	}
	return { grid, costM, runM, branchAlongM, branchCell };
}

/**
 * The headworks box this station's solenoid belongs to when nothing is remote.
 *
 * A box that has already been moved out to a tee remembers which box by the
 * tap it left ({@link ValveBox.homeBoxId}), so asking a FINISHED plan where a
 * zone would have opened from gets the same answer the planner got when it
 * asked — which is what lets a test rebuild the input a shipped network was
 * really routed from.
 */
function homeBoxOf(manifold: Manifold, stationId: string): ValveBox | null {
	const box = valveBoxOf(manifold, stationId);
	if (box && !box.remote) return box;
	const home = box?.homeBoxId;
	const named = home ? manifold.boxes.find((b) => b.id === home) : undefined;
	return named ?? manifold.boxes.find((b) => !b.remote) ?? null;
}

/**
 * Where a zone's supply could open from: its own headworks box, a tee every
 * {@link TAP_IN_SAMPLE_M} along the mainline, and any other diggable cell the
 * main could be carried to.
 *
 * Points are resolved to trench cells and deduplicated, so the list is one
 * candidate per cell however finely the line is walked, and a tap-in that
 * lands on the same cell as the headworks box is the headworks box. Cells are
 * in raster order, so the list is the same list every time.
 */
export function originCandidates(
	manifold: Manifold,
	yard: Yard,
	stationId: string,
	opts: { passable?: Uint8Array; spur?: SpurField } = {}
): OriginCandidate[] {
	const grid = manifold.grid;
	const passable = opts.passable ?? diggableMask(grid, yard);
	const spur = opts.spur ?? spurCostField(grid, passable, mainlineCells(manifold, yard));
	const out: OriginCandidate[] = [];
	const seen = new Set<number>();

	const box = homeBoxOf(manifold, stationId) ?? manifold.boxes[0];
	if (box) {
		const i = box.cell.row * grid.cols + box.cell.col;
		seen.add(i);
		out.push({
			kind: 'headworks',
			at: box.at,
			cell: { ...box.cell },
			alongM: trenchPathToBoxM(manifold, box),
			spurRunM: 0,
			boxId: box.id
		});
	}

	for (let i = 0; i < passable.length; i++) {
		if (seen.has(i) || !passable[i] || !Number.isFinite(spur.costM[i])) continue;
		const col = i % grid.cols;
		const row = (i / grid.cols) | 0;
		const branch = spur.branchCell[i];
		out.push({
			kind: 'tap-in',
			at: cellCenter(grid, col, row),
			cell: { col, row },
			alongM: spur.branchAlongM[i] + spur.runM[i],
			branchCell: { col: branch % grid.cols, row: (branch / grid.cols) | 0 },
			branchAlongM: spur.branchAlongM[i],
			spurRunM: spur.runM[i]
		});
	}
	return out;
}

// ---------------------------------------------------------------------------
// What the supply run to a zone costs, from anywhere
// ---------------------------------------------------------------------------

/** What the cheapest priced path to a zone's ground costs, cell by cell. */
export interface SupplyField {
	grid: GridSpec;
	/** Meters-equivalent from each cell to the zone's ground; Infinity where nothing reaches. */
	costM: Float64Array;
	/** How long that same path is, meters. */
	runM: Float64Array;
}

/** The cells a zone's own ground covers — where its supply run may stop. */
export function zoneGroundCells(
	grid: GridSpec,
	passable: Uint8Array,
	yard: Yard,
	zone: Hydrozone
): number[] {
	const rings = yard.plots
		.filter((plot) => zone.plotIds.includes(plot.id))
		.map((plot) => plot.ring);
	const out: number[] = [];
	for (let r = 0; r < grid.rows; r++) {
		for (let c = 0; c < grid.cols; c++) {
			const i = r * grid.cols + c;
			if (!passable[i]) continue;
			const at = cellCenter(grid, c, r);
			if (rings.some((ring) => pointInRing(at, ring))) out.push(i);
		}
	}
	if (out.length > 0) return out;
	// A well too small to hold a trench cell center still has to be reached:
	// fall back to the diggable cell nearest each of the zone's plots.
	for (const plot of yard.plots) {
		if (!zone.plotIds.includes(plot.id)) continue;
		let mx = 0;
		let my = 0;
		for (const [x, y] of plot.ring) {
			mx += x;
			my += y;
		}
		const center: Vec2 = [mx / plot.ring.length, my / plot.ring.length];
		let best = -1;
		let bestD = Infinity;
		for (let i = 0; i < passable.length; i++) {
			if (!passable[i]) continue;
			const d = dist(cellCenter(grid, i % grid.cols, (i / grid.cols) | 0), center);
			if (d < bestD - 1e-12) {
				bestD = d;
				best = i;
			}
		}
		if (best >= 0 && !out.includes(best)) out.push(best);
	}
	return out;
}

const DC = [0, 1, 0, -1] as const;
const DR = [-1, 0, 1, 0] as const; // y is down, so N = row - 1

/**
 * What the cheapest supply run from every cell of the yard to this zone's own
 * ground would cost, in meters-equivalent.
 *
 * One Dijkstra outward from the zone's ground, stepping cell to cell over
 * ground that may be dug, each step priced the way {@link layingMeters} prices
 * a piece that length: by the ground under its middle. Ties go to the lower
 * cell index, so the field never depends on the order the queue happened to
 * come out in.
 */
export function supplyCostField(
	grid: GridSpec,
	passable: Uint8Array,
	yard: Yard,
	targets: readonly number[],
	cls: PipeClass = DRIP_SUPPLY_CLASS
): SupplyField {
	const n = grid.cols * grid.rows;
	const costM = new Float64Array(n).fill(Infinity);
	const runM = new Float64Array(n).fill(Infinity);
	const done = new Uint8Array(n);
	const queue: number[] = [];
	for (const i of targets) {
		if (i < 0 || i >= n || !passable[i]) continue;
		if (costM[i] === 0) continue;
		costM[i] = 0;
		runM[i] = 0;
		queue.push(i);
	}

	const heap = cheapestFirst(costM, queue);

	while (heap.size() > 0) {
		const i = heap.pop();
		if (done[i]) continue;
		done[i] = 1;
		const c = i % grid.cols;
		const r = (i / grid.cols) | 0;
		const from = cellCenter(grid, c, r);
		for (let d = 0; d < 4; d++) {
			const nc = c + DC[d];
			const nr = r + DR[d];
			if (nc < 0 || nc >= grid.cols || nr < 0 || nr >= grid.rows) continue;
			const j = nr * grid.cols + nc;
			if (done[j] || !passable[j]) continue;
			const to = cellCenter(grid, nc, nr);
			const step: LaidRun = { class: cls, from, to };
			const next = costM[i] + grid.cellM * layingCostPerM(step, yard);
			if (next < costM[j] - 1e-12) {
				costM[j] = next;
				runM[j] = runM[i] + grid.cellM;
				heap.push(j);
			}
		}
	}
	return { grid, costM, runM };
}

// ---------------------------------------------------------------------------
// The choice
// ---------------------------------------------------------------------------

/** Price one candidate, and say plainly where it may not be used. */
export function costOrigin(
	candidate: OriginCandidate,
	field: SupplyField,
	opts: { cls?: PipeClass } = {}
): OriginCost {
	const i = candidate.cell.row * field.grid.cols + candidate.cell.col;
	const supplyM = field.costM[i];
	const supplyRunM = field.runM[i];
	const teeInM = candidate.kind === 'tap-in' ? TEE_IN_ASSEMBLY : 0;
	// Main is dug whatever it crosses, so what the pressurized run costs is its
	// length at the trenched price and nothing else (laying.ts rule 1).
	const spurRunM = candidate.spurRunM;
	const spurM = spurRunM * DIG_COST_PER_M;
	// A remote solenoid's wire follows the main out to its tee; a headworks
	// solenoid's follows the mainline to the box it sits in. Both are trench
	// meters, and both carry the same splice slack.
	const wireM = candidate.alongM + WIRE_SLACK_M;
	const gauge = wireGauge(wireM);
	const maxRunM = PIPE_CLASSES[opts.cls ?? DRIP_SUPPLY_CLASS].maxRunM;
	const maxMainM = PIPE_CLASSES[MAINLINE_PIPE_CLASS].maxRunM;

	let refused: string | null = null;
	if (!Number.isFinite(supplyM)) {
		refused = 'no trench reaches this zone from there';
	} else if (wireM > MAX_18_AWG_M) {
		refused = `the wire home would run ${wireM.toFixed(1)} m, past the ${MAX_18_AWG_M} m 18 AWG carries`;
	} else if (supplyRunM > maxRunM) {
		refused = `the supply run would be ${supplyRunM.toFixed(1)} m, past the ${maxRunM} m one drip lateral holds`;
	} else if (candidate.alongM > maxMainM) {
		refused = `the main would run ${candidate.alongM.toFixed(1)} m to get there, past the ${maxMainM} m the mainline class holds`;
	}

	const wireCostM = wireM * WIRE_COST_PER_M;
	return {
		candidate,
		teeInM,
		spurM,
		spurRunM,
		supplyM: Number.isFinite(supplyM) ? supplyM : Infinity,
		supplyRunM: Number.isFinite(supplyRunM) ? supplyRunM : Infinity,
		wireM,
		wireCostM,
		totalM: Number.isFinite(supplyM) ? teeInM + spurM + supplyM + wireCostM : Infinity,
		gauge,
		valid: refused === null,
		refused
	};
}

const say = (m: number): string => m.toFixed(1);

/**
 * How many priced candidates a choice keeps for a reader to look at: **8**.
 *
 * Every diggable cell is a candidate and every one of them is priced, but the
 * list that comes back is a thing a person reads and a thing a plan carries
 * around. Eight is enough to see the shape of the answer — the winner, the
 * headworks control, and the near-misses either side of them — without hanging
 * a raster off every network.
 */
export const ORIGIN_SHORTLIST = 8;

/**
 * Where this drip zone's supply opens from: the manifold by the tap, or a tee
 * cut into the pressurized line out where the planting is.
 *
 * Every candidate is priced whole — the main carried out to it, the assembly,
 * the pipe by the ground it crosses, the wire — and the cheapest VALID one
 * ships. Ties go to the headworks: an assembly that saves nothing is an
 * assembly nobody should cut. Where no remote candidate is valid at all the
 * zone stays at the manifold and the note says why.
 */
export function chooseOrigin(
	zone: Hydrozone,
	yard: Yard,
	manifold: Manifold,
	stationId: string,
	opts: { passable?: Uint8Array; cls?: PipeClass } = {}
): OriginChoice | null {
	if (manifold.boxes.length === 0) return null;
	const grid = manifold.grid;
	const passable = opts.passable ?? diggableMask(grid, yard);
	const spur = spurCostField(grid, passable, mainlineCells(manifold, yard));
	const candidates = originCandidates(manifold, yard, stationId, { passable, spur });
	if (candidates.length === 0) return null;

	const field = supplyCostField(
		grid,
		passable,
		yard,
		zoneGroundCells(grid, passable, yard, zone),
		opts.cls ?? DRIP_SUPPLY_CLASS
	);
	const priced = candidates.map((c) => costOrigin(c, field, opts));
	const headworks = priced.find((p) => p.candidate.kind === 'headworks') ?? null;

	// Cheapest first; a tie is settled for the manifold, then for the tee
	// nearest the tap, so the same yard always taps in at the same place.
	const rank = (p: OriginCost): number => (p.candidate.kind === 'headworks' ? 0 : 1);
	const cheapest = (a: OriginCost, b: OriginCost): number =>
		a.totalM - b.totalM ||
		rank(a) - rank(b) ||
		a.candidate.alongM - b.candidate.alongM ||
		a.candidate.cell.row - b.candidate.cell.row ||
		a.candidate.cell.col - b.candidate.cell.col;
	const order = priced.filter((p) => p.valid).sort(cheapest);
	const best = order[0] ?? headworks ?? priced[0];
	const remote = best.candidate.kind === 'tap-in';

	const bestRemote = order.find((p) => p.candidate.kind === 'tap-in') ?? null;
	const notes: string[] = [];
	if (remote && headworks) {
		notes.push(
			`teed the mainline at ${say(best.candidate.alongM)} m: ${say(best.totalM)} vs ` +
				`${say(headworks.totalM)} meter-equivalents from the headworks — ` +
				`${TEE_IN_ASSEMBLY} for the tee-in assembly plus ${say(best.spurM)} of main and ` +
				`${say(best.supplyM)} of supply and ${say(best.wireCostM)} of wire against ` +
				`${say(headworks.supplyM)} of supply and ${say(headworks.wireCostM)} of wire.`
		);
	} else if (headworks) {
		notes.push(
			bestRemote
				? `kept the headworks origin: ${say(headworks.totalM)} vs ${say(bestRemote.totalM)} ` +
						`meter-equivalents for the best tee-in, at ${say(bestRemote.candidate.alongM)} m ` +
						`along the main — the ${TEE_IN_ASSEMBLY} the assembly costs is more than the ` +
						`${say(headworks.totalM - bestRemote.totalM + TEE_IN_ASSEMBLY)} of pipe and wire it ` +
						`would save.`
				: `kept the headworks origin: no tee-in on this yard can be used — ` +
						`${priced
							.filter((p) => p.candidate.kind === 'tap-in')
							.map((p) => p.refused)
							.filter((why, k, all): why is string => !!why && all.indexOf(why) === k)
							.join('; ')}.`
		);
	}

	// The shortlist is the winner, the control, and the next-cheapest few — the
	// arithmetic a person would want to check, and not one row per cell.
	const shortlist: OriginCost[] = [];
	for (const p of [best, ...(headworks ? [headworks] : []), ...priced.slice().sort(cheapest)]) {
		if (shortlist.includes(p)) continue;
		shortlist.push(p);
		if (shortlist.length >= ORIGIN_SHORTLIST) break;
	}

	return {
		stationId,
		zoneId: zone.id,
		best,
		headworks,
		candidates: shortlist,
		remote,
		notes
	};
}

/**
 * Open this run from the chosen origin: the nearest cell of the run's own
 * raster that a pipe may be buried in.
 *
 * The trench raster and the drip raster are different grids (half a meter
 * against the soil's emitter spacing), so the point the choice landed on has
 * to be resolved once more here. Ties go to the lowest cell index, so the same
 * choice always opens the same cell. Hands back false where the run's raster
 * has no diggable ground at all, which leaves the input exactly as it was.
 */
export function applyOrigin(input: DripInput, at: Vec2): boolean {
	const { grid, passable } = input;
	let best = -1;
	let bestD = Infinity;
	for (let i = 0; i < passable.length; i++) {
		if (!passable[i]) continue;
		const d = dist(cellCenter(grid, i % grid.cols, (i / grid.cols) | 0), at);
		if (d < bestD - 1e-12) {
			bestD = d;
			best = i;
		}
	}
	if (best < 0) return false;
	input.source = { col: best % grid.cols, row: (best / grid.cols) | 0 };
	return true;
}

/**
 * The valve box a remote choice puts in the ground: one box, over the tee,
 * holding that zone's solenoids and its filter-and-reducer kit.
 *
 * Numbered `box-r1`, `box-r2`, … so it reads apart from the manifold's own
 * `box-1`/`box-2` everywhere a box id is shown, and carries how far along the
 * pressurized line its tee sits — which is the wire home, and what the note
 * quotes — plus the box by the tap its solenoids left, so a finished plan can
 * still be asked where this zone WOULD have opened from.
 */
export function remoteValveBox(
	choice: OriginChoice,
	index: number,
	stationIds: readonly string[] = [choice.stationId],
	homeBoxId?: string
): ValveBox {
	return {
		id: `box-r${index + 1}`,
		at: choice.best.candidate.at,
		cell: { ...choice.best.candidate.cell },
		stationIds: [...stationIds],
		remote: true,
		tapInAtM: choice.best.candidate.alongM,
		...(homeBoxId === undefined ? {} : { homeBoxId })
	};
}

/** A remote station, once the ground for it has actually been opened. */
export interface TappedIn {
	/** The box over the tee, ready to go into `manifold.boxes`. */
	box: ValveBox;
	/**
	 * The main carried from the existing line out to that tee, or null where
	 * the tee is cut into the line exactly where it already runs and there is
	 * nothing to dig.
	 */
	run: MainlineRun | null;
}

/**
 * Cut the tee: carry the main from the mainline out to the chosen point and
 * set the box over it.
 *
 * The pressurized leg is routed by the same machinery the mainline itself is
 * routed by — same raster, same class, same open-ground sharing — because it
 * IS mainline: a plan that quoted a tee-in without digging the pipe that
 * reaches it would be a plan whose parts list and drawing disagree. It is
 * marked `spur` so the trunk stays one line for everything that measures
 * distance along it.
 *
 * Hands back null where no trench reaches the point after all, which leaves
 * the caller to keep the headworks origin and say so.
 */
export function tapIntoMainline(
	manifold: Manifold,
	yard: Yard,
	choice: OriginChoice,
	index: number,
	opts: {
		stationIds?: readonly string[];
		homeBoxId?: string;
		carriedLph?: number;
		seed?: number;
		openGround?: OpenGround;
		passable?: Uint8Array;
		/** Which router lays the leg — the manifold's own setting, passed straight through. */
		router?: SupplyRouter;
		/** Whether it is planned in the open first — likewise. */
		openRoute?: boolean;
		/** What a meter under a tree costs the spur (risk.ts) — likewise. */
		riskFactor?: number;
	} = {}
): TappedIn | null {
	const grid = manifold.grid;
	const candidate = choice.best.candidate;
	const box = remoteValveBox(choice, index, opts.stationIds, opts.homeBoxId);
	const branch = candidate.branchCell;
	if (!branch || (branch.col === candidate.cell.col && branch.row === candidate.cell.row))
		return { box, run: null };

	const passable = opts.passable ?? diggableMask(grid, yard);
	const net = routeSupply(
		buildMainlineInput(
			grid,
			passable,
			branch,
			candidate.cell,
			opts.carriedLph ?? 0,
			opts.seed,
			opts.openGround,
			riskFor(yard, grid, opts.riskFactor)
		),
		{
			tubing: MAINLINE_PIPE_CLASS,
			yard,
			// A spur out to a tee runs across a yard the trunk has already been
			// dug across, and the open planner reads that ground too (T-026-03).
			...(opts.openGround ? { trenchLines: opts.openGround.lines } : {}),
			...(opts.router ? { router: opts.router } : {}),
			...(opts.openRoute === undefined ? {} : { openRoute: opts.openRoute })
		}
	);
	if (!net) return null;
	if (opts.openGround) recordTrench(opts.openGround, MAINLINE_LABEL, net);
	// The estimate got the tee placed; the routed leg is what actually goes in
	// the ground, so the wire home is measured off THAT — the Dijkstra walks
	// cell to cell and the router may take a longer way round a keep-out.
	return {
		box: { ...box, tapInAtM: (candidate.branchAlongM ?? 0) + net.tubingM },
		run: { fromId: MAINLINE_TEE_ID, toId: box.id, net, lengthM: net.tubingM, spur: true }
	};
}

// ---------------------------------------------------------------------------
// The pathology: a supply run that shadows the line it should have teed into
// ---------------------------------------------------------------------------

/**
 * How close a supply run has to be to the mainline to count as touching it,
 * meters: **0.5**.
 *
 * One trench cell (`TRENCH_CELL_M`). Two pipes a cell apart are two pipes in
 * one trench, which is a fitter's decision and a good one; the question this
 * measurement asks is a different one — where does this zone's water leave the
 * pressurized line — and half a meter is as close as two cell centers ever get
 * without being the same piece of ground.
 */
export const MAINLINE_CONTACT_M = 0.5;

/**
 * How close a supply run may run BESIDE the mainline before it is shadowing
 * it rather than crossing it, meters: **1**.
 */
export const SHADOW_NEAR_M = 1;

/**
 * How far a supply run may shadow the mainline before the plan is wrong,
 * meters: **3**.
 *
 * A run leaves its valve alongside whatever else leaves that valve, and for
 * the first meter or two that is simply what a trench looks like. Past three
 * meters it is not leaving any more, it is travelling — a second pipe carried
 * the length of a line that was already going that way, which is exactly the
 * arrangement a tee replaces.
 */
export const SHADOW_RUN_M = 3;

/** How finely the pathology tests walk a run, meters: a fifth of the shadow limit. */
const SHADOW_STEP_M = SHADOW_RUN_M / 15;

/**
 * The pressurized line a zone's supply is measured against, taut, as
 * polylines: the TRUNK — tap out to the valve boxes — and by default nothing
 * else.
 *
 * The trunk is the line every zone could have opened from before any tee was
 * cut, and it is the line the pathology is about. A spur is not: it exists
 * only because some zone DID tee, and it is dug through a corridor every later
 * run is invited to share (T-011-03 trench sharing). Measuring a later run's
 * supply against a spur would make that sharing — a saving this planner works
 * hard for — read as a fault, and the thing that says whether a tee was owed
 * is the arithmetic in {@link chooseOrigin}, not the geometry.
 *
 * The one spur that always counts is the zone's OWN, named by `ownBoxId`: that
 * is where its water leaves the pressurized line, so it is the contact the
 * rule is looking for. Pass `spurs` to measure against every meter of main in
 * the ground, which is what a reader asking "how much pipe is lying beside
 * pipe here" wants.
 */
export function mainlineLines(
	manifold: Manifold,
	yard?: Yard,
	opts: { spurs?: boolean; ownBoxId?: string } = {}
): Vec2[][] {
	const lines: Vec2[][] = [];
	for (const run of manifold.runs) {
		if (!run.net) continue;
		if (run.spur && !opts.spurs && run.toId !== opts.ownBoxId) continue;
		for (const poly of networkPolylines(run.net, yard)) if (poly.length > 1) lines.push(poly);
	}
	if (lines.length === 0) lines.push([manifold.tapAt, manifold.tapAt]);
	return lines;
}

/**
 * The box this zone's water leaves the pressurized line at, where that is a
 * box of its own over a tee — so the spur feeding it counts as line the zone
 * is measured against, and every other zone's spur does not.
 */
function ownBox(manifold: Manifold, zone: Hydrozone): { ownBoxId?: string } {
	const box = manifold.boxes.find(
		(b) => b.remote && b.stationIds.some((id) => id === zone.id || id.startsWith(`${zone.id}-`))
	);
	return box ? { ownBoxId: box.id } : {};
}

/** How far a point stands from the nearest pressurized line, meters. */
function distToLines(p: Vec2, lines: readonly Vec2[][]): number {
	let best = Infinity;
	for (const line of lines)
		for (let i = 1; i < line.length; i++)
			best = Math.min(best, distToSegment(p, line[i - 1], line[i]));
	return best;
}

/**
 * The stretches of a drip network that are SUPPLY rather than planting: the
 * pipe getting the water to the zone's ground, not the dripline lying on it.
 *
 * Read off the taut geometry (taut.ts), which is what actually gets installed,
 * and split at every step: a leg that starts outside the bed and finishes
 * inside it is supply for the part outside and dripline for the part in.
 */
export function supplyPolylines(net: DripNetwork, zone: Hydrozone, yard: Yard): Vec2[][] {
	const rings = yard.plots.filter((plot) => zone.plotIds.includes(plot.id)).map((p) => p.ring);
	const inPlanting = (p: Vec2): boolean => rings.some((ring) => pointInRing(p, ring));
	const out: Vec2[][] = [];
	let run: Vec2[] = [];
	for (const line of networkPolylines(net, yard)) {
		for (let i = 1; i < line.length; i++) {
			const legM = dist(line[i - 1], line[i]);
			const steps = Math.max(1, Math.ceil(legM / SHADOW_STEP_M));
			for (let k = 0; k < steps; k++) {
				const a = lerp(line[i - 1], line[i], k / steps);
				const b = lerp(line[i - 1], line[i], (k + 1) / steps);
				if (inPlanting(lerp(a, b, 0.5))) {
					if (run.length > 1) out.push(run);
					run = [];
					continue;
				}
				if (run.length === 0) run.push(a);
				run.push(b);
			}
		}
		if (run.length > 1) out.push(run);
		run = [];
	}
	return out;
}

/**
 * Where this zone's supply MEETS the pressurized line — one entry per stretch
 * of contact, however long that stretch is.
 *
 * A sound plan has exactly one: the tee it was cut at, or the headworks box it
 * left. Two means the run left the line and came back to it, which is a second
 * take-off nobody bought, and it is the thing the render was showing.
 */
export function mainlineContacts(
	net: DripNetwork,
	manifold: Manifold,
	zone: Hydrozone,
	yard: Yard,
	opts: { spurs?: boolean } = {}
): Vec2[] {
	const lines = mainlineLines(manifold, yard, { ...opts, ...ownBox(manifold, zone) });
	const out: Vec2[] = [];
	for (const run of supplyPolylines(net, zone, yard)) {
		let touching = false;
		for (let i = 0; i < run.length; i++) {
			const near = distToLines(run[i], lines) <= MAINLINE_CONTACT_M;
			// One tee is one tee however many branches of the tree leave it: a
			// point already counted is not a second way in, it is the same hole.
			if (near && !touching && !out.some((p) => dist(p, run[i]) <= MAINLINE_CONTACT_M))
				out.push(run[i]);
			touching = near;
		}
	}
	return out;
}

/** One stretch of supply run laid alongside the mainline instead of teeing into it. */
export interface Shadow {
	/** How long the two run beside each other, meters. */
	lengthM: number;
	/** Where the shadowing starts, plan meters. */
	from: Vec2;
	/** Where it stops. */
	to: Vec2;
}

/**
 * Every stretch where this zone's supply runs within {@link SHADOW_NEAR_M} of
 * the pressurized line for longer than {@link SHADOW_RUN_M}.
 *
 * Measured on the taut geometry every fixture ships, because a shadow is a
 * thing you see on the drawing and the drawing is drawn taut.
 */
export function mainlineShadows(
	net: DripNetwork,
	manifold: Manifold,
	zone: Hydrozone,
	yard: Yard,
	opts: { spurs?: boolean } = {}
): Shadow[] {
	const lines = mainlineLines(manifold, yard, { ...opts, ...ownBox(manifold, zone) });
	const out: Shadow[] = [];
	for (const run of supplyPolylines(net, zone, yard)) {
		let lengthM = 0;
		let from: Vec2 | null = null;
		let to: Vec2 = run[0];
		const close = (): void => {
			if (from && lengthM > SHADOW_RUN_M) out.push({ lengthM, from, to });
			lengthM = 0;
			from = null;
		};
		for (let i = 1; i < run.length; i++) {
			if (distToLines(lerp(run[i - 1], run[i], 0.5), lines) <= SHADOW_NEAR_M) {
				if (!from) from = run[i - 1];
				lengthM += dist(run[i - 1], run[i]);
				to = run[i];
			} else close();
		}
		close();
	}
	return out;
}

/**
 * Recheck a shipped drip zone's supply against the line it came off, from
 * first principles.
 *
 * Returns one plain-English line per thing wrong, empty where the run is
 * sound — the same shape and the same contract as `validateNetwork` and
 * `validatePressureDomains`. Two rules, and they are the two the render was
 * breaking:
 *
 * - the supply meets the pressurized line at exactly ONE point, its tee or the
 *   box it left;
 * - and it never runs beside that line for more than {@link SHADOW_RUN_M}.
 *
 * The solenoid wire is exempt from both by not being pipe: it shares the
 * trench on purpose (T-011-03), and sharing a trench is what it is for.
 */
export function validateSupplyAgainstMainline(
	net: DripNetwork,
	manifold: Manifold,
	zone: Hydrozone,
	yard: Yard
): string[] {
	const v: string[] = [];
	const contacts = mainlineContacts(net, manifold, zone, yard);
	if (contacts.length > 1)
		v.push(
			`${zone.id}'s supply meets the mainline at ${contacts.length} places ` +
				`(${contacts.map((p) => `(${p[0].toFixed(1)}, ${p[1].toFixed(1)})`).join(', ')}) — ` +
				`a zone opens off the line once, at its tee or at its box, and nowhere else`
		);
	for (const shadow of mainlineShadows(net, manifold, zone, yard))
		v.push(
			`${zone.id}'s supply runs within ${SHADOW_NEAR_M} m of the mainline for ` +
				`${shadow.lengthM.toFixed(1)} m, from (${shadow.from[0].toFixed(1)}, ` +
				`${shadow.from[1].toFixed(1)}) to (${shadow.to[0].toFixed(1)}, ${shadow.to[1].toFixed(1)}) — ` +
				`past ${SHADOW_RUN_M} m that is a second pipe shadowing the line, not a run leaving a valve`
		);
	return v;
}
