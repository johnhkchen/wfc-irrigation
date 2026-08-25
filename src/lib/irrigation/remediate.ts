/**
 * The remediation ladder: what a technician does about a run that fails its
 * hydraulic audit, instead of handing over a red row.
 *
 * Before this, a zone whose last head starved shipped anyway, with
 * `hydraulic-audit.ts` saying so in the plan. Nobody hands over a failing
 * plan. A person standing in the yard with the audit in hand does one of
 * three things, in this order, cheapest first, re-checking after each:
 *
 * 1. **Re-feed.** Bring the supply onto that ground somewhere else — the
 *    T-016-02 move (feed-choice.ts), asked again with the FAILING device's
 *    path weighed heavier, because this time the question is not "what helps
 *    the run" but "what saves that head". Costs one fitting.
 * 2. **Upsize.** Run a size coarser down the trunk spine — the path the water
 *    crosses on its way to the worst device (feed-point.ts `trunkSpine`).
 *    Friction goes as diameter^-4.866, so one class up the list in
 *    components.ts is a large cut for a small stretch of pipe, and the cells
 *    carry the class so `materialize` buys it and the audit walks it.
 * 3. **Split.** Cut the zone's valve in two at the run's HYDRAULIC midpoint —
 *    the cell where half the worst path's friction has been spent — so each
 *    half carries about half the flow over about half the length. That is a
 *    second valve, which is a second portal (the justification T-016-01
 *    reserved), and everything downstream of the station list — program
 *    packing, electrical, valve boxes — recomputes off it.
 *
 * If the ladder runs out, the zone ships UNWATERED with a note in plain
 * English naming the constraint and the fix the plan cannot make for itself.
 * That is the whole point: never a shipped network that fails the audit.
 *
 * This module decides; `plan.ts` is what re-routes and repeats. Rungs 1 and 2
 * hand back a network. Rung 3 hands back a CUT — the head ids each new valve
 * takes — because splitting a station moves a valve box, and a valve box moves
 * the mainline, and only the orchestrator holds those.
 *
 * Pure and framework-free TS: meters, y down, pressure kPa, no DOM, no
 * `Math.random` — the same failing run always climbs the same rungs.
 */
import type { DripCell, DripNetwork, Hydrozone, Vec2, Yard } from './types';
import type { PipeClass } from './components';
import { PIPE_CLASS_ORDER, coarserInDomain } from './components';
import type { HydraulicViolation } from './hydraulic-audit';
import { SPRAY_MIN_KPA, auditDrip, auditLateral, elevationHeadKPa } from './hydraulic-audit';
import type { NetworkFlows } from './feed-point';
import { pipePressure, trunkSpine, worstPathLossKPa } from './feed-point';
import { chooseFeedPoint } from './feed-choice';
import type { LateralNetwork } from './laterals';
import { LATERAL_PIPE_CLASS, materializeLaterals } from './laterals';
import { materialize } from './materialize';
import type { Profiler } from './profile';
import { NOOP_PROFILER } from './profile';
import type { DripInput } from './wfc';
import type { SupplyRouteOptions } from './steiner';

/** Which rung of the ladder a run is shipping off. */
export type Rung = 'as-laid' | 're-feed' | 'upsize' | 'split' | 'refused';

/** One rung tried, and whether it cleared the audit. */
export interface RemediationAttempt {
	rung: Rung;
	cleared: boolean;
	/** What was tried and what the audit said afterwards, in plain words. */
	note: string;
}

/** What the ladder did about one failing run. */
export interface Remediation {
	/** The station (a lateral) or zone (a drip network) this is about. */
	id: string;
	zoneId: string;
	/**
	 * Which lap of route-audit-remediate this was, counting from 0.
	 *
	 * It matters because rung 3 re-cuts a zone's valves and the station ids are
	 * renumbered west-to-east, so `${zoneId}-s2` in one pass and the next are
	 * two different valves. Only the LAST pass describes what shipped.
	 */
	pass: number;
	rung: Rung;
	/** The run that ships. Null where the ladder ran out: the zone goes unwatered. */
	net: DripNetwork | null;
	/**
	 * Rung 3 only: the groups of item ids this zone's valves must be re-cut
	 * into (stations.ts `StationSplits`). The orchestrator re-plans off it —
	 * nothing here has routed anything for it yet.
	 */
	splitInto?: string[][];
	/** Every rung tried, in order, whether it worked or not. */
	attempts: RemediationAttempt[];
	/** What a person should know, in plain words — the refusal note included. */
	notes: string[];
}

