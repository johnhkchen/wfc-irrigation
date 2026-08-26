/**
 * Where the repairs are going to be, and what that makes a meter of pipe worth.
 *
 * Ask anybody who fixes irrigation for a living where they end up digging and
 * the answer is not spread evenly over the yard. It is at the trees. Roots
 * thicken against a buried line until the line splits; a limb or a whole trunk
 * comes down and lands near where it stood, and whatever was under it comes up
 * with the rootplate. So the ground around a trunk is not ordinary ground to
 * bury pressurized pipe in, and a router that prices it as though it were is
 * quietly choosing the plan that fails first.
 *
 * This module is that price, and nothing more:
 *
 * - **The risk disk.** Every tree in the yard — a `tree-well` plot, which is
 *   how this planner says "a tree stands here" — projects a disk of
 *   {@link TREE_RISK_RADIUS_FACTOR} times its own well/canopy radius. Two, because that
 *   covers both things at once: the root plate of a mature tree runs to about
 *   the spread of what is above it, and a stem that falls lands inside about
 *   its own height of where it stood, most of which is nearer than that.
 *
 * - **The multiplier.** A meter of PRESSURIZED pipe inside a disk is priced at
 *   {@link RISK_COST_FACTOR} times what it would cost anywhere else. It is a
 *   preference, not a rule: the mainline goes round when going round is cheap
 *   and it pays the 60% knowingly when it is not, and either way the choice
 *   lands in the run's notes.
 *
 * - **Why drip is exempt.** Dripline is not buried. It is unrolled on the bed,
 *   stapled, and mulched over — {@link SURFACE_COST_PER_M} in laying.ts is
 *   0.3 of a plain meter for exactly that reason. A root does not crush what
 *   is lying on top of the ground, and when a branch does come down on a
 *   dripline you cut the split out and push in a coupling, standing up, in
 *   about a minute. There is no trench to reopen, so there is no repair to
 *   price, so charging drip tubing for running under a tree would be inventing
 *   a cost nobody pays. Pressure domain is what decides it (components.ts
 *   `pressureDomain`), which is the same line laying.ts already draws between
 *   "always dug" and "may lie on grade".
 *
 * Units follow types.ts: meters, plan-local, y DOWN. Pure and framework-free —
 * no DOM, no `Math.random`; one yard always projects the same disks in the
 * same order.
 */
import type { PipeClass } from './components';
import { pressureDomainOf } from './components';
import { dist, distToSegment } from './geometry';
import { networkPolylines } from './taut';
import type { DripNetwork, GridSpec, Plot, Vec2, Yard } from './types';

/**
 * How far a tree's trouble reaches, as a multiple of its own radius: **2**.
 *
 * The root plate and the likely fall-impact zone, which is one number because
 * they are about the same number. A tree's structural roots run out to roughly
 * the width of its canopy and the big ones — the ones that lift a pipe or
 * split it — are inside that. A stem that comes down lands within its height,
 * but it does not land evenly: it pivots about the trunk, so the mass of what
 * arrives, plus the plate that heaves up behind it, is concentrated in the
 * first couple of radii. Past two the risk is real but it is no longer worth
 * paying to avoid, and a bigger number would push the mainline off the
 * property.
 */
export const TREE_RISK_RADIUS_FACTOR = 2;

/**
 * What a meter of pressurized pipe inside a risk disk costs, as a multiple of
 * what the same meter costs on ordinary ground: **1.6**.
 *
 * Not a guess at how likely the break is — it is what the break costs when it
 * comes. Reopening a trench through a root mat is not the trench you dug the
 * first time: the roots are in the way of the spade, they cannot simply be cut
 * through without answering to the tree, and the pipe has to be found before
 * any of that starts. Call that a bit over half a trench again, and 1.6 is
 * that, rounded to a number a person can hold.
 *
 * It is deliberately well under 3 ({@link DIG_COST_PER_M} in laying.ts, what a
 * trenched meter costs against a surface one). At 1.6 a detour buys its way in
 * whenever it is short — a meter and a half round a trunk to save four meters
 * under it — and loses when the only way past a tree is under it, which is the
 * honest answer on a narrow side yard. Pragmatism has to stay cheap: a factor
 * big enough to always win is a factor that spends the whole plan avoiding a
 * repair that might never happen.
 */
