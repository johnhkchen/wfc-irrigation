/**
 * How many times somebody sets up a dig.
 *
 * Every score in this folder prices a trench by the meter — `DIG_COST_PER_M`
 * in laying.ts, and the router weighs one corridor against another with it.
 * An installer does not quote a trench that way. A trench network is put in
 * the ground as PASSES: back the trencher up to the start, drop the boom,
 * string a line so the cut is straight, and walk one run out. Then stop, lift,
 * reposition, string again. The meters in the middle of a long pass are the
 * cheapest meters on the job; the ones either side of every setup are the
 * dearest, and a score that only counts meters cannot tell the two apart.
 *
 * That is what this module counts, and what it is for:
 *
 * - **A pass is a straight cut.** {@link splitPasses} walks a laid line and
 *   keeps extending the pass while every stretch of it stays within
 *   {@link PASS_BEARING_TOLERANCE_DEG} of the pass's own chord. Past that the
 *   machine has to be lifted and re-aimed, so a new pass starts. A straight
 *   line is one pass, an L is two, a six-bend snake is seven.
 *
 * - **A spine runs THROUGH a tee.** Junction-to-junction runs (taut.ts
 *   `networkRuns`) are the wrong unit here: a trencher cutting a spine does
 *   not stop because a branch leaves it. So the runs are stitched back into
 *   CHAINS first — at each junction the outgoing run that best continues the
 *   incoming bearing carries the chain on, and the others start chains of
 *   their own. The spine's pass runs on; the branch is a setup.
 *
 * - **Only trenched meters ride in a pass.** Dripline uncoiled down a bed is
 *   not trenched — no machine, no setup, nothing to count (laying.ts
 *   `surface`). Only the `dig` and `sleeve` meters are cut into passes, which
 *   is why a run that dips through a bed and out again is two passes and not
 *   one.
 *
 * - **A meter is dug once.** Where two networks follow the same ground the
 *   later one is dropped from the count, exactly as the trench ledger drops it
 *   (T-011-03, trenches.ts) — shared meters belong to one pass, not two.
 *
 * Then it prices them: {@link PASS_SETUP_COST} per pass, and
 * {@link SHORT_PASS_FACTOR} on the trenched meters of a pass shorter than
 * {@link MIN_MACHINE_PASS_M}, because a cut that short is somebody on their
 * knees with a spade rather than a machine at all.
 *
 * - **A bearing is a re-sight.** Passes are free of each other but DIRECTIONS
 *   are not: {@link bearingFamilies} folds every cut's chord mod 180 and
 *   clusters them within the same {@link PASS_BEARING_TOLERANCE_DEG} a pass is
 *   allowed to wander, so "one bearing family" and "one pass" agree about
 *   angles. Only the cuts a machine makes are counted — nobody strings a line
 *   for a stub they dig by hand. Every family past the first two costs
 *   {@link BEARING_FAMILY_COST} — the first two being the orthogonal pair
 *   every yard lays pipe in for nothing (T-026-04).
 *
 * Deterministic: same plan, same passes, same order, every time. Pure and
 * framework-free — no DOM, no `Math.random`. Units follow types.ts: meters,
 * plan-local, y DOWN, bearings in degrees clockwise on screen.
 */
import type { PipeClass } from './components';
import { angleOfDeg, dist, lerp, sub } from './geometry';
import type { LayingContext } from './laying';
import { DIG_COST_PER_M, LAYING_CELL_M, SLEEVE_COST_PER_M, layingContext } from './laying';
import { networkRuns, runPolyline, tautCellKey } from './taut';
import type { DripNetwork, GridSpec, IrrigationPlan, Vec2, Yard } from './types';

// ---------------------------------------------------------------------------
// The prices, and the tolerance that decides where one pass ends
// ---------------------------------------------------------------------------

/**
 * How far a trench may wander off its own chord and still be ONE pass,
 * degrees: **±10**.
 *
 * A trencher is aimed, not steered. The operator sights down a string line,
 * drops the boom and walks it, and the cut comes out as straight as the line
 * was. Ten degrees is about as far as the boom can be crabbed along the way
 * without lifting it — a gentle sweep round a bed edge stays one cut, and a
 * real corner does not. Measured against the pass's CHORD rather than the last
 * stretch, so a long shallow curve cannot creep round ninety degrees ten at a
 * time.
 */