/**
 * The pipe one class coarser than this, or null at the top of the list.
 *
 * The RAW walk down `PIPE_CLASS_ORDER`, which crosses the regulator where the
 * list does. The ladder upsizes with `coarserInDomain` instead (components.ts):
 * a ½″ drip lateral has nowhere coarser to go without putting pressurized pipe
 * downstream of the kit. See pressure.ts.
 */
export function coarserClass(cls: PipeClass): PipeClass | null {
	const at = PIPE_CLASS_ORDER.indexOf(cls);
	if (at <= 0) return null;
	return PIPE_CLASS_ORDER[at - 1];
}

const round = (n: number): string => n.toFixed(0);

/** Row-major cell index of a point on a network's own grid. */
function cellAt(net: DripNetwork, at: Vec2): number {
	const { cols, rows, cellM, origin } = net.grid;
	const c = Math.min(cols - 1, Math.max(0, Math.floor((at[0] - origin[0]) / cellM)));
	const r = Math.min(rows - 1, Math.max(0, Math.floor((at[1] - origin[1]) / cellM)));
	return r * cols + c;
}

/**
 * The same network with `cells` re-laid one class coarser.
 *
 * The cells are the trunk spine, so every RUN they touch is wholly on the
 * spine — `materialize` builds a run from one fitting to the next, and the
 * spine only ever leaves a run at a fitting — which is what lets a per-cell
 * class turn into whole segments of coarser pipe on the parts list.
 */
export function upsizeCells(
	net: DripNetwork,
	cells: ReadonlySet<number>,
	cls: PipeClass
): DripNetwork {
	const { cols } = net.grid;
	return {
		...net,
		cells: net.cells.map((cell): DripCell =>
			cells.has(cell.row * cols + cell.col) ? { ...cell, pipeClass: cls } : cell
		),
		notes: [...net.notes]
	};
}

/**
 * Where to cut a run in two: a cell on the trunk spine, and everything hanging
 * below it.
 *
 * The cut wanted is the HYDRAULIC midpoint — the cell by which half the
 * friction the worst device pays has already been spent — because friction is
 * what the split is being asked to halve. On a run whose far end is long and
 * thirsty that sits much nearer the valve than the geometric middle, which is
 * the whole point.
 *
 * `usable` is what keeps it from being a cut that changes nothing. Half a run's
 * friction is often spent on the approach, before the pipe reaches the first
 * head at all, and cutting there would put every head on one valve and none on
 * the other. So every cell of the spine is a candidate, the ones that leave
 * both sides with something on them are kept, and the nearest to the halfway
 * mark of those wins. Ties go to the shallower cell, which is the one that
 * leaves less pipe on the far valve.
 */
export function hydraulicMidpoint(
	net: DripNetwork,
	flows: NetworkFlows,
	usable: (below: ReadonlySet<number>) => boolean = () => true
): { mid: number; below: Set<number> } | null {
	const spine = trunkSpine(net, flows);
	if (spine.length < 2) return null;
	const walk = pipePressure(net, flows);
	const worst = walk.lossKPa.get(spine[spine.length - 1]) ?? 0;
	if (!(worst > 0)) return null;

	/** Everything the water reaches only by passing through `mid`. */
	const belowOf = (mid: number): Set<number> => {
		const below = new Set<number>([mid]);
		for (const i of walk.lossKPa.keys()) {
			let at: number | undefined = i;
			while (at !== undefined && at !== mid) at = walk.parentOf.get(at);
			if (at === mid) below.add(i);
		}
		return below;
	};

	let best: { mid: number; below: Set<number>; off: number } | null = null;
	for (const i of spine) {
		if (i === spine[0]) continue; // the source itself is not a cut
		const below = belowOf(i);
		if (!usable(below)) continue;
		const off = Math.abs((walk.lossKPa.get(i) ?? 0) - worst / 2);
		if (best === null || off < best.off - 1e-9) best = { mid: i, below, off };
	}
	return best ? { mid: best.mid, below: best.below } : null;
}