export const RISK_COST_FACTOR = 1.6;

/**
 * How finely a run is read against the risk disks, meters: **0.1**.
 *
 * A fifth of {@link LAYING_CELL_M} and well under the smallest disk in any
 * yard here (a 0.7 m tree well projects a 1.4 m disk), so a leg clipping the
 * edge of one is billed for about the centimeters it really clips rather than
 * for all or nothing.
 */
export const RISK_SAMPLE_M = 0.1;

/** One tree's worth of ground where a repair is likely. */
export interface RiskDisk {
	/** The trunk, plan meters. */
	at: Vec2;
	/** {@link TREE_RISK_RADIUS_FACTOR} times the tree's own radius, meters. */
	radiusM: number;
	/** The tree's own radius — the well, or half the canopy of a planted tree. */
	treeRadiusM: number;
	/** What to call it in a note a person reads: "the maple (front)". */
	name: string;
	/** The plot it belongs to, so a reader can find it on the plan. */
	plotId: string;
}

/** A ring's middle and the furthest its own vertices stand from it. */
function ringDisk(plot: Plot): { at: Vec2; radiusM: number } {
	let x = 0;
	let y = 0;
	for (const [vx, vy] of plot.ring) {
		x += vx;
		y += vy;
	}
	const at: Vec2 = [x / plot.ring.length, y / plot.ring.length];
	let radiusM = 0;
	for (const v of plot.ring) radiusM = Math.max(radiusM, dist(at, v));
	return { at, radiusM };
}

/**
 * Every tree in a yard as the ground it puts at risk.
 *
 * A tree is a `tree-well` PLOT: the basin cut round a trunk, which in this
 * planner is drawn at the tree's own spread — so the ring's own radius IS the
 * well/canopy radius the risk disk is built on, and the disk is that radius
 * times {@link TREE_RISK_RADIUS_FACTOR}.
 *
 * A `tree` in a bed's `plants` list is deliberately NOT one. A plant is a
 * point with no ring, so the only radius available for it is half its nursery
 * spacing (`PLANT_SPACING_M.tree`, catalog.ts) — and that number is what a
 * planting layer lays a row of young trees out on, not what any particular
 * specimen has grown to. Reading it as a canopy would project a nine-meter
 * disk off a sapling somebody has not planted yet and price half a yard's
 * mainline against it, which is a confident number resting on nothing. A yard
 * that wants a planted tree's risk read draws it a well, which is what a well
 * is for.
 *
 * In yard order, so one yard always projects the same list.
 */
export function treeRiskDisks(yard: Yard): RiskDisk[] {
	const cached = DISK_CACHE.get(yard);
	if (cached) return cached;
	const out: RiskDisk[] = [];
	for (const plot of yard.plots) {
		if (plot.kind !== 'tree-well') continue;
		const { at, radiusM } = ringDisk(plot);
		if (!(radiusM > 0)) continue;
		out.push({
			at,
			radiusM: radiusM * TREE_RISK_RADIUS_FACTOR,
			treeRadiusM: radiusM,
			name: plot.name.toLowerCase(),
			plotId: plot.id
		});
	}
	DISK_CACHE.set(yard, out);
	return out;
}

/** One list of disks per yard — this is read per piece of pipe, so it is cut once. */
const DISK_CACHE = new WeakMap<Yard, RiskDisk[]>();

/**
 * The same disks rasterized onto a routing grid: 1 where the cell's own center
 * stands inside one, 0 everywhere else, row-major (`r * cols + c`).
 *
 * The free-space router reads the disks as the circles they are; the grid
 * router walks cells and has to be told cell by cell. Both are reading one
 * list of disks, so the two halves of a route cannot disagree about which
 * ground is under a tree.
 */
export function riskCellMask(grid: GridSpec, disks: readonly RiskDisk[]): Uint8Array {
	const mask = new Uint8Array(grid.cols * grid.rows);
	if (disks.length === 0) return mask;
	for (let r = 0; r < grid.rows; r++) {
		for (let c = 0; c < grid.cols; c++) {
			const at: Vec2 = [
				grid.origin[0] + (c + 0.5) * grid.cellM,
				grid.origin[1] + (r + 0.5) * grid.cellM
			];
			if (insideRisk(disks, at)) mask[r * grid.cols + c] = 1;
		}
	}
	return mask;
}

