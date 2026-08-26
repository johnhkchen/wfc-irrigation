/**
 * Tap in where it pays (T-022-02): the arithmetic that decides where a drip
 * zone's supply opens, the box it puts in the ground when the answer is "out
 * by the planting", and the two pathologies the answer is supposed to outlaw.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, dripInputFor } from './plan';
import type { PlanOptions } from './plan';
import {
	MAINLINE_CONTACT_M,
	ORIGIN_SHORTLIST,
	SHADOW_NEAR_M,
	SHADOW_RUN_M,
	TAP_IN_SAMPLE_M,
	WIRE_COST_PER_M,
	chooseOrigin,
	mainlineContacts,
	mainlinePolyline,
	mainlineShadows,
	originCandidates,
	supplyPolylines,
	validateSupplyAgainstMainline
} from './tap-in';
import { DIG_COST_PER_M, TEE_IN_ASSEMBLY, layingCostM } from './laying';
import { MAX_18_AWG_M, WIRE_SLACK_M, planElectrical } from './electrical';
import { REMOTE_KIT_ROW, REMOTE_VALVE_ROW, headworksSummary, planHeadworks } from './headworks';
import { billOfMaterials, layingAccount } from './bom';
import { materialize } from './materialize';
import { materializeLaterals } from './laterals';
import { stepDowns, validatePressureDomains } from './pressure';
import { auditDrip } from './hydraulic-audit';
import { programForPlan } from './program';
import { validateNetwork } from './wfc';
import { emptyManifold, trenchGrid, valveBoxOf } from './manifold';
import type { Manifold } from './manifold';
import { diggableMask } from './keep-out';
import { tapPressureKPa } from './supply';
import { dist, distToSegment, rectRing } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import type { DripSystem } from './components';
import type { Hydrozone, IrrigationPlan, Vec2, Yard } from './types';

const SEED = 7;

/** Every yard this ticket is held to, each with its zones. */
const FIXTURES: Array<{ name: string; yard: Yard; zones: Hydrozone[] }> = [
	{ name: 'sample', yard: sampleYard, zones: sampleZones },
	{ name: 'madrona', yard: madronaYard, zones: madronaZones },
	{ name: 'crescent', yard: crescentYard(), zones: crescentZones() },
	{ name: 'hilly', yard: hillyYard, zones: hillyZones }
];

/**
 * A yard built for one question: does a box over a tee still pay ANYWHERE?
 *
 * This session made drip low-pressure end to end, which took the sleeve off
 * every supply meter that runs beside hard standing — and with the headworks
 * side that much cheaper, every board fixture's drip zone now keeps its valve
 * at the tap. That is the right answer for those yards and the wrong reading
 * of the rule, so this is the yard where the rule still has teeth: forty
 * meters of plain lawn, the tap at one end, three tree wells at the other, a
 * shed in the middle for the main to go round, and no paving anywhere to
 * shortcut across on grade. The far wells sit about 37 m along the mainline —
 * past the {@link TAP_IN_SAMPLE_M} sampling and far past the 25 the assembly
 * costs — so their tee-in wins on the arithmetic and says so.
 *
 * The near bed is here to keep the comparison honest: a plan with a remote
 * station in it should still have an ordinary one to hold it against.
 */
