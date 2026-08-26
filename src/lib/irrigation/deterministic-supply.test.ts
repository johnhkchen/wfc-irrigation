/**
 * Supply routes deterministically (T-013-02).
 *
 * A supply run — the mainline out to the valve boxes, a station's laterals, a
 * drip spine out to scattered trees — has FIXED terminals and no layout to
 * discover, so the refined Steiner tree is simply the best known answer and
 * the planner takes it. The banded-WFC solver keeps the job it is for: the
 * dense emitter field inside a bed.
 *
 * What is checked here: which router laid what, that the shipped plan says so,
 * that it is shorter than the same yard laid WFC-primary, that the pipe on the
 * ground has no orphan stub and no loop in it, and that two identical calls
 * give one identical plan.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, dripInputFor } from './plan';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { buildLateralInput, lateralStations, materializeLaterals, routeLaterals } from './laterals';
import { MAINLINE_PIPE_CLASS, planManifold } from './manifold';
import type { Manifold } from './manifold';
import { materialize } from './materialize';
import { validateNetwork } from './wfc';
import { auditLateral } from './hydraulic-audit';
import { isDiggable, isLayable } from './keep-out';
import type { DripSystem } from './components';
import type { DripNetwork, Hydrozone, IrrigationPlan, Vec2, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';

const SEED = 7;
const VALVE_KPA = 300;

const plan = buildPlan(sampleYard, sampleZones, { seed: SEED });

/** Every network the plan calls supply: the mainline legs and the station runs. */
function supplyNets(p: IrrigationPlan): { label: string; net: DripNetwork; drip: boolean }[] {
	const out: { label: string; net: DripNetwork; drip: boolean }[] = [];
	for (const run of p.manifold.runs)
		if (run.net)
			out.push({ label: `mainline ${run.fromId} -> ${run.toId}`, net: run.net, drip: false });
	for (const lateral of p.laterals)
		if (lateral.net) out.push({ label: lateral.stationId, net: lateral.net, drip: false });
	// A drip zone with no bed in it is a spine, not a field: same treatment.
	// `drip` marks it low-pressure — the one thing that decides which ground
	// oracle it answers to below.
	for (const net of p.dripNets)
		if (!hasBed(net.zoneId, p)) out.push({ label: `${net.zoneId} spine`, net, drip: true });
	return out;
}

/** Whether a zone's plots include a bed — the in-bed field the solver keeps. */
function hasBed(zoneId: string, p: IrrigationPlan): boolean {
	const zone = p.zones.find((z) => z.id === zoneId);
	if (!zone) return false;
	return p.yard.plots.some((plot) => plot.kind === 'bed' && zone.plotIds.includes(plot.id));
}

/**
 * Meters of supply pipe in a whole plan — mainline, laterals and drip spines —
 * without the spurs carried out to a box over a tee (T-022-02).
 *
 * A spur is a single long leg right across the yard, and the two routers do
 * genuinely lay it differently — the sampler spends about five meters more on
 * the sample yard. That is a fact about a long leg, not about the shared-aware
 * fallback this file is pinning, so the tie is measured on the runs the
 * fallback actually governs and the spur is left out of it.
 */
function trunkTubingM(p: IrrigationPlan): number {
	const spurs = new Set(p.manifold.runs.filter((run) => run.spur).map((run) => run.net));
	return supplyNets(p).reduce((m, s) => m + (spurs.has(s.net) ? 0 : s.net.tubingM), 0);
}