export const PASS_BEARING_TOLERANCE_DEG = 10;

/**
 * What one pass costs before a spade turns, in meters-equivalent of plain
 * tubing-laying: **4**.
 *
 * Walk the machine to the start, back it square, drop the boom, pull a string
 * line and sight it, start the cut, and at the far end lift and clear the
 * spoil off the boom. It is a lump — the same whether the run is three meters
 * or thirty — and at 4 m-equivalent it is worth a little over a meter of
 * trench (`DIG_COST_PER_M` = 3). That is deliberately modest: it is not meant
 * to stop a plan branching, only to stop it branching for free. Three of them
 * (12) cost about a tee and a half, which is what an installer means when they
 * say they would rather cut one more tee than make three more setups.
 */
export const PASS_SETUP_COST = 4;

/**
 * How long a pass has to be before a machine can make it, meters: **2**.
 *
 * Shorter than that and there is nowhere to get the machine square and nothing
 * for the boom to settle into before it is out the other side — the operator
 * would spend longer positioning than cutting. Two meters is roughly a
 * walk-behind trencher's own length plus the room to line it up, which is the
 * honest floor.
 */
export const MIN_MACHINE_PASS_M = 2;

/**
 * What the trenched meters of a too-short pass cost, as a multiple of what
 * they would have cost in a machinable one: **2**.
 *
 * A stub of trench under two meters is hand work: a spade, a mattock through
 * the roots, and somebody kneeling. Double is the ordinary rule of thumb for
 * hand-digging against machine-digging over a short length, and it is what
 * makes a plan prefer one four-meter cut to two of two — which is what a crew
 * prefers too.
 */
export const SHORT_PASS_FACTOR = 2;

/**
 * What one more BEARING FAMILY costs, in meters-equivalent of plain
 * tubing-laying: **3**.
 *
 * A pass is a setup; a bearing is a re-sight. Every family of parallel cuts on
 * a job is one more direction somebody has to establish and hold in their
 * head on dig day: a peg at each end, a string pulled and squinted down, the
 * spoil side agreed, and every later cut on that family checked against it. Six
 * passes on two bearings is one string line moved five times; six passes on six
 * bearings is six lines, six sightings, and six chances to put a trench in
 * eight degrees off.
 *
 * Three meters is deliberately less than a pass setup ({@link
 * PASS_SETUP_COST} = 4) and a long way under a tee (`TEE_COST` = 8): a new
 * bearing is cheaper than a new setup because the setup happens anyway, and no
 * number of bearings should ever buy a fitting. It is a real installer cost, so
 * it may buy meters the way a setup does — but it is priced to NUDGE. Two
 * layouts a meter apart (3 m-equivalent of trench) are exactly where it
 * speaks, and a layout that saves a tee's worth of hardware wins on either
 * price.
 *
 * It is charged per family and never per meter. A length multiplier on
 * alignment is the failure mode `GRAIN_WEIGHT` (grain.ts) is a monument to:
 * the plan is minimally spanning, and alignment must never buy meters by the
 * meter. Counting families is counting events an installer really pays for,
 * which is the same thing {@link PASS_SETUP_COST} counts.
 */
export const BEARING_FAMILY_COST = 3;

/**
 * How many bearing families a yard gets for nothing: **2**.
 *
 * Every yard has an orthogonal pair — along the fence and across it — and no
 * plan that lays pipe in a rectangle can do without both. Charging for them
 * would charge every layout the same amount for being a layout, which moves no
 * comparison and only makes the numbers larger. So the first two are free and
 * the third one is the first thing anybody pays for, which is also the first
 * one an installer notices.
 */
export const FREE_BEARING_FAMILIES = 2;

/** The contexts that go in a trench at all — the ones a pass is made of. */
const TRENCHED: ReadonlySet<LayingContext> = new Set<LayingContext>(['dig', 'sleeve']);

/** Float slack: degrees for bearings, meters for lengths. */
const EPS_DEG = 1e-9;
const EPS_M = 1e-9;

// ---------------------------------------------------------------------------
// One pass
// ---------------------------------------------------------------------------