// ---------------------------------------------------------------------------
// Sprinkler laterals
// ---------------------------------------------------------------------------

/** What the ladder needs to climb one station's run. */
export interface LateralLadderOptions {
	/** The solver input the run was laid from — the gate and the rail included. */
	input: DripInput;
	/** Pressure at the valve, kPa. */
	inletKPa: number;
	/** Passed to {@link chooseFeedPoint} for every re-routed candidate. */
	route?: SupplyRouteOptions;
	/**
	 * Whether rung 3 is still open. The orchestrator closes it once it has run
	 * out of passes, so a yard that cannot be fixed refuses instead of splitting
	 * forever.
	 */
	canSplit: boolean;
	/** Which lap of route-audit-remediate this is, for the record. */
	pass?: number;
	/**
	 * Where the time goes (profile.ts). Every rung the ladder climbs gets its
	 * own span, and so do the parts and the audit underneath them. Default:
	 * measures nothing.
	 */
	profiler?: Profiler;
}

/** The audit's complaints about one candidate run for this station. */
function lateralViolations(
	lateral: LateralNetwork,
	net: DripNetwork,
	yard: Yard,
	inletKPa: number,
	profiler: Profiler
): { violations: HydraulicViolation[]; failing: Set<number> } {
	const endParts = profiler.start('materialize the parts');
	const system = materializeLaterals({ ...lateral, net }, yard, profiler);
	endParts();
	const endAudit = profiler.start('hydraulic audit');
	const audit = auditLateral(system, yard, inletKPa);
	endAudit();
	const failing = new Set<number>();
	for (const v of audit.violations) {
		if (!v.nodeId) continue;
		const device = system.devices.find((d) => d.id === v.nodeId);
		if (device) failing.add(cellAt(net, device.at));
	}
	return { violations: audit.violations, failing };
}

/**
 * Climb the ladder for one sprinkler station.
 *
 * The run handed in is the one already laid and already fed where T-016-02 put
 * it. A run that passes its audit comes straight back as `as-laid` and nothing
 * is spent on it.
 */