describe('every supply network says who laid it', () => {
	it('names the deterministic router and the tubing it spent', () => {
		const nets = supplyNets(plan);
		// Two mainline legs, one spur out to each box over a tee (T-022-02), one
		// run per sprinkler valve, and the z-trees spine.
		//
		// Re-pinned this session: drip went LOW-PRESSURE end to end, so a supply
		// meter beside the slab is laid on grade instead of sleeved, both of the
		// sample yard's drip zones came out cheaper at the headworks, and there
		// is no spur on this board any more. The arithmetic and the spur are
		// still exercised — on the constructed far-lawn fixture in
		// tap-in.test.ts, which is where a box over a tee still pays.
		const spurs = plan.manifold.runs.filter((run) => run.spur).length;
		expect(spurs).toBe(0);
		expect(nets.length).toBe(2 + spurs + plan.laterals.length + 1);
		for (const { label, net } of nets) {
			const router = net.notes.find((n) => n.startsWith('router: '));
			expect(router, `${label}: names its router`).toBeDefined();
			// Three shapes can ship now (T-024-02, widened by T-026-02): the
			// free-space Steiner tree, the constructed trident where a spine and
			// straight branches cost the installer less, and the row lines where a
			// pull down each row of heads costs less still. Whichever it is, the
			// line names the router and says it is deterministic, which is what
			// this pins.
			expect(router, label).toMatch(
				/(Steiner|trident|row lines), (constructed and )?deterministic/
			);
			expect(router, `${label}: names its tubing`).toContain(`${net.tubingM.toFixed(2)} m`);
		}
	});

	it('records what banded WFC would have laid, as information only', () => {
		for (const { label, net } of supplyNets(plan)) {
			const compared = net.notes.find((n) => n.startsWith('banded WFC'));
			expect(compared, `${label}: prices the sampler`).toBeDefined();
			expect(compared, label).toMatch(/ratio \d+\.\d{3} \(information only/);
		}
	});

	it('puts the in-bed emitter field out to all three routers (T-014-03)', () => {
		// The supply runs ship deterministically and price the sampler for
		// information. A BED is the one place the shape is genuinely open, so it
		// is the one place the sampler still competes — against header-and-strips
		// and refined Steiner, on the installer's bill, and whoever wins ships.
		const bed = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
		const router = bed.notes.find((n) => n.startsWith('router: '));
		expect(router).toContain(`${bed.tubingM.toFixed(2)} m`);
		const priced = bed.notes.find((n) => n.startsWith('in-bed candidates:'));
		expect(priced).toBeDefined();
		for (const name of ['header-and-strips', 'banded WFC', 'refined Steiner'])
			expect(priced, name).toContain(name);
		expect(router, 'the winner is one of the three').toMatch(
			/router: (header-and-strips|banded WFC|refined Steiner) /
		);
	});
});

describe('the deterministic plan against a WFC-primary one', () => {
	/**
	 * The control: the same yard, the same seed, the same valves in the same
	 * boxes, every run laid by the banded-WFC solver as a stranger — the
	 * planner as it stood before trench sharing and before this ticket.
	 */
	const stations = buildStations(
		plan.sprinklers,
		plan.dripNets,
		effectiveSupplyLpm(sampleYard),
		SEED
	);
	const sprinklerStations = lateralStations(stations, plan.sprinklers);
	const controlManifold = planManifold(stations, plan.sprinklers, plan.dripNets, sampleYard, {
		seed: SEED,
		router: 'wfc'
	});
	const controlLaterals = routeLaterals(sprinklerStations, sampleYard, {
		seed: SEED,
		manifold: controlManifold,
		router: 'wfc'
	});
	const controlM =
		controlManifold.runs.reduce((m, r) => m + (r.net?.tubingM ?? 0), 0) +
		controlLaterals.reduce((m, l) => m + (l.net?.tubingM ?? 0), 0);

	it('spends strictly less supply tubing', () => {
		// The trunk alone on both sides: `planManifold` never cuts a tee, so a
		// spur the drip asked for later (T-022-02) has no opposite number in the
		// control and counting it would be comparing two different yards.
		const shippedM =
			plan.manifold.runs.reduce((m, r) => m + (r.spur ? 0 : (r.net?.tubingM ?? 0)), 0) +
			plan.laterals.reduce((m, l) => m + (l.net?.tubingM ?? 0), 0);
		expect(controlM).toBeGreaterThan(0);
		expect(shippedM).toBeLessThan(controlM);
	});

	it(
		'ties, and only ties, once the sampler is handed the same open ground',
		{ timeout: 120_000 },
		() => {
			// Worth pinning because it is the whole argument of this ticket: given
			// a trench to share, T-011-02's shared-aware fallback ships the
			// deterministic tree anyway. Routing WFC-primary on the sharing path
			// was sampling toward an answer it then threw away.
			const wfcPrimary = buildPlan(sampleYard, sampleZones, { seed: SEED, router: 'wfc' });
			// Both arms laid free of the T-016-01 portal rule: the sampler cannot
			// read a portal, so holding only the deterministic arm to one would be
			// comparing two different questions rather than two routers.
			// And both laid by the GRID router: planning a run in the open
			// (T-019-01) is something only the deterministic arm can do, so
			// leaving it on here would compare two routers rather than two ways
			// of choosing between the same one's trees.
			const free = buildPlan(sampleYard, sampleZones, {
				seed: SEED,
				portals: false,
				openRoute: false
			});
			expect(trunkTubingM(wfcPrimary)).toBeCloseTo(trunkTubingM(free), 9);
		}
	);
});

describe('the plan is the same plan twice', () => {
	it('routes identical supply networks on a second call', { timeout: 120_000 }, () => {
		const again = buildPlan(sampleYard, sampleZones, { seed: SEED });
		expect(JSON.stringify(again.manifold.runs)).toBe(JSON.stringify(plan.manifold.runs));
		expect(JSON.stringify(again.laterals)).toBe(JSON.stringify(plan.laterals));
		expect(JSON.stringify(again.dripNets)).toBe(JSON.stringify(plan.dripNets));
	});

	it('does not depend on the seed for a supply run', { timeout: 120_000 }, () => {
		const reseeded = buildPlan(sampleYard, sampleZones, { seed: SEED + 31 });
		expect(JSON.stringify(reseeded.manifold.runs)).toBe(JSON.stringify(plan.manifold.runs));
		expect(JSON.stringify(reseeded.laterals)).toBe(JSON.stringify(plan.laterals));
	});
});

// ---------------------------------------------------------------------------
// The pipe on the ground: every free end is somewhere, nothing runs in a circle
// ---------------------------------------------------------------------------

const at = (p: Vec2): string => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;

const cellCenterOf = (net: DripNetwork, col: number, row: number): Vec2 => [
	net.grid.origin[0] + (col + 0.5) * net.grid.cellM,
	net.grid.origin[1] + (row + 0.5) * net.grid.cellM
];

/** The zone a network is materialized against; only `plotIds` is read. */
const asZone = (id: string, plotIds: string[] = []): Hydrozone => ({
	id,
	name: id,
	method: 'drip',
	plotIds,
	regimen: { minutes: 0, runsPerWeek: 0 }
});

/** Everything the plan renders as pipe, materialized, with what its ends may be. */
function pipeOf(p: IrrigationPlan, yard: Yard): { label: string; system: DripSystem }[] {
	const out: { label: string; system: DripSystem }[] = [];
	for (const run of p.manifold.runs) {
		if (!run.net) continue;
		out.push({
			label: `mainline ${run.fromId} -> ${run.toId}`,
			// The far end of a mainline leg is a valve box, not a device.
			system: materialize(run.net, asZone('mainline'), yard, undefined, {
				runClass: MAINLINE_PIPE_CLASS,
				deviceAt: () => 'none'
			})
		});
	}
	for (const lateral of p.laterals)
		if (lateral.net)
			out.push({ label: lateral.stationId, system: materializeLaterals(lateral, yard) });
	for (const net of p.dripNets) {
		const zone = p.zones.find((z) => z.id === net.zoneId)!;
		out.push({ label: net.zoneId, system: materialize(net, zone, yard) });
	}
	return out;
}

/** Where a run is allowed to simply stop: the tap, a box, a head, an inlet, a device. */
function termini(p: IrrigationPlan, manifold: Manifold): Set<string> {
	const ok = new Set<string>([at(manifold.tapAt)]);
	for (const box of manifold.boxes) ok.add(at(box.at));
	for (const run of p.manifold.runs)
		if (run.net) ok.add(at(cellCenterOf(run.net, run.net.source.col, run.net.source.row)));
	for (const lateral of p.laterals) {
		if (!lateral.net) continue;
		ok.add(at(cellCenterOf(lateral.net, lateral.net.source.col, lateral.net.source.row)));
		for (const head of lateral.heads) ok.add(at(cellCenterOf(lateral.net, head.col, head.row)));
		// And the swing joint (T-023-01): a lateral relaxed past a head stops at
		// the take-off rather than in the middle of the head's cell, and that is
		// a place a run is allowed to end — the flexible tail carries on from it.
		for (const swing of lateral.swings) ok.add(at(swing.from));
	}
	for (const net of p.dripNets) {
		ok.add(at(cellCenterOf(net, net.source.col, net.source.row))); // the bed inlet
		for (const cell of net.cells)
			if (cell.emitter) ok.add(at(cellCenterOf(net, cell.col, cell.row)));
	}
	return ok;
}

describe.each([
	['the sample yard', sampleYard, sampleZones],
	['the Madrona yard', madronaYard, madronaZones]
] as const)('%s renders no orphan stub and no loop', (_name, yard, zones) => {
	const built = _name === 'the sample yard' ? plan : buildPlan(yard, zones, { seed: SEED });
	const ok = termini(built, built.manifold);

	it('ends every run at the tap, a valve box, a head, a bed inlet or a device', () => {
		for (const { label, system } of pipeOf(built, yard)) {
			// The ¼″ feeder stub is a device's own tail, not a run of pipe.
			const runs = system.segments.filter((s) => s.class !== 'feeder-6mm');
			expect(runs.length, `${label}: has pipe`).toBeGreaterThan(0);
			const degree = new Map<string, number>();
			for (const seg of runs)
				for (const end of [seg.from, seg.to]) degree.set(at(end), (degree.get(at(end)) ?? 0) + 1);
			for (const [point, deg] of degree) {
				if (deg !== 1) continue;
				expect(ok.has(point), `${label}: run ends nowhere at ${point}`).toBe(true);
			}
		}
	});

	it('lays every run as a tree — no closed loop anywhere', () => {
		for (const { label, system } of pipeOf(built, yard)) {
			const runs = system.segments.filter((s) => s.class !== 'feeder-6mm');
			const nodes = new Set<string>();
			for (const seg of runs) {
				nodes.add(at(seg.from));
				nodes.add(at(seg.to));
			}
			expect(runs.length, `${label}: edges == nodes - 1`).toBe(nodes.size - 1);
		}
	});
});

// ---------------------------------------------------------------------------
// The two yards still solve
// ---------------------------------------------------------------------------

describe.each([
	['the sample yard', sampleYard, sampleZones],
	['the Madrona yard', madronaYard, madronaZones]
] as const)('%s still routes green', (_name, yard, zones) => {
	const built = _name === 'the sample yard' ? plan : buildPlan(yard, zones, { seed: SEED });

	it('validates every network against a freshly built input', { timeout: 120_000 }, () => {
		const stations = lateralStations(
			buildStations(built.sprinklers, built.dripNets, effectiveSupplyLpm(yard), SEED),
			built.sprinklers
		);
		for (const lateral of built.laterals) {
			const station = stations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, yard, { seed: SEED, manifold: built.manifold });
			expect(lateral.net, lateral.stationId).not.toBeNull();
			expect(validateNetwork(lateral.net!, input, yard), lateral.stationId).toEqual([]);
		}
		for (const net of built.dripNets) {
			const input = dripInputFor(built, net, { seed: SEED })!;
			expect(validateNetwork(net, input, yard), net.zoneId).toEqual([]);
		}
	});

	it('keeps every meter of pipe on ground that may carry it', () => {
		// Pressurized pipe is dug and so is asked `isDiggable`, unchanged. A drip
		// spine went LOW-PRESSURE this session and may cross unflagged hard
		// standing on grade, so it is asked `isLayable` instead (keep-out.ts).
		for (const { label, net, drip } of supplyNets(built))
			for (const cell of net.cells) {
				const p = cellCenterOf(net, cell.col, cell.row);
				expect(drip ? isLayable(p, yard, true) : isDiggable(p, yard), label).toBe(true);
			}
	});

	it('audits every station, and names anything it flags', { timeout: 120_000 }, () => {
		const systems = built.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, yard));
		expect(systems.length).toBeGreaterThan(0);
		for (const system of systems) {
			const audit = auditLateral(system, yard, VALVE_KPA);
			expect(audit.worstPath.nodeId, system.zoneId).not.toBe('');
			expect(audit.worstPath.lengthM, system.zoneId).toBeGreaterThan(0);
			for (const violation of audit.violations) {
				expect(violation.zoneId).toBe(system.zoneId);
				expect(violation.message.length).toBeGreaterThan(20);
			}
		}
	});
});