/** One setup of the machine: the straight cut it makes before it is lifted. */
export interface Pass {
	/**
	 * Whose ground this is — the drip zone, the sprinkler station, or
	 * {@link MAINLINE_PASS_LABEL}. Passes of one network keep their order.
	 */
	id: string;
	/** The cut, source end first. Plan meters. */
	points: Vec2[];
	/** How long the cut is, meters — its `dig` and `sleeve` meters together. */
	lengthM: number;
	/** Of those meters, the ones that are plain trench. */
	digM: number;
	/** Of those meters, the ones that go under something in a sleeve. */
	sleeveM: number;
	/** False when the cut is under {@link MIN_MACHINE_PASS_M}: hand work. */
	machinable: boolean;
}

/**
 * What the mainline's passes are called. Pinned to `MAINLINE_LABEL`
 * (manifold.ts) by a test and written out here rather than imported, because
 * manifold reaches the routers and the routers reach this.
 */
export const MAINLINE_PASS_LABEL = 'the mainline';

/** The class each half of a plan's plumbing is. Pinned to their modules by a test. */
const MAINLINE_CLASS: PipeClass = 'mainline';
const LATERAL_CLASS: PipeClass = 'lateral-19mm';
const DRIP_CLASS: PipeClass = 'lateral-13mm';

// ---------------------------------------------------------------------------
// Splitting a line into passes
// ---------------------------------------------------------------------------

/** One short piece of a laid line, already known to be trenched or not. */
interface Piece {
	from: Vec2;
	to: Vec2;
	/** Its length, meters — carried rather than recomputed so the meters add up. */
	m: number;
	context: LayingContext;
}

/** Which way this piece points, degrees clockwise on screen from +x. */
const bearingOf = (piece: { from: Vec2; to: Vec2 }): number =>
	angleOfDeg(sub(piece.to, piece.from));

/** `deg` brought into (-180, 180] — the turn, signed, shortest way round. */
const turnDeg = (deg: number): number => {
	let d = ((deg % 360) + 360) % 360;
	if (d > 180) d -= 360;
	return d;
};

/**
 * Cut a chain of pieces into maximal passes.
 *
 * Greedy and forward-only, which is what makes it deterministic and what makes
 * it match the machine: the operator starts a cut, keeps going while it is
 * still the same cut, and stops when it is not. A piece joins the pass when
 * EVERY piece in it — the new one included — lies within the tolerance of the
 * pass's chord from its first point to the new last one. Otherwise the pass
 * closes and the piece starts the next.
 *
 * The bookkeeping is the running span of bearings rather than a re-walk: the
 * chord is inside the tolerance of every piece exactly when it is inside it of
 * the widest two, so this stays linear however long the cut is.
 */
function splitPieces(pieces: readonly Piece[], toleranceDeg: number): Piece[][] {
	const out: Piece[][] = [];
	let cur: Piece[] = [];
	let base = 0; // the first piece's bearing — everything else is measured off it
	let lo = 0;
	let hi = 0;
	for (const piece of pieces) {
		if (piece.m <= EPS_M) continue;
		const bearing = bearingOf(piece);
		if (cur.length === 0) {
			cur = [piece];
			base = bearing;
			lo = 0;
			hi = 0;
			continue;
		}
		const rel = turnDeg(bearing - base);
		const nextLo = Math.min(lo, rel);
		const nextHi = Math.max(hi, rel);
		const chord = turnDeg(bearingOf({ from: cur[0].from, to: piece.to }) - base);
		const fits =
			nextHi - chord <= toleranceDeg + EPS_DEG && chord - nextLo <= toleranceDeg + EPS_DEG;
		if (fits) {
			cur.push(piece);
			lo = nextLo;
			hi = nextHi;
		} else {
			out.push(cur);
			cur = [piece];
			base = bearing;
			lo = 0;
			hi = 0;
		}
	}
	if (cur.length > 0) out.push(cur);
	return out;
}

/**
 * Cut one laid line into the passes it would be dug as, ignoring the ground.
 *
 * The shape half of the answer, exported so a constructed shape can be checked
 * without a yard behind it: a straight line comes back as one pass, an L as
 * two, a snake as one more than its bends. Every point of the input is in
 * exactly one pass, and consecutive passes share the vertex between them.
 */