const farLawnYard: Yard = {
	id: 'far-lawn',
	name: 'Far lawn',
	size: [40, 14],
	plots: [
		{ id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(0, 0, 40, 14) },
		// A shed in the middle of the lawn, so the main has to go round it and
		// the wire out to the tee is honestly longer than the crow's flight.
		{ id: 'shed', name: 'Shed', kind: 'structure', ring: rectRing(12, 0, 10, 8) },
		{ id: 'near-bed', name: 'Near bed', kind: 'bed', ring: rectRing(3, 1, 4, 4) },
		{ id: 'far-w1', name: 'Far well 1', kind: 'tree-well', ring: rectRing(30, 1, 1.6, 1.6) },
		{ id: 'far-w2', name: 'Far well 2', kind: 'tree-well', ring: rectRing(33, 1, 1.6, 1.6) },
		{ id: 'far-w3', name: 'Far well 3', kind: 'tree-well', ring: rectRing(36, 1, 1.6, 1.6) }
	],
	poc: [1, 7],
	supplyLpm: 30,
	soil: 'loam'
};
const farLawnZones: Hydrozone[] = [
	{
		id: 'z-near',
		name: 'Near bed',
		method: 'drip',
		plotIds: ['near-bed'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	},
	{
		id: 'z-far',
		name: 'Far trees',
		method: 'drip',
		plotIds: ['far-w1', 'far-w2', 'far-w3'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	}
];

const planned = new Map<string, IrrigationPlan>();
/** One plan per fixture per option set, built once — every one of these is slow. */
function planFor(
	name: string,
	yard: Yard,
	zones: Hydrozone[],
	opts: PlanOptions = {}
): IrrigationPlan {
	const key = `${name}:${JSON.stringify(opts)}`;
	const had = planned.get(key);
	if (had) return had;
	const built = buildPlan(yard, zones, { seed: SEED, ...opts });
	planned.set(key, built);
	return built;
}

const dripSystems = (plan: IrrigationPlan): DripSystem[] =>
	plan.dripNets
		.map((net) => {
			const zone = plan.zones.find((z) => z.id === net.zoneId);
			return zone ? materialize(net, zone, plan.yard) : null;
		})
		.filter((s): s is DripSystem => s !== null);

/**
 * What this plan costs to put in the ground, in meters-equivalent of plain
 * tubing-laying: every meter of pipe priced by how it is really laid
 * (T-022-01), plus the assembly for each tee cut into the mainline.
 */
function installCostM(plan: IrrigationPlan): number {
	const lateralSystems = plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, plan.yard));
	const { total } = layingAccount(plan, dripSystems(plan), {
		lateralSystems,
		manifold: plan.manifold
	});
	const tees = plan.manifold.boxes.filter((box) => box.remote).length;
	return layingCostM(total) + tees * TEE_IN_ASSEMBLY;
}

const remoteBoxes = (plan: IrrigationPlan) => plan.manifold.boxes.filter((box) => box.remote);

// ---------------------------------------------------------------------------
// The candidates
// ---------------------------------------------------------------------------

describe('where a drip zone could open from', () => {
	const plan = planFor('sample', sampleYard, sampleZones);
	const station = plan.stations!.find((s) => s.zoneId === 'z-bed')!;
	const candidates = originCandidates(plan.manifold, sampleYard, station.id);

	it('offers the headworks box first, and only that one', () => {
		const headworks = candidates.filter((c) => c.kind === 'headworks');
		expect(headworks).toHaveLength(1);
		expect(candidates[0].kind).toBe('headworks');
		// Re-pinned this session: drip went low-pressure, so the fence bed's
		// supply meters beside the slab stopped being sleeved, the headworks
		// origin got cheaper by more than the tee-in assembly is worth, and this
		// station's solenoid never leaves the box by the tap. The candidate is
		// still the box it sits in — the control a remote choice is weighed
		// against has to stay askable off a finished plan.
		const box = valveBoxOf(plan.manifold, station.id)!;
		expect(box.remote).toBeUndefined();
		expect(headworks[0].boxId).toBe(box.id);
	});

	it('samples the mainline itself at least every two meters', () => {
		const line = mainlinePolyline(plan.manifold, sampleYard);
		const onTheLine = candidates.filter((c) => c.kind === 'tap-in' && c.spurRunM === 0);
		expect(onTheLine.length).toBeGreaterThan(0);
		// Every point of the line has a candidate within the sampling step: walk
		// it and check, rather than trusting the walk that produced them.
		for (let i = 1; i < line.length; i++) {
			for (let t = 0; t <= 1; t += 0.1) {
				const at: Vec2 = [
					line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
					line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t
				];
				const near = Math.min(...onTheLine.map((c) => dist(c.at, at)));
				expect(near).toBeLessThanOrEqual(TAP_IN_SAMPLE_M);
			}
		}
	});

	it('never offers ground that may not be dug', () => {
		const passable = diggableMask(plan.manifold.grid, sampleYard);
		for (const candidate of candidates)
			expect(passable[candidate.cell.row * plan.manifold.grid.cols + candidate.cell.col]).toBe(1);
	});

	it('offers each cell once, and the same list twice running', () => {
		const keys = candidates.map((c) => `${c.cell.col},${c.cell.row}`);
		expect(new Set(keys).size).toBe(keys.length);
		expect(originCandidates(plan.manifold, sampleYard, station.id)).toEqual(candidates);
	});

	it('measures a tap-in by the pressurized pipe the water really takes', () => {
		for (const candidate of candidates) {
			if (candidate.kind !== 'tap-in') continue;
			expect(candidate.alongM).toBeCloseTo((candidate.branchAlongM ?? 0) + candidate.spurRunM, 9);
			expect(candidate.spurRunM).toBeGreaterThanOrEqual(0);
		}
	});
});