export function remediateLateral(
	lateral: LateralNetwork,
	yard: Yard,
	opts: LateralLadderOptions
): Remediation {
	const base: Remediation = {
		id: lateral.stationId,
		zoneId: lateral.zoneId,
		pass: opts.pass ?? 0,
		rung: 'as-laid',
		net: lateral.net,
		attempts: [],
		notes: []
	};
	if (!lateral.net) return base;

	const profiler = opts.profiler ?? NOOP_PROFILER;
	const flows: NetworkFlows = { cls: LATERAL_PIPE_CLASS };
	const check = (net: DripNetwork): { violations: HydraulicViolation[]; failing: Set<number> } =>
		lateralViolations(lateral, net, yard, opts.inletKPa, profiler);

	const first = check(lateral.net);
	if (first.violations.length === 0) return base;
	base.notes.push(
		`Valve ${lateral.stationId} fails its pressure check as laid: ` +
			`${first.violations.map((v) => v.message).join(' ')}`
	);

	// Before spending a rung: is there a rung that could possibly work? Every
	// one of them takes friction OUT of the run, and friction is already the
	// only thing between the valve and the head. A head that would still starve
	// with no pipe in the way at all is a head no layout reaches, so say so now
	// rather than cutting the zone into pieces that all fail the same way.
	const dry = dryPressureKPa(lateral, lateral.net, yard, opts.inletKPa);
	if (dry !== null && dry < SPRAY_MIN_KPA) {
		const note =
			`Valve ${lateral.stationId} on ${lateral.zoneId} ships unwatered. Even with no pipe in ` +
			`the way at all its far sprinkler would see ${round(dry)} kPa, and a spray head needs ` +
			`${SPRAY_MIN_KPA} kPa to throw as far as this layout assumes — so no run, no fitting ` +
			`and no extra valve can fix it. This zone needs more pressure at the tap than the ` +
			`house is giving it: a booster pump, or a larger service line from the meter.`;
		base.notes.push(note);
		base.attempts.push({ rung: 'refused', cleared: false, note });
		return { ...base, rung: 'refused', net: null, attempts: base.attempts };
	}

	// --- Rung 1: re-feed, with the starving head's path weighed heavier -----
	const endRefeed = profiler.start('rung: re-feed');
	const refed = chooseFeedPoint(opts.input, lateral.net, {
		pressure: { cls: LATERAL_PIPE_CLASS, inletKPa: opts.inletKPa },
		...(opts.route ? { route: opts.route } : {}),
		focus: first.failing,
		allowCostlier: true
	});
	if (refed.moved) {
		const after = check(refed.net);
		base.attempts.push({
			rung: 're-feed',
			cleared: after.violations.length === 0,
			note:
				`re-fed: the worst path now loses ${round(refed.worstLossKPa.after)} kPa where it ` +
				`lost ${round(refed.worstLossKPa.before)} — ` +
				(after.violations.length === 0 ? 'that clears the check' : 'still short')
		});
		if (after.violations.length === 0) {
			endRefeed();
			refed.net.notes.push(...base.notes, base.attempts[0].note);
			return { ...base, rung: 're-feed', net: refed.net, attempts: base.attempts };
		}
	} else {
		base.attempts.push({
			rung: 're-feed',
			cleared: false,
			note: 'nowhere better to bring the supply onto this ground'
		});
	}
	endRefeed();

	// --- Rung 2: a size coarser down the trunk spine ------------------------
	const endUpsize = profiler.start('rung: upsize');
	const standing = refed.moved ? refed.net : lateral.net;
	const coarser = coarserInDomain(LATERAL_PIPE_CLASS);
	if (coarser) {
		const spine = new Set(trunkSpine(standing, flows));
		const fatter = upsizeCells(standing, spine, coarser);
		const after = check(fatter);
		base.attempts.push({
			rung: 'upsize',
			cleared: after.violations.length === 0,
			note:
				`upsized: ${spine.size} cells of trunk spine run in ${coarser} instead of ` +
				`${LATERAL_PIPE_CLASS} — ` +
				(after.violations.length === 0 ? 'that clears the check' : 'still short')
		});
		if (after.violations.length === 0) {
			endUpsize();
			fatter.notes.push(...base.notes, ...base.attempts.map((a) => a.note));
			return { ...base, rung: 'upsize', net: fatter, attempts: base.attempts };
		}
	} else {
		base.attempts.push({
			rung: 'upsize',
			cleared: false,
			note: `${LATERAL_PIPE_CLASS} is already the coarsest pipe this plan lays`
		});
	}
	endUpsize();

	// --- Rung 3: split the valve at the run's hydraulic midpoint ------------
	const endSplit = profiler.start('rung: split the valve');
	const cut = opts.canSplit ? splitHeads(lateral, standing, flows) : null;
	if (!cut)
		base.attempts.push({
			rung: 'split',
			cleared: false,
			note: opts.canSplit
				? `there is no cut of ${lateral.stationId} that puts sprinklers on both valves`
				: `${lateral.stationId} has already been cut as far as this plan will cut a zone`
		});
	if (cut) {
		base.attempts.push({
			rung: 'split',
			cleared: false,
			note:
				`split: ${lateral.stationId} is cut in two at the middle of its own pressure loss, ` +
				`${cut[0].length} sprinklers on one valve and ${cut[1].length} on the other`
		});
		endSplit();
		return { ...base, rung: 'split', splitInto: cut, attempts: base.attempts };
	}
	endSplit();

	// --- Out of rungs: refuse, and say what the yard actually needs ---------
	const note = refusalNote(lateral, standing, flows, opts.inletKPa, base.attempts);
	base.notes.push(note);
	base.attempts.push({ rung: 'refused', cleared: false, note });
	return { ...base, rung: 'refused', net: null, attempts: base.attempts };
}

/**
 * What the run's worst head would see with NO friction at all — the valve's own
 * pressure, plus whatever the hill between them gives or takes.
 *
 * Null for a run with no heads to ask about.
 */
function dryPressureKPa(
	lateral: LateralNetwork,
	net: DripNetwork,
	yard: Yard,
	inletKPa: number
): number | null {
	const { cellM, origin } = net.grid;
	const at = (col: number, row: number): Vec2 => [
		origin[0] + (col + 0.5) * cellM,
		origin[1] + (row + 0.5) * cellM
	];
	const valve = at(net.source.col, net.source.row);
	let worst: number | null = null;
	for (const head of lateral.heads) {
		const kPa = inletKPa + elevationHeadKPa(yard, valve, at(head.col, head.row));
		if (worst === null || kPa < worst) worst = kPa;
	}
	return worst;
}