export function splitPasses(
	line: readonly Vec2[],
	toleranceDeg: number = PASS_BEARING_TOLERANCE_DEG
): Vec2[][] {
	const pieces: Piece[] = [];
	for (let i = 1; i < line.length; i++) {
		const m = dist(line[i - 1], line[i]);
		if (m <= EPS_M) continue;
		pieces.push({ from: line[i - 1], to: line[i], m, context: 'dig' });
	}
	if (pieces.length === 0) return line.length > 0 ? [[...line]] : [];
	return splitPieces(pieces, toleranceDeg).map((group) => [
		group[0].from,
		...group.map((piece) => piece.to)
	]);
}

// ---------------------------------------------------------------------------
// Reading a laid line against the yard
// ---------------------------------------------------------------------------

/**
 * Cut a laid line into the same short pieces {@link layingMeters} prices it
 * in, each labelled with the ground under its own middle.
 *
 * The piece length is arrived at exactly as laying.ts arrives at it — the
 * segment's own length divided by however many {@link LAYING_CELL_M} pieces it
 * takes — so the meters this module counts and the meters the parts list buys
 * are the same meters to floating point, and the two columns can be checked
 * against each other.
 */
function piecesOf(line: readonly Vec2[], cls: PipeClass, yard: Yard): Piece[] {
	const pieces: Piece[] = [];
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1];
		const b = line[i];
		const spanM = dist(a, b);
		if (!(spanM > 0)) continue;
		const count = Math.max(1, Math.ceil(spanM / LAYING_CELL_M));
		const pieceM = spanM / count;
		for (let k = 0; k < count; k++) {
			const from = lerp(a, b, k / count);
			const to = lerp(a, b, (k + 1) / count);
			pieces.push({ from, to, m: pieceM, context: layingContext({ class: cls, from, to }, yard) });
		}
	}
	return pieces;
}

/**
 * The trenched stretches of a piece list: contiguous runs of `dig`/`sleeve`
 * pieces, with everything laid on grade — and everything `skip` says somebody
 * else already dug — cutting the line in two.
 */
function trenchedStretches(pieces: readonly Piece[], skip?: (piece: Piece) => boolean): Piece[][] {
	const out: Piece[][] = [];
	let cur: Piece[] | null = null;
	for (const piece of pieces) {
		if (!TRENCHED.has(piece.context) || (skip && skip(piece))) {
			cur = null;
			continue;
		}
		if (!cur) {
			cur = [];
			out.push(cur);
		}
		cur.push(piece);
	}
	return out;
}

/** One group of pieces, made into the pass it is. */
function passOf(id: string, group: readonly Piece[]): Pass {
	let digM = 0;
	let sleeveM = 0;
	for (const piece of group) {
		if (piece.context === 'sleeve') sleeveM += piece.m;
		else digM += piece.m;
	}
	const lengthM = digM + sleeveM;
	return {
		id,
		points: [group[0].from, ...group.map((piece) => piece.to)],
		lengthM,
		digM,
		sleeveM,
		machinable: lengthM >= MIN_MACHINE_PASS_M - EPS_M
	};
}

// ---------------------------------------------------------------------------
// Stitching junction-to-junction runs back into chains
// ---------------------------------------------------------------------------

/**
 * The lines this network is really dug as, with the spines put back together.
 *
 * `networkRuns` cuts at every junction, which is right for fittings and wrong
 * for trenching: a cut does not stop because a branch left it. So each run is
 * given ONE continuation — of the runs leaving the junction it ends at, the
 * one that turns least — and the rest begin chains of their own. Ties go to
 * the earlier run in `networkRuns` order, which is what keeps this repeatable.
 *
 * The runs are read WITHOUT a yard on purpose, which is the same reading
 * `networkLaying` and `tautNetworkM` take (taut.ts `runPolyline` is where that
 * choice is made). Handing the yard over re-checks every sample against
 * `isDiggable` and can leave a leg less pulled than the one the score priced
 * and the parts list bought — and a pass measured off a different pipe from
 * the meters it is meant to reconcile with is worse than no pass at all.
 */