/**
 * Everything ONE RUN needs to know about the trees it is laid among: what a
 * meter under one costs it, the disks themselves for the free-space router,
 * and those disks rasterized onto its own grid for the cell router.
 *
 * Cut once per yard and grid and handed out, because both routers ask for it
 * on every leg of every run.
 */
export interface RunRisk {
	/** What a meter inside a disk costs, as a multiple. 1 is risk-blind. */
	factor: number;
	/** The trees themselves. */
	disks: RiskDisk[];
	/** {@link riskCellMask} over the run's own routing grid. */
	cells: Uint8Array;
}

/** One run's worth of tree risk, remembered per yard, grid and factor. */
export function riskFor(yard: Yard, grid: GridSpec, factor: number = RISK_COST_FACTOR): RunRisk {
	let byKey = RUN_CACHE.get(yard);
	if (!byKey) {
		byKey = new Map();
		RUN_CACHE.set(yard, byKey);
	}
	const key = `${grid.origin[0]},${grid.origin[1]},${grid.cellM},${grid.cols},${grid.rows}|${factor}`;
	const seen = byKey.get(key);
	if (seen) return seen;
	const disks = factor > 1 ? treeRiskDisks(yard) : [];
	// A yard with no trees has no risk to price, and saying so as factor 1 is
	// what lets every consumer take its own risk-blind fast path — including
	// the free-space cache, which then hands this run the space it already cut
	// for everything else rather than cutting a second identical one.
	const cut: RunRisk =
		disks.length === 0
			? { factor: 1, disks, cells: riskCellMask(grid, disks) }
			: { factor, disks, cells: riskCellMask(grid, disks) };
	byKey.set(key, cut);
	return cut;
}

const RUN_CACHE = new WeakMap<Yard, Map<string, RunRisk>>();

/** Is this point inside any tree's risk disk? */
export function insideRisk(disks: readonly RiskDisk[], p: Vec2): boolean {
	for (const disk of disks) if (dist(p, disk.at) <= disk.radiusM) return true;
	return false;
}

/** The disk this point is deepest inside, or null where it is in none. */
export function riskDiskAt(disks: readonly RiskDisk[], p: Vec2): RiskDisk | null {
	let worst: RiskDisk | null = null;
	let deepest = 0;
	for (const disk of disks) {
		const into = disk.radiusM - dist(p, disk.at);
		if (into >= 0 && (worst === null || into > deepest)) {
			worst = disk;
			deepest = into;
		}
	}
	return worst;
}

/**
 * Does this pipe class pay the risk multiplier at all?
 *
 * Pressurized pipe does; low-pressure drip does not, and the module comment
 * says why at length. One question, asked in one place, so the router and the
 * parts list can never answer it differently.
 */
export function paysRisk(cls: PipeClass): boolean {
	return pressureDomainOf(cls) === 'pressurized';
}

/**
 * How many of a straight leg's meters lie inside a risk disk.
 *
 * Sampled at {@link RISK_SAMPLE_M} on piece midpoints, exactly the way
 * `layingMeters` reads a run against the ground it crosses — so a leg that
 * clips a disk is billed for the clip.
 */