/**
 * The head ids on each side of the run's hydraulic midpoint: everything fed
 * through the midpoint on one valve, everything nearer the old one on the
 * other.
 *
 * Null where there is nothing to cut — one head, or a run whose whole load
 * hangs below the midpoint, which no split would relieve.
 */
function splitHeads(
	lateral: LateralNetwork,
	net: DripNetwork,
	flows: NetworkFlows
): string[][] | null {
	if (lateral.heads.length < 2) return null;
	const { cols } = net.grid;
	const sides = (below: ReadonlySet<number>): { near: string[]; far: string[] } => {
		const near: string[] = [];
		const far: string[] = [];
		for (const head of lateral.heads)
			(below.has(head.row * cols + head.col) ? far : near).push(head.headId);
		return { near, far };
	};
	const point = hydraulicMidpoint(net, flows, (below) => {
		const { near, far } = sides(below);
		return near.length > 0 && far.length > 0;
	});
	if (!point) return null;
	const { near, far } = sides(point.below);
	return [near, far];
}

/** Why this zone cannot be watered, and what would take to water it. */
function refusalNote(
	lateral: LateralNetwork,
	net: DripNetwork,
	flows: NetworkFlows,
	inletKPa: number,
	attempts: readonly RemediationAttempt[]
): string {
	const runM = net.tautM ?? net.tubingM;
	const lossKPa = worstPathLossKPa(net, flows);
	const tried: string[] = [];
	if (attempts.some((a) => a.rung === 're-feed')) tried.push('moving where the pipe comes in');
	if (attempts.some((a) => a.rung === 'upsize')) tried.push('running a size coarser');
	if (attempts.some((a) => a.rung === 'split')) tried.push('splitting the valve in two');
	const said =
		tried.length === 0
			? 'There was nothing left to try'
			: tried.length === 1
				? `${tried[0][0].toUpperCase()}${tried[0].slice(1)} was tried and it was not enough`
				: `${tried.slice(0, -1).join(', ')} and ${tried[tried.length - 1]} were all tried, ` +
					`and none of them was enough`;
	return (
		`Valve ${lateral.stationId} on ${lateral.zoneId} ships unwatered. Its run is ` +
		`${runM.toFixed(0)} m long and turns on ${lateral.heads.length} sprinklers at once; ` +
		`19 mm pipe loses ${round(lossKPa)} kPa getting to the far end of that, and the last ` +
		`sprinkler needs ${SPRAY_MIN_KPA} kPa off a ${round(inletKPa)} kPa valve to throw as far ` +
		`as this layout assumes. ${said}. This zone needs a second supply line run to it from ` +
		`the tap — that is a change to the house's plumbing, and it is not something the plan ` +
		`can make for itself.`
	);
}

// ---------------------------------------------------------------------------
// Drip networks
// ---------------------------------------------------------------------------

/** What the ladder needs to climb one drip zone's run. */
export interface DripLadderOptions {
	/** The solver input the network was laid from. */
	input: DripInput;
	/** What the zone's kit is fed at, kPa. */
	staticKPa: number;
	/** What the run is made of. */
	cls: PipeClass;
	/** Passed to {@link chooseFeedPoint} for every re-routed candidate. */
	route?: SupplyRouteOptions;
	/** Where the time goes (profile.ts). Default: measures nothing. */
	profiler?: Profiler;
}

/**
 * Climb the ladder for one drip zone: re-feed, then upsize, then refuse.
 *
 * There is no third rung here. A drip zone's valves are cut out of ONE
 * network — every station on it shares the same pipe from the same source —
 * so splitting the valve changes when the water runs and never how far it has
 * to travel. Where the pipe itself is the problem, the honest answers are the
 * two above it and then the refusal.
 */