export function digChains(net: DripNetwork): Vec2[][] {
	const runs = networkRuns(net);
	if (runs.length === 0) return [];
	const lines = runs.map((run) => runPolyline(net, run));
	const keyOf = (cell: { col: number; row: number }): string => tautCellKey(cell.col, cell.row);
	const startsAt = new Map<string, number[]>();
	runs.forEach((run, i) => {
		const key = keyOf(run.cells[0]);
		const list = startsAt.get(key);
		if (list) list.push(i);
		else startsAt.set(key, [i]);
	});

	const nextOf = new Array<number>(runs.length).fill(-1);
	const continued = new Set<number>();
	for (let i = 0; i < runs.length; i++) {
		const line = lines[i];
		if (line.length < 2) continue;
		const incoming = angleOfDeg(sub(line[line.length - 1], line[line.length - 2]));
		const outs = (startsAt.get(keyOf(runs[i].cells[runs[i].cells.length - 1])) ?? []).filter(
			(j) => j !== i && !continued.has(j) && lines[j].length >= 2
		);
		let best = -1;
		let bestTurn = Infinity;
		for (const j of outs) {
			const leaving = angleOfDeg(sub(lines[j][1], lines[j][0]));
			const turn = Math.abs(turnDeg(leaving - incoming));
			if (turn < bestTurn - EPS_DEG) {
				bestTurn = turn;
				best = j;
			}
		}
		if (best < 0) continue;
		nextOf[i] = best;
		continued.add(best);
	}

	const chains: Vec2[][] = [];
	for (let i = 0; i < runs.length; i++) {
		if (continued.has(i)) continue;
		const chain: Vec2[] = [];
		const seen = new Set<number>();
		for (let at = i; at >= 0 && !seen.has(at); at = nextOf[at]) {
			seen.add(at);
			const line = lines[at];
			if (chain.length === 0) chain.push(...line);
			else chain.push(...(dist(chain[chain.length - 1], line[0]) <= EPS_M ? line.slice(1) : line));
		}
		if (chain.length >= 2) chains.push(chain);
	}
	return chains;
}

// ---------------------------------------------------------------------------
// The passes of one network, and of a whole plan
// ---------------------------------------------------------------------------

/** What {@link networkPasses} may be told about ground somebody already opened. */
export interface PassOptions {
	/** Skip a piece whose middle falls on ground an earlier network dug. */
	alreadyDug?: (at: Vec2) => boolean;
	/** How far off its chord a cut may wander (default {@link PASS_BEARING_TOLERANCE_DEG}). */
	toleranceDeg?: number;
}

/**
 * The passes one network is dug as: its chains, read against the yard, cut at
 * every stretch of ground it does not trench, and each stretch split where the
 * machine would have to be lifted.
 */
export function networkPasses(
	id: string,
	net: DripNetwork,
	cls: PipeClass,
	yard: Yard,
	opts: PassOptions = {}
): Pass[] {
	const toleranceDeg = opts.toleranceDeg ?? PASS_BEARING_TOLERANCE_DEG;
	const skip = opts.alreadyDug
		? (piece: Piece): boolean => opts.alreadyDug!(lerp(piece.from, piece.to, 0.5))
		: undefined;
	const passes: Pass[] = [];
	for (const chain of digChains(net))
		for (const stretch of trenchedStretches(piecesOf(chain, cls, yard), skip))
			for (const group of splitPieces(stretch, toleranceDeg)) passes.push(passOf(id, group));
	return passes;
}

/** Whether two networks are counted on the very same raster (trenches.ts). */
const sameRaster = (a: GridSpec, b: GridSpec): boolean =>
	a.cellM === b.cellM && a.origin[0] === b.origin[0] && a.origin[1] === b.origin[1];

/**
 * Every pass a whole plan is dug as, in the order the ground is opened: the
 * mainline first, then each sprinkler station's lateral, then the drip zones.
 *
 * The order is the trench ledger's order (bom.ts `trenchAccount`) and for the
 * same reason: the mainline is the first thing in the ground, and a later run
 * that follows a trench somebody already opened is laying pipe, not digging.
 * Those shared meters are dropped here exactly as the ledger drops them, so a
 * meter of ground rides in ONE pass. Sharing is only claimed between networks
 * counted on the same raster — a drip net laid on its own finer grid neither
 * takes ground nor gives it, which is what trenches.ts says at length.
 */