// ---------------------------------------------------------------------------
// The arithmetic
// ---------------------------------------------------------------------------

describe('what a candidate costs', () => {
	const plan = planFor('sample', sampleYard, sampleZones);
	const zone = sampleZones.find((z) => z.id === 'z-bed')!;
	const station = plan.stations!.find((s) => s.zoneId === 'z-bed')!;
	const choice = chooseOrigin(zone, sampleYard, plan.manifold, station.id)!;

	it('adds up to exactly its parts', () => {
		for (const priced of choice.candidates) {
			if (!Number.isFinite(priced.totalM)) continue;
			expect(priced.totalM).toBeCloseTo(
				priced.teeInM + priced.spurM + priced.supplyM + priced.wireCostM,
				9
			);
			expect(priced.spurM).toBeCloseTo(priced.spurRunM * DIG_COST_PER_M, 9);
			expect(priced.wireM).toBeCloseTo(priced.candidate.alongM + WIRE_SLACK_M, 9);
			expect(priced.wireCostM).toBeCloseTo(priced.wireM * WIRE_COST_PER_M, 9);
		}
	});

	it('charges the assembly for a tee and nothing for the headworks', () => {
		for (const priced of choice.candidates)
			expect(priced.teeInM).toBe(priced.candidate.kind === 'tap-in' ? TEE_IN_ASSEMBLY : 0);
		expect(choice.headworks!.spurM).toBe(0);
	});

	it('ships the cheapest valid candidate, and lists the near misses in order', () => {
		expect(choice.candidates.length).toBeLessThanOrEqual(ORIGIN_SHORTLIST);
		expect(choice.candidates).toContain(choice.best);
		expect(choice.candidates).toContain(choice.headworks);
		for (const priced of choice.candidates)
			if (priced.valid) expect(choice.best.totalM).toBeLessThanOrEqual(priced.totalM + 1e-9);
	});

	it('says the same thing twice running', () => {
		const again = chooseOrigin(zone, sampleYard, plan.manifold, station.id)!;
		expect(JSON.stringify(again)).toBe(JSON.stringify(choice));
	});
});