export function legRiskM(disks: readonly RiskDisk[], a: Vec2, b: Vec2): number {
	if (disks.length === 0) return 0;
	const spanM = dist(a, b);
	if (!(spanM > 0)) return 0; // a point lays no meters, whatever it stands on
	// Almost every leg in a yard passes no tree at all, and this is asked once
	// per leg of every candidate route: throw those out on the segment's own
	// distance to each trunk before sampling a single point.
	const near = disks.filter((disk) => distToSegment(disk.at, a, b) <= disk.radiusM);
	if (near.length === 0) return 0;
	const pieces = Math.max(1, Math.ceil(spanM / RISK_SAMPLE_M));
	const pieceM = spanM / pieces;
	let inside = 0;
	for (let i = 0; i < pieces; i++) {
		const t = (i + 0.5) / pieces;
		if (insideRisk(near, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) inside += pieceM;
	}
	return inside;
}

/** The same, along a polyline. */
export function polylineRiskM(line: readonly Vec2[], disks: readonly RiskDisk[]): number {
	let inside = 0;
	for (let i = 1; i < line.length; i++) inside += legRiskM(disks, line[i - 1], line[i]);
	return inside;
}

/**
 * How many of a whole network's real meters lie inside a risk disk — its taut
 * polylines (taut.ts) read against the trees, which is the same walk the parts
 * list and the installer's score price.
 */
export function networkRiskM(net: DripNetwork, disks: readonly RiskDisk[]): number {
	if (disks.length === 0) return 0;
	let inside = 0;
	for (const line of networkPolylines(net)) inside += polylineRiskM(line, disks);
	return inside;
}

/**
 * The tree a network has most of its meters under, or null where it runs clear
 * of every one. Ties fall to the earlier disk, which is yard order, so a note
 * never depends on how the network was walked.
 */
export function worstRiskDisk(net: DripNetwork, disks: readonly RiskDisk[]): RiskDisk | null {
	let worst: RiskDisk | null = null;
	let worstM = 0;
	for (const disk of disks) {
		let inside = 0;
		for (const line of networkPolylines(net)) inside += polylineRiskM(line, [disk]);
		if (inside > worstM + 1e-9) {
			worst = disk;
			worstM = inside;
		}
	}
	return worst;
}

/**
 * What running `riskM` meters through risk disks costs ON TOP of what those
 * meters cost anywhere else, at a given factor.
 *
 * Zero at factor 1, which is what a run that does not pay the multiplier — all
 * of drip — is priced at, and what every control run in a test asks for.
 */
export function riskExtraM(riskM: number, factor: number): number {
	return riskM * Math.max(0, factor - 1);
}

/**
 * The same run with the trees taken out of its price list — the risk-blind
 * control.
 *
 * A test that routes ONE input under two price lists (turn cost against no
 * turn cost, installer prices against surveyor prices) has to strip this one
 * from both arms, exactly as it strips the portal gate with `withoutGate`
 * (portals.ts): a second price in the same fan-out moves both arms, and then
 * the two are no longer answering the question the file is asking.
 */
export function withoutRisk<T extends { risk?: RunRisk }>(input: T): T {
	const out = { ...input };
	delete out.risk;
	return out;
}

/** How many meters this reads as, for a note a person reads. */
const say = (m: number): string => `${m.toFixed(1)} m`;

/**
 * What a run has to say about the trees it passes, in installer words.
 *
 * Both outcomes are worth a sentence, which is the point: a run that went
 * round says what the detour cost, and a run that went under says how much of
 * it is under a tree and what that will mean the day it splits.
 */
export function riskNote(opts: {
	/** What the run is called in the notes — "the mainline", a station id. */
	what: string;
	/** Meters of it inside a risk disk as it ships. */
	riskM: number;
	/** Meters of it inside a risk disk had nothing been paid to avoid them. */
	controlRiskM: number;
	/** What it lays as it ships, meters. */
	laidM: number;
	/** What the control laid, meters. */
	controlLaidM: number;
	/** The tree it has most to do with, where there is one. */
	disk?: RiskDisk | null;
}): string {
	const { what, riskM, controlRiskM, laidM, controlLaidM, disk } = opts;
	const savedM = controlRiskM - riskM;
	const spentM = laidM - controlLaidM;
	if (savedM > RISK_SAMPLE_M) {
		const round = disk ? ` round ${disk.name}` : '';
		return (
			`tree risk: ${what} goes${round} rather than under — ${say(savedM)} less pipe inside a ` +
			`tree's risk disk for ${say(Math.max(0, spentM))} more trench (${say(riskM)} of its ` +
			`${say(laidM)} is still under a tree)`
		);
	}
	if (riskM > RISK_SAMPLE_M) {
		const under = disk ? ` under ${disk.name}` : '';
		return (
			`tree risk: ${say(riskM)} of ${what}'s ${say(laidM)} runs${under} inside a tree's risk ` +
			`disk, and it is priced at ${RISK_COST_FACTOR}× knowingly — there is no way past that ` +
			`tree worth the detour, so that is where the roots will find it`
		);
	}
	return `tree risk: none of ${what}'s ${say(laidM)} runs inside a tree's risk disk`;
}