export function digPasses(plan: IrrigationPlan): Pass[] {
	const yard = plan.yard;
	const grid = plan.manifold.grid;
	const claimed = new Set<number>();
	const passes: Pass[] = [];
	const alreadyDug = (at: Vec2): boolean => {
		const col = Math.floor((at[0] - grid.origin[0]) / grid.cellM);
		const row = Math.floor((at[1] - grid.origin[1]) / grid.cellM);
		return claimed.has(row * grid.cols + col);
	};
	const take = (id: string, net: DripNetwork | null | undefined, cls: PipeClass): void => {
		if (!net) return;
		const shares = sameRaster(net.grid, grid);
		passes.push(...networkPasses(id, net, cls, yard, shares ? { alreadyDug } : {}));
		if (shares) for (const cell of net.cells) claimed.add(cell.row * grid.cols + cell.col);
	};
	for (const run of plan.manifold.runs) take(MAINLINE_PASS_LABEL, run.net, MAINLINE_CLASS);
	for (const lateral of plan.laterals) take(lateral.stationId, lateral.net, LATERAL_CLASS);
	for (const net of plan.dripNets) take(net.zoneId, net, DRIP_CLASS);
	return passes;
}

// ---------------------------------------------------------------------------
// What they cost, and what they read like
// ---------------------------------------------------------------------------

/** What a pass's own trenched meters cost, before any short-pass premium. */
const trenchedCostM = (pass: Pass): number =>
	pass.digM * DIG_COST_PER_M + pass.sleeveM * SLEEVE_COST_PER_M;

/**
 * What a set of passes costs on top of the meters themselves, in
 * meters-equivalent of plain tubing-laying.
 *
 * Two terms and no more: {@link PASS_SETUP_COST} for every pass, and the extra
 * over and above the ordinary price that hand-digging a pass under
 * {@link MIN_MACHINE_PASS_M} costs — the meters are already charged once by
 * whoever priced the pipe, so what is added here is the difference
 * ({@link SHORT_PASS_FACTOR} − 1) and not the whole doubled figure.
 */
export function passCostM(
	passes: readonly Pass[],
	setupCost: number = PASS_SETUP_COST,
	shortFactor: number = SHORT_PASS_FACTOR
): number {
	let cost = setupCost * passes.length;
	for (const pass of passes) if (!pass.machinable) cost += (shortFactor - 1) * trenchedCostM(pass);
	return cost;
}

/** Every meter these passes cut, whichever way it goes in. */
export const passMetersM = (passes: readonly Pass[]): number =>
	passes.reduce((sum, pass) => sum + pass.lengthM, 0);

// ---------------------------------------------------------------------------
// Bearing families: how many directions the day is sighted in
// ---------------------------------------------------------------------------

/** One direction the day's cuts are sighted in, and how many of them ride it. */
export interface BearingFamily {
	/**
	 * The family's own bearing, degrees in **[0, 180)** — the lowest-bearing
	 * member of it, which is the first cut the sweep met.
	 */
	bearingDeg: number;
	/** How many passes are cut on it. */
	passes: number;
}

/** `deg` folded into [0, 180): a pull and its reverse are ONE family. */
const fold180 = (deg: number): number => {
	const d = ((deg % 180) + 180) % 180;
	return d === 180 ? 0 : d;
};