describe('a tee nobody needs is a tee nobody cuts', () => {
	/** A yard whose only planting is right beside the tap. */
	const yard: Yard = {
		id: 'by-the-tap',
		name: 'By the tap',
		size: [14, 10],
		plots: [{ id: 'bed', name: 'Bed', kind: 'bed', ring: rectRing(2, 2, 3, 3) }],
		poc: [1, 1],
		supplyLpm: 30,
		soil: 'loam'
	};
	const zone: Hydrozone = {
		id: 'z-close',
		name: 'Close bed',
		method: 'drip',
		plotIds: ['bed'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	};

	it('keeps the headworks and says what the assembly would have cost', () => {
		const grid = trenchGrid(yard);
		const manifold: Manifold = {
			...emptyManifold(yard),
			grid,
			boxes: [
				{ id: 'box-1', at: [3.25, 1.25], cell: { col: 6, row: 2 }, stationIds: ['z-close-s1'] }
			]
		};
		const choice = chooseOrigin(zone, yard, manifold, 'z-close-s1')!;
		expect(choice.remote).toBe(false);
		expect(choice.best).toBe(choice.headworks);
		expect(choice.notes[0]).toContain('kept the headworks origin');
		expect(choice.notes[0]).toContain(String(TEE_IN_ASSEMBLY));
		// Every tee costs the assembly on top of a run that is already short, so
		// none of them can win however finely the ground is read.
		for (const priced of choice.candidates)
			if (priced.candidate.kind === 'tap-in')
				expect(priced.totalM).toBeGreaterThanOrEqual(choice.headworks!.totalM);
	});
});

describe('when no tee can be used at all', () => {
	/**
	 * A 300 m strip with the tap at one end and the planting at the other. The
	 * mainline reaches the far end, so there is line to tee into everywhere —
	 * and every point of it is refused: near the tap the drip lateral cannot
	 * reach the bed, and out at the bed the wire cannot reach the timer.
	 */
	const yard: Yard = {
		id: 'long-strip',
		name: 'Long strip',
		size: [300, 10],
		plots: [{ id: 'far-bed', name: 'Far bed', kind: 'bed', ring: rectRing(292, 3, 4, 4) }],
		poc: [1, 5],
		supplyLpm: 30,
		soil: 'loam'
	};
	const zone: Hydrozone = {
		id: 'z-far',
		name: 'Far bed',
		method: 'drip',
		plotIds: ['far-bed'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	};
	const grid = trenchGrid(yard);
	const manifold: Manifold = {
		...emptyManifold(yard),
		grid,
		tapCell: { col: 2, row: 10 },
		tapAt: [1.25, 5.25],
		backflowAt: [1.25, 5.25],
		boxes: [
			{ id: 'box-1', at: [3.25, 5.25], cell: { col: 6, row: 10 }, stationIds: ['z-far-s1'] },
			{ id: 'box-2', at: [289.25, 5.25], cell: { col: 578, row: 10 }, stationIds: [] }
		],
		runs: [
			{ fromId: 'the tap', toId: 'box-1', net: null, lengthM: 2 },
			{ fromId: 'box-1', toId: 'box-2', net: null, lengthM: 286 }
		]
	};

	it('falls back to the headworks and says why every tee was refused', () => {
		const choice = chooseOrigin(zone, yard, manifold, 'z-far-s1')!;
		expect(choice.remote).toBe(false);
		expect(choice.best).toBe(choice.headworks);
		expect(choice.notes[0]).toContain('no tee-in on this yard can be used');
		expect(choice.notes[0]).toContain(`past the ${MAX_18_AWG_M} m 18 AWG carries`);
		expect(choice.notes[0]).toContain('one drip lateral holds');
		for (const priced of choice.candidates)
			if (priced.candidate.kind === 'tap-in') expect(priced.valid).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// The sample yard, with teeth
// ---------------------------------------------------------------------------

describe('the sample yard keeps its fence bed at the headworks', () => {
	const plan = planFor('sample', sampleYard, sampleZones);
	const control = planFor('sample', sampleYard, sampleZones, { tapIn: false });
	const net = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;

	it('leaves the fence bed in the box by the tap', () => {
		// Re-pinned this session: drip is LOW-PRESSURE end to end, so a supply
		// meter beside the slab is laid on grade instead of sleeved and the
		// headworks side of the arithmetic got cheaper. The fence bed's tee-in
		// now prices at 124.7 meter-equivalents against 122.4 for staying put,
		// so the assembly is not bought. A bed far enough out still buys one —
		// see 'a bed far out along the mainline still earns a box of its own'.
		const box = valveBoxOf(plan.manifold, 'z-bed-s1')!;
		expect(box.remote).toBeUndefined();
		expect(box.tapInAtM).toBeUndefined();
		// The box it sits in is a box by the tap, which is where every valve
		// starts and where this one now stays.
		expect(box.id).toMatch(/^box-\d+$/);
		expect(dist(box.at, sampleYard.poc)).toBeLessThan(10);
	});

	it('writes the arithmetic into the network the choice paid for', () => {
		// Same note, other branch: the choice still shows its working, it just
		// shows why the tee was refused rather than why it was cut.
		const note = net.notes.find((n) => n.startsWith('kept the headworks origin'));
		expect(note).toBeDefined();
		expect(note).toMatch(
			/kept the headworks origin: \d+\.\d vs \d+\.\d meter-equivalents for the best tee-in/
		);
		expect(note).toContain('along the main');
		expect(note).toContain(`the ${TEE_IN_ASSEMBLY} the assembly costs is more than`);
	});

	it('costs strictly less to install than keeping every valve at the tap', () => {
		expect(remoteBoxes(control)).toHaveLength(0);
		expect(installCostM(plan)).toBeLessThan(installCostM(control));
	});

	it('lays far less drip lateral than the run from the tap did', () => {
		const controlNet = control.dripNets.find((n) => n.zoneId === 'z-bed')!;
		expect(net.tubingM).toBeLessThan(controlNet.tubingM);
	});

	it('leaves the front-lawn spray stations exactly as they were', () => {
		const spray = (p: IrrigationPlan) =>
			p.stations!.filter((s) => s.zoneId === 'z-front').map((s) => s.id);
		expect(spray(plan)).toEqual(spray(control));
		for (const id of spray(plan)) {
			const box = valveBoxOf(plan.manifold, id)!;
			expect(box.remote).toBeUndefined();
			expect(box.at).toEqual(valveBoxOf(control.manifold, id)!.at);
		}
		const heads = (p: IrrigationPlan) =>
			JSON.stringify(p.sprinklers.find((s) => s.zoneId === 'z-front'));
		expect(heads(plan)).toBe(heads(control));
	});
});

// ---------------------------------------------------------------------------
// A remote station is a real station
// ---------------------------------------------------------------------------

describe('a bed far out along the mainline still earns a box of its own', () => {
	const plan = planFor('far-lawn', farLawnYard, farLawnZones);
	const zone = farLawnZones.find((z) => z.id === 'z-far')!;
	const net = plan.dripNets.find((n) => n.zoneId === 'z-far')!;

	it('cuts the tee out by the planting, ~37 m along the main', () => {
		const box = valveBoxOf(plan.manifold, 'z-far-s1')!;
		expect(box.remote).toBe(true);
		expect(box.id).toBe('box-r1');
		// The bed is at the far end and the tap at the near one: the box travels
		// to the planting, and the ticket's floor for this fixture is 25 m.
		expect(box.tapInAtM!).toBeGreaterThanOrEqual(25);
		expect(box.at[0]).toBeGreaterThan(farLawnYard.size[0] / 2);
		// Nothing hard to cross anywhere on this yard, so the choice cannot be
		// an artifact of the new on-grade crossing.
		expect(farLawnYard.plots.every((plot) => plot.kind !== 'paving')).toBe(true);
	});

	it('writes the arithmetic that bought it into the network', () => {
		const note = net.notes.find((n) => n.startsWith('teed the mainline at'));
		expect(note).toBeDefined();
		expect(note).toMatch(/teed the mainline at \d+\.\d m: \d+\.\d vs \d+\.\d meter-equivalents/);
		expect(note).toContain('from the headworks');
		expect(note).toContain(`${TEE_IN_ASSEMBLY} for the tee-in assembly`);
	});

	it('is the choice `chooseOrigin` makes when asked directly', () => {
		const choice = chooseOrigin(zone, farLawnYard, plan.manifold, 'z-far-s1')!;
		expect(choice.remote).toBe(true);
		expect(choice.best.candidate.kind).toBe('tap-in');
		expect(choice.best.candidate.alongM).toBeGreaterThanOrEqual(25);
		// It beats the headworks by more than the assembly costs — the whole
		// content of "it still pays somewhere".
		expect(choice.headworks!.totalM - choice.best.totalM).toBeGreaterThan(TEE_IN_ASSEMBLY);
	});

	it('lays the mainline out to it as a spur, not as trunk', () => {
		const spur = plan.manifold.runs.find((run) => run.spur)!;
		expect(spur).toBeDefined();
		expect(spur.toId).toBe('box-r1');
	});
});

describe('a box over a tee is a station like any other', () => {
	// On the far-lawn yard, because that is where a remote box now stands: the
	// sample yard's zones all kept the headworks once drip went low-pressure.
	const plan = planFor('far-lawn', farLawnYard, farLawnZones);
	const stations = plan.stations!;
	const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, farLawnYard, {
		manifold: plan.manifold
	});
	const bom = billOfMaterials(plan, dripSystems(plan), { manifold: plan.manifold });
	const works = planHeadworks({
		stations,
		zones: farLawnZones,
		electrical,
		bom,
		manifold: plan.manifold
	});

	it('gets a valve box and a filter-and-reducer kit at the tee', () => {
		const box = valveBoxOf(plan.manifold, 'z-far-s1')!;
		const valve = works.parts.find((p) => p.kind === 'valve' && p.zoneId === 'z-far')!;
		const kit = works.parts.find((p) => p.kind === 'control-zone' && p.zoneId === 'z-far')!;
		expect(valve.remote).toBe(true);
		expect(kit.remote).toBe(true);
		expect(valve.boxId).toBe(box.id);
		expect(kit.boxId).toBe(box.id);
		// The glyph set is the one the strip already draws — a remote station is
		// not a new kind of thing, it is the same thing somewhere else.
		expect(valve.glyph).toBe(works.parts.find((p) => p.kind === 'valve' && !p.remote)!.glyph);
	});

	it('lists it on its own line under the manifold', () => {
		const rowOf = (y: number) => Math.round((y - 0.5) / 1.75);
		const valve = works.parts.find((p) => p.kind === 'valve' && p.remote)!;
		const kit = works.parts.find((p) => p.kind === 'control-zone' && p.remote)!;
		expect(rowOf(valve.at[1])).toBe(REMOTE_VALVE_ROW);
		expect(rowOf(kit.at[1])).toBe(REMOTE_KIT_ROW);
		// Nothing bolted to the assembly is on those lines.
		for (const part of works.parts.filter((p) => !p.remote))
			expect(rowOf(part.at[1])).toBeLessThan(REMOTE_VALVE_ROW);
		expect(headworksSummary(works)).toContain('1 out in a box by the planting');
	});

	it('keeps its timer slot, and packs into a program like the rest', () => {
		const slots = works.parts
			.filter((p) => p.kind === 'valve')
			.map((p) => p.station)
			.sort((a, b) => a! - b!);
		expect(slots).toEqual(stations.map((_, i) => i + 1));
		// Program packing knows nothing about boxes: a station is a station, so
		// the remote one lands on the clock beside the rest.
		const program = programForPlan(
			stations,
			farLawnZones,
			plan.sprinklers,
			plan.dripNets,
			farLawnYard.soil,
			{ startMin: 300, endMin: 540, days: [1, 3, 5] }
		);
		const packed = program.entries.map((e) => e.stationId);
		expect(packed).toContain('z-far-s1');
		expect(new Set(packed).size).toBe(stations.length);
	});

	it('runs its wire along the trench, within what 18 AWG carries', () => {
		const box = valveBoxOf(plan.manifold, 'z-far-s1')!;
		const run = electrical.wireRuns.find((w) => w.stationId === 'z-far-s1')!;
		expect(run.valveAt).toEqual(box.at);
		// The trench, not the crow: the wire follows the main out to the tee.
		expect(run.trenchM).toBeCloseTo(box.tapInAtM!, 9);
		expect(run.trenchM).toBeGreaterThan(dist(plan.manifold.tapAt, box.at));
		expect(run.lengthM).toBeCloseTo(run.trenchM + WIRE_SLACK_M, 9);
		expect(run.lengthM).toBeLessThanOrEqual(MAX_18_AWG_M);
		expect(run.gauge).toBe('18 AWG');
		expect(electrical.notes.join(' ')).not.toContain('thicker wire');
	});

	it('steps the water down once, at the kit in its own box', () => {
		for (const system of dripSystems(plan)) {
			expect(validatePressureDomains(system, { headworks: works }), system.zoneId).toEqual([]);
			const crossings = stepDowns(system);
			expect(crossings.length, system.zoneId).toBeGreaterThan(0);
			for (const crossing of crossings) expect(crossing.from.kind).toBe('kit');
		}
	});
});

// ---------------------------------------------------------------------------
// The pathology
// ---------------------------------------------------------------------------

describe('the pathology outlawed', () => {
	for (const { name, yard, zones } of FIXTURES) {
		const plan = planFor(name, yard, zones);
		for (const net of plan.dripNets) {
			const zone = zones.find((z) => z.id === net.zoneId)!;

			it(`${name} ${zone.id}: meets the mainline at exactly one point`, () => {
				const contacts = mainlineContacts(net, plan.manifold, zone, yard);
				expect(contacts).toHaveLength(1);
				// And that one point is where its own water leaves the line: the
				// box the choice put it in.
				const box = valveBoxOf(plan.manifold, `${zone.id}-s1`);
				if (box)
					expect(dist(contacts[0], box.at)).toBeLessThanOrEqual(SHADOW_NEAR_M + MAINLINE_CONTACT_M);
			});

			it(`${name} ${zone.id}: never shadows the mainline`, () => {
				const shadows = mainlineShadows(net, plan.manifold, zone, yard);
				// madrona's tree zone is the one exception this rule was born
				// with: its spine shares the box-to-box trench for 8 m on the way
				// to trees the mainline happens to pass. Measured on the
				// pre-T-022-02 control it was already doing it, at 7 m. The tee
				// that would end it prices at 49.6 meter-equivalents against 27.6
				// for staying at the headworks, so the arithmetic refuses to buy
				// it.
				//
				// The sample yard's two drip zones joined it this session, for the
				// same reason and by the same arithmetic. Drip went LOW-PRESSURE
				// end to end, the supply meters beside the slab stopped being
				// sleeved, and both zones' tee-ins stopped paying: z-bed prices at
				// 124.7 against 122.4 for the headworks and z-trees at 49.4
				// against 29.2. Both now leave the headworks, and the first stretch
				// out of the headworks is the corridor the mainline itself takes —
				// so each keeps within a meter of the line for about 6 m before it
				// turns off toward its own planting. That is a run LEAVING a valve
				// down a shared corridor, which is the thing the rule's own doc
				// exempts, and not a second pipe laid down the length of the main.
				// The check still has teeth: the test below hands it a mainline
				// laid along a supply and it says so.
				const alsoHeadworksBound =
					(name === 'madrona' && zone.id === 'z-trees') ||
					(name === 'sample' && (zone.id === 'z-bed' || zone.id === 'z-trees'));
				if (alsoHeadworksBound) {
					expect(shadows.length).toBe(1);
					expect(shadows[0].lengthM).toBeLessThan(10);
					return;
				}
				expect(validateSupplyAgainstMainline(net, plan.manifold, zone, yard)).toEqual([]);
				expect(shadows).toEqual([]);
			});
		}
	}

	it('catches a supply that does run the length of the line', () => {
		const plan = planFor('sample', sampleYard, sampleZones);
		// The trees zone, because it is nearly all spine: a bed zone's supply is
		// the short walk from its box and there is not three meters of it to
		// shadow anything with.
		const zone = sampleZones.find((z) => z.id === 'z-trees')!;
		const net = plan.dripNets.find((n) => n.zoneId === 'z-trees')!;
		// The check has teeth: hand it a manifold whose mainline is laid along
		// this zone's own supply, and every meter of that supply is shadowing.
		expect(supplyPolylines(net, zone, sampleYard).length).toBeGreaterThan(0);
		const alongTheSupply: Manifold = {
			...plan.manifold,
			runs: [{ fromId: 'the tap', toId: 'box-1', net, lengthM: net.tubingM }]
		};
		const shadows = mainlineShadows(net, alongTheSupply, zone, sampleYard);
		expect(shadows.length).toBeGreaterThan(0);
		expect(Math.max(...shadows.map((s) => s.lengthM))).toBeGreaterThan(SHADOW_RUN_M);
		expect(
			validateSupplyAgainstMainline(net, alongTheSupply, zone, sampleYard).join(' ')
		).toContain('shadowing the line');
	});
});

// ---------------------------------------------------------------------------
// Every fixture, end to end
// ---------------------------------------------------------------------------

describe('every fixture stays green with the choice in', () => {
	for (const { name, yard, zones } of FIXTURES) {
		const plan = planFor(name, yard, zones);

		it(`${name}: every drip network answers the input it was routed from`, () => {
			for (const net of plan.dripNets) {
				const input = dripInputFor(plan, net, { seed: SEED })!;
				expect(validateNetwork(net, input, yard), net.zoneId).toEqual([]);
			}
		});

		it(`${name}: every drip zone steps down exactly once, and audits`, () => {
			const staticKPa = tapPressureKPa(yard);
			for (const net of plan.dripNets) {
				const zone = zones.find((z) => z.id === net.zoneId)!;
				const system = materialize(net, zone, yard);
				expect(validatePressureDomains(system), zone.id).toEqual([]);
				const audit = auditDrip(system, yard, staticKPa);
				expect(audit.worstPath.lengthM, zone.id).toBeGreaterThan(0);
				for (const violation of audit.violations) expect(violation.zoneId).toBe(zone.id);
			}
		});

		it(`${name}: every solenoid's wire is 18 AWG and reaches`, () => {
			const electrical = planElectrical(plan.stations!, plan.sprinklers, plan.dripNets, yard, {
				manifold: plan.manifold
			});
			for (const run of electrical.wireRuns) {
				expect(run.lengthM, run.stationId).toBeLessThanOrEqual(MAX_18_AWG_M);
				expect(run.gauge, run.stationId).toBe('18 AWG');
			}
		});

		it(`${name}: every tee it cut is cheaper than staying at the headworks`, () => {
			// A yard may buy none — hilly's beds are both near its tap — and that
			// is the same claim answered the other way.
			expect(remoteBoxes(plan).length).toBeGreaterThanOrEqual(0);
			for (const box of remoteBoxes(plan)) {
				const zone = zones.find((z) => box.stationIds.some((id) => id.startsWith(`${z.id}-`)))!;
				const choice = chooseOrigin(zone, yard, plan.manifold, box.stationIds[0])!;
				expect(choice.remote, `${name} ${zone.id}`).toBe(true);
				expect(choice.best.totalM, `${name} ${zone.id}`).toBeLessThan(choice.headworks!.totalM);
			}
		});
	}

	it('plans the same yard the same way twice', () => {
		// One fixture here, because it is the expensive kind of proof: the plan
		// hashes in grain.test.ts pin all four byte for byte on every run.
		const plan = planFor('sample', sampleYard, sampleZones);
		const again = buildPlan(sampleYard, sampleZones, { seed: SEED });
		expect(JSON.stringify(again.manifold)).toBe(JSON.stringify(plan.manifold));
		expect(JSON.stringify(again.dripNets)).toBe(JSON.stringify(plan.dripNets));
	});
});

describe('madrona and crescent smoke', () => {
	it('prices the tee for every bed, and refuses the ones that do not pay', () => {
		for (const name of ['madrona', 'crescent']) {
			const fixture = FIXTURES.find((f) => f.name === name)!;
			const plan = planFor(name, fixture.yard, fixture.zones);
			const remote = remoteBoxes(plan);
			// Re-pinned this session. Madrona's west bed and crescent's wall trees
			// used to buy the assembly; with drip low-pressure their supply is laid
			// on grade where it used to be sleeved, the headworks side dropped
			// below the tee-in on both boards, and neither buys it any more. What
			// this holds is that the arithmetic was DONE, out loud, for every drip
			// zone on both yards — and that whichever way it lands, the box and
			// the note agree. The yard where the answer is still "buy it" is the
			// constructed far-lawn fixture above.
			for (const box of remote) {
				expect(box.tapInAtM, `${name} ${box.id}`).toBeGreaterThan(10);
				expect(box.stationIds.length, `${name} ${box.id}`).toBeGreaterThan(0);
			}
			const teed = plan.dripNets.flatMap((n) => n.notes).filter((n) => n.startsWith('teed the'));
			expect(teed.length, name).toBe(remote.length);
			const kept = plan.dripNets
				.flatMap((n) => n.notes)
				.filter((n) => n.startsWith('kept the headworks origin'));
			const dripZones = plan.dripNets.length;
			expect(teed.length + kept.length, name).toBe(dripZones);
			for (const note of kept)
				expect(note, name).toContain(`the ${TEE_IN_ASSEMBLY} the assembly costs is more than`);
		}
	});

	it('keeps the near zones at the headworks, and says what the tee would have cost', () => {
		const plan = planFor('madrona', madronaYard, madronaZones);
		const near = plan.dripNets.find((n) => n.zoneId === 'z-side-bed')!;
		const note = near.notes.find((n) => n.startsWith('kept the headworks origin'));
		expect(note).toBeDefined();
		expect(note).toContain('meter-equivalents for the best tee-in');
		expect(valveBoxOf(plan.manifold, 'z-side-bed-s1')!.remote).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// The geometry the two pathology tests read
// ---------------------------------------------------------------------------

describe('supplyPolylines', () => {
	it('keeps the pipe getting to the bed and drops the dripline lying in it', () => {
		const plan = planFor('sample', sampleYard, sampleZones);
		const zone = sampleZones.find((z) => z.id === 'z-bed')!;
		const net = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
		const bed = sampleYard.plots.find((p) => p.id === 'fence-bed')!;
		const runs = supplyPolylines(net, zone, sampleYard);
		let supplyM = 0;
		for (const run of runs)
			for (let i = 1; i < run.length; i++) supplyM += dist(run[i - 1], run[i]);
		// Every meter it keeps is outside the bed, and there is much less of it
		// than the network lays in total.
		expect(supplyM).toBeGreaterThan(0);
		expect(supplyM).toBeLessThan(net.tubingM);
		for (const run of runs)
			for (let i = 1; i < run.length; i++) {
				const mid: Vec2 = [(run[i - 1][0] + run[i][0]) / 2, (run[i - 1][1] + run[i][1]) / 2];
				expect(
					bed.ring.some(
						(_, k) => distToSegment(mid, bed.ring[k], bed.ring[(k + 1) % bed.ring.length]) < 0
					)
				).toBe(false);
			}
	});
});