export function remediateDrip(
	net: DripNetwork,
	zone: Hydrozone,
	yard: Yard,
	opts: DripLadderOptions
): Remediation {
	const base: Remediation = {
		id: zone.id,
		zoneId: zone.id,
		pass: 0,
		rung: 'as-laid',
		net,
		attempts: [],
		notes: []
	};
	const profiler = opts.profiler ?? NOOP_PROFILER;
	const flows: NetworkFlows = { cls: opts.cls };
	const check = (candidate: DripNetwork): HydraulicViolation[] => {
		const endParts = profiler.start('materialize the parts');
		const system = materialize(candidate, zone, yard, undefined, { profiler });
		endParts();
		const endAudit = profiler.start('hydraulic audit');
		const violations = auditDrip(system, yard, opts.staticKPa).violations;
		endAudit();
		return violations;
	};

	const first = check(net);
	if (first.length === 0) return base;
	base.notes.push(
		`${zone.id} fails its pressure check as laid: ${first.map((v) => v.message).join(' ')}`
	);

	const failing = new Set<number>();
	{
		const system = materialize(net, zone, yard, undefined, { profiler });
		for (const v of first) {
			if (!v.nodeId) continue;
			const device = system.devices.find((d) => d.id === v.nodeId);
			if (device) failing.add(cellAt(net, device.at));
		}
	}

	// --- Rung 1: re-feed ----------------------------------------------------
	const endRefeed = profiler.start('rung: re-feed');
	const refed = chooseFeedPoint(opts.input, net, {
		pressure: { cls: opts.cls, inletKPa: opts.staticKPa },
		...(opts.route ? { route: opts.route } : {}),
		focus: failing,
		allowCostlier: true
	});
	if (refed.moved) {
		const after = check(refed.net);
		base.attempts.push({
			rung: 're-feed',
			cleared: after.length === 0,
			note:
				`re-fed: the worst path now loses ${round(refed.worstLossKPa.after)} kPa where it ` +
				`lost ${round(refed.worstLossKPa.before)} — ` +
				(after.length === 0 ? 'that clears the check' : 'still short')
		});
		if (after.length === 0) {
			endRefeed();
			refed.net.notes.push(...base.notes, base.attempts[0].note);
			return { ...base, rung: 're-feed', net: refed.net, attempts: base.attempts };
		}
	} else {
		base.attempts.push({
			rung: 're-feed',
			cleared: false,
			note: 'nowhere better to bring the supply onto this ground'
		});
	}
	endRefeed();

	// --- Rung 2: a size coarser down the trunk spine ------------------------
	const endUpsize = profiler.start('rung: upsize');
	const standing = refed.moved ? refed.net : net;
	const coarser = coarserInDomain(opts.cls);
	if (coarser) {
		const spine = new Set(trunkSpine(standing, flows));
		const fatter = upsizeCells(standing, spine, coarser);
		const after = check(fatter);
		base.attempts.push({
			rung: 'upsize',
			cleared: after.length === 0,
			note:
				`upsized: ${spine.size} cells of trunk spine run in ${coarser} instead of ` +
				`${opts.cls} — ` +
				(after.length === 0 ? 'that clears the check' : 'still short')
		});
		if (after.length === 0) {
			endUpsize();
			fatter.notes.push(...base.notes, ...base.attempts.map((a) => a.note));
			return { ...base, rung: 'upsize', net: fatter, attempts: base.attempts };
		}
	} else {
		base.attempts.push({
			rung: 'upsize',
			cleared: false,
			note:
				`${opts.cls} is already the coarsest pipe on its side of the regulator — a size up ` +
				`would put pressurized pipe below the kit, which is a second step-down with nothing at it`
		});
	}
	endUpsize();

	// --- Out of rungs -------------------------------------------------------
	const runM = standing.tautM ?? standing.tubingM;
	const note =
		`${zone.id} ships unwatered. Its dripline runs ${runM.toFixed(0)} m off one feed and ` +
		`loses ${round(worstPathLossKPa(standing, flows))} kPa doing it, which leaves the far ` +
		`emitters under the pressure they need to put water out at their rated rate. Moving ` +
		`where the pipe comes in and running a size coarser were both tried and neither was ` +
		`enough. This zone needs its own supply line from the tap, or to be planted as two ` +
		`zones on two valves — neither is something the plan can decide for itself.`;
	base.notes.push(note);
	base.attempts.push({ rung: 'refused', cleared: false, note });
	return { ...base, rung: 'refused', net: null, attempts: base.attempts };
}