/**
 * The BEARING FAMILIES a set of passes is cut on — the directions somebody has
 * to sight, string and hold in their head on dig day.
 *
 * Each pass is read by its CHORD, source end to far end, which is the line the
 * operator strings before dropping the boom; a pass wanders off it by at most
 * {@link PASS_BEARING_TOLERANCE_DEG} by construction, so the chord is the whole
 * of what the cut is aimed at. The chord is folded mod 180 — a pull north and
 * the same pull south are one string line, exactly as `principalBearingDeg`
 * (grain.ts) folds a grain axis — and a pass whose ends coincide has no bearing
 * to read and is left out.
 *
 * **Only a MACHINABLE pass is aimed at anything.** A cut under
 * {@link MIN_MACHINE_PASS_M} is somebody kneeling with a spade (it is priced as
 * that, at {@link SHORT_PASS_FACTOR}), and nobody drives two pegs and pulls a
 * string for twenty centimeters of trench — they eyeball it and dig. Counting
 * those would be worse than pedantic: a run traced onto a raster ends in little
 * jogs of a fifth of a meter apiece, each on a bearing of its own, and a score
 * that charged a re-sight for every one of them would read a clean spine with
 * five square branches as thirteen directions and refuse to lay it. So the
 * short cuts are dropped here, and the day's bearings are the bearings a
 * machine is actually aimed along.
 *
 * Then: sort, then sweep. The folded bearings are sorted ascending and walked
 * once; a bearing joins the family in hand while it stays within
 * `toleranceDeg` of that family's FIRST member, and starts a new family
 * otherwise. Measuring against the first member rather than the last is the
 * same guard {@link splitPieces} puts on a pass — it stops a fan of cuts
 * creeping through ninety degrees ten at a time and calling itself one string
 * line — and it makes every family span no more than the tolerance, so any two
 * cuts in one family really are within it of each other.
 *
 * The wrap at 0/180 is closed at the end: 179° and 1° are two degrees apart on
 * the ground, so the last family and the first are merged where their union
 * still spans no more than the tolerance. Both halves keep their meaning
 * because the tolerance is far under 90 — no third family can reach round.
 *
 * Deterministic: the same passes give the same families in the same order,
 * every time.
 */
export function bearingFamilies(
	passes: readonly Pass[],
	toleranceDeg: number = PASS_BEARING_TOLERANCE_DEG
): BearingFamily[] {
	const bearings: number[] = [];
	for (const pass of passes) {
		if (!pass.machinable) continue;
		const from = pass.points[0];
		const to = pass.points[pass.points.length - 1];
		if (!from || !to || dist(from, to) <= EPS_M) continue;
		bearings.push(fold180(angleOfDeg(sub(to, from))));
	}
	if (bearings.length === 0) return [];
	bearings.sort((a, b) => a - b);

	const families: { first: number; last: number; passes: number }[] = [];
	for (const deg of bearings) {
		const open = families[families.length - 1];
		if (open && deg - open.first <= toleranceDeg + EPS_DEG) {
			open.last = deg;
			open.passes++;
		} else families.push({ first: deg, last: deg, passes: 1 });
	}

	// 179 and 1 are one string line. The two ends of the sorted sweep are the
	// only pair that can be, and they join only if the whole of what they would
	// become still fits inside the tolerance.
	const first = families[0];
	const last = families[families.length - 1];
	if (families.length > 1 && first.last + 180 - last.first <= toleranceDeg + EPS_DEG) {
		families.pop();
		first.first = last.first;
		first.passes += last.passes;
	}
	return families.map((family) => ({ bearingDeg: family.first, passes: family.passes }));
}

/**
 * What the DIRECTIONS a set of passes is cut in cost, in meters-equivalent of
 * plain tubing-laying: {@link BEARING_FAMILY_COST} for every family past the
 * first {@link FREE_BEARING_FAMILIES}.
 *
 * The free pair is the orthogonal one every yard gets for laying pipe in a
 * rectangle at all; what is charged is the third string line and the fourth,
 * which are the ones an installer counts on the way to the truck.
 */
export function bearingFamilyCostM(
	passes: readonly Pass[],
	familyCost: number = BEARING_FAMILY_COST,
	free: number = FREE_BEARING_FAMILIES,
	toleranceDeg: number = PASS_BEARING_TOLERANCE_DEG
): number {
	if (familyCost <= 0) return 0;
	return familyCost * Math.max(0, bearingFamilies(passes, toleranceDeg).length - free);
}

/** How many meters is `n` said out loud. */
const say = (m: number): string => `${m.toFixed(1)} m`;

/** Small counts said the way somebody would say them out loud. */
const COUNT_WORDS = [
	'no',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'ten'
];

/** How many is `n`, in words up to ten and in digits past it. */
const count = (n: number): string => COUNT_WORDS[n] ?? String(n);

/**
 * How many directions the day is sighted in, in plain words: `every cut on two
 * bearings`.
 *
 * "Bearings", not families — a family is what {@link bearingFamilies} calls
 * them and not what anybody says in a yard. It is the line a person reads to
 * know how many string lines they will pull before they are done.
 */
const bearingNote = (passes: readonly Pass[]): string => {
	const families = bearingFamilies(passes).length;
	if (families === 0) return '';
	return families === 1
		? ', every cut on one bearing'
		: `, every cut on ${count(families)} bearings`;
};

/**
 * The work session in the words a person with a trencher would use: `dig day:
 * 46.0 m in 5 trench runs, longest 18.0 m, every cut on two bearings`.
 *
 * "Trench runs", never "passes" — a pass is what this module calls them and
 * not what anybody says in a yard. When one of them is too short to machine
 * the line says so, because that is the part of the day somebody spends on
 * their knees.
 *
 * The bearings are the last thing said and they are said every time (T-026-04):
 * how many string lines the day needs is what somebody carries onto the ground
 * with them, and a plan cut on two of them is a different day from the same
 * meters cut on six.
 */
export function digDayNote(passes: readonly Pass[]): string {
	if (passes.length === 0) return 'dig day: no ground to open';
	let longest = 0;
	let byHand = 0;
	for (const pass of passes) {
		if (pass.lengthM > longest) longest = pass.lengthM;
		if (!pass.machinable) byHand++;
	}
	const runs = passes.length === 1 ? '1 trench run' : `${passes.length} trench runs`;
	const hand =
		byHand === 0
			? ''
			: `, ${byHand === 1 ? '1 of them' : `${byHand} of them`} too short to machine — dig ${byHand === 1 ? 'it' : 'them'} by hand`;
	return `dig day: ${say(passMetersM(passes))} in ${runs}, longest ${say(longest)}${bearingNote(passes)}${hand}`;
}

/** How many passes each network is dug in, in the order {@link digPasses} lists them. */
export function passesByNetwork(passes: readonly Pass[]): { id: string; passes: Pass[] }[] {
	const rows = new Map<string, Pass[]>();
	for (const pass of passes) {
		const own = rows.get(pass.id);
		if (own) own.push(pass);
		else rows.set(pass.id, [pass]);
	}
	return [...rows].map(([id, own]) => ({ id, passes: own }));
}

// ---------------------------------------------------------------------------
// One dig day per island
// ---------------------------------------------------------------------------

/** One island's trench work, and which island it is. */
export interface IslandPasses {
	/** `island-1`, `island-2` (islands.ts); a one-system yard comes back as `island-1`. */
	islandId: string;
	/** The passes cut on that patch, empty where nothing is dug there at all. */
	passes: Pass[];
}

/**
 * The trench work PER ISLAND, which on a concrete-partitioned lot is the only
 * honest way to count it.
 *
 * A whole-yard plan carries every island's pipe side by side, so asking
 * {@link digPasses} of it adds five patches of ditch into one imaginary dig
 * day — 40 meters in 17 runs, as if a machine were walked from the first to
 * the last without ever crossing a slab. It is not one day's work in one
 * place: it is five small ones, each with its own setup, and each on ground
 * the trencher has to be carried onto. Asked island by island it says that.
 *
 * A yard with one system comes back as one entry, so a caller need not know
 * which kind of yard it is holding. An island with no system — planting and no
 * water — has no passes, and no entry is invented for it.
 */
export function digPassesByIsland(plan: IrrigationPlan): IslandPasses[] {
	if (!plan.systems) return [{ islandId: 'island-1', passes: digPasses(plan) }];
	return plan.systems.map((system) => ({
		islandId: system.islandId,
		passes: system.plan ? digPasses(system.plan) : []
	}));
}

/**
 * Every island's dig day in one sentence each, prefixed by which patch it is
 * about. One island returns the plain line and no prefix — the same shape
 * `blastRadiusLines` (repair.ts) answers in, and for the same reason.
 */
export function digDayLines(plan: IrrigationPlan): string[] {
	const byIsland = digPassesByIsland(plan);
	if (byIsland.length === 1) return [digDayNote(byIsland[0].passes)];
	return byIsland.map(({ islandId, passes }) => `${islandId}: ${digDayNote(passes)}`);
}
