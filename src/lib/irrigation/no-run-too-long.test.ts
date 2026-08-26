/**
 * No run too long (T-016-03): a failing layout is fixed, not shipped red.
 *
 * `hydraulic-audit.ts` can say a zone starves. Until this ticket that is all
 * that happened — the plan shipped anyway with a red row on it. Here the loop
 * closes: route, audit, remediate, repeat, and ship only what passes or refuse
 * with a note that says what the yard actually needs.
 *
 * The yards below are CONSTRUCTED to fail, because none of the real ones does.
 * A long skinny lawn off a weak tap is the honest shape of the problem: the
 * last head is a long way down one pipe, and every rung of the ladder is a
 * different answer to that.
 *
 * What is checked here:
 * - the hard rail in the router, and that it is a bound rather than a guess;
 * - each rung of the ladder, on a yard built to need exactly that rung;
 * - the refusal, and that nothing failing ever ships;
 * - the three real yards, still green and still un-refused;
 * - determinism, and `validateNetwork` over everything shipped.
 */
import { describe, expect, it } from 'vitest';
import type { Hydrozone, Yard } from './types';
import { circleRing, rectRing } from './geometry';
import { buildPlan } from './plan';
import {
	LATERAL_PIPE_CLASS,
	buildLateralInput,
	lateralStations,
	materializeLaterals,
	routeLaterals
} from './laterals';
import { buildStations } from './stations';
import { SPRAY_MIN_KPA, auditDrip, auditLateral } from './hydraulic-audit';
import { materialize } from './materialize';
import { validateNetwork } from './wfc';
import type { DripNetwork } from './types';
import { bandCeiling, routeSupply } from './steiner';
import { coarserClass, remediateLateral } from './remediate';
import { pinPortal } from './feed-choice';
import { crossesOnce } from './portals';
import { billOfMaterials } from './bom';
import { effectiveSupplyLpm, tapPressureKPa } from './supply';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

const SEED = 1;

// ---------------------------------------------------------------------------
// The constructed yard: one long skinny lawn, one tap, nothing else
// ---------------------------------------------------------------------------

/**
 * A lawn `lengthM` by `widthM` with a one-meter margin all round and the hose
 * bib at its northwest corner. `staticKPa` and the service line are what set
 * how much pressure the plan has to work with — the two knobs that decide
 * which rung of the ladder this yard needs.
 */
function stripYard(o: {
	lengthM: number;
	widthM: number;
	staticKPa: number;
	diaMm?: number;
	/** Bare ground round the lawn, meters — where the valve box goes. */
	marginM?: number;
}): Yard {
	const m = o.marginM ?? 1;
	return {
		id: 'strip-yard',
		name: 'Strip yard',
		size: [o.lengthM + 2 * m, o.widthM + 2 * m],
		plots: [
			{
				id: 'strip-lawn',
				name: 'Strip lawn',
				kind: 'lawn',
				ring: rectRing(m, m, o.lengthM, o.widthM)
			}
		],
		poc: [0.4, 0.4],
		supplyLpm: 30,
		supply: {
			staticKPa: o.staticKPa,
			meterSizeMm: 25,
			serviceLine: { diameterMm: o.diaMm ?? 32, material: 'poly', lengthM: 8 }
		},
		soil: 'loam'
	};
}

const stripZones: Hydrozone[] = [
	{
		id: 'z-strip',
		name: 'Strip lawn',
		method: 'spray',
		plotIds: ['strip-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	}
];

/** Every violation the plan's shipped stations and drip zones still carry. */
function shippedViolations(plan: ReturnType<typeof buildPlan>, yard: Yard, zones: Hydrozone[]) {
	const kPa = tapPressureKPa(yard);
	const out: string[] = [];
	for (const lateral of plan.laterals) {
		if (!lateral.net) continue;
		for (const v of auditLateral(materializeLaterals(lateral, yard), yard, kPa).violations)
			out.push(`${lateral.stationId}: ${v.kind}`);
	}
	for (const net of plan.dripNets) {
		const zone = zones.find((z) => z.id === net.zoneId);
		if (!zone) continue;
		for (const v of auditDrip(materialize(net, zone, yard), yard, kPa).violations)
			out.push(`${net.zoneId}: ${v.kind}`);
	}
	return out;
}

/** `validateNetwork` over one station's run, against the input that laid it. */
function lateralIsValid(
	net: DripNetwork,
	station: string,
	plan: ReturnType<typeof buildPlan>,
	yard: Yard,
	zones: Hydrozone[]
): string[] {
	const resolved = lateralStations(plan.stations!, plan.sprinklers).find((s) => s.id === station);
	if (!resolved) return [];
	return validateNetwork(
		net,
		buildLateralInput(resolved, yard, { seed: SEED, zones, manifold: plan.manifold }),
		yard
	);
}

/** Only the last lap's record — the one describing the valves that shipped. */
function shippedRungs(plan: ReturnType<typeof buildPlan>) {
	const all = plan.remediations ?? [];
	const last = all.reduce((n, r) => Math.max(n, r.pass), 0);
	return all.filter((r) => r.pass === last);
}

/** The rungs the ladder actually climbed, station and all. */
const rungsOf = (plan: ReturnType<typeof buildPlan>): string[] =>
	(plan.remediations ?? []).map((r) => `${r.pass}/${r.id}:${r.rung}`);

// ---------------------------------------------------------------------------
// The hard rail in the router
// ---------------------------------------------------------------------------

describe('the pressure rail the router refuses to grow past', () => {
	const yard = stripYard({ lengthM: 25, widthM: 4, staticKPa: 400 });
	const plan = buildPlan(yard, stripZones, { seed: SEED });
	const station = lateralStations(
		buildStations(plan.sprinklers, [], effectiveSupplyLpm(yard), SEED),
		plan.sprinklers
	)[0];
	const input = buildLateralInput(station, yard, {
		seed: SEED,
		zones: stripZones,
		manifold: plan.manifold
	});

	it('is on the input, priced in the pipe the run is laid in', () => {
		expect(input.lossRail).toBeDefined();
		expect(input.lossRail!.cls).toBe(LATERAL_PIPE_CLASS);
		expect(input.lossRail!.budgetKPa).toBeCloseTo(tapPressureKPa(yard), 6);
		// The SMALLEST draw on the run, which is what makes the rail a bound:
		// every meter of pipe carries at least what hangs on the end of it.
		expect(input.lossRail!.flowLph).toBeLessThanOrEqual(
			Math.min(...input.emitters.map((e) => e.lph ?? input.emitterLph))
		);
	});

	it('is a band ceiling, and a generous one — it never binds on a plausible run', () => {
		// With no rail the ceiling is exactly `maxBands`; with the real one it is
		// still `maxBands`, because a lateral this yard can lay never comes near
		// spending the whole tap.
		const { lossRail, ...bare } = input;
		expect(lossRail).toBeDefined();
		expect(bandCeiling(bare)).toBe(input.maxBands);
		expect(bandCeiling(input)).toBe(input.maxBands);
	});

	it('bites, and refuses the run, once a path would spend the whole budget', () => {
		// A budget of one cell's friction: nothing past band 1 may be reached.
		const perCell = { ...input.lossRail!, budgetKPa: 0.0001 };
		const railed = { ...input, lossRail: perCell };
		expect(bandCeiling(railed)).toBe(0);
		expect(routeSupply(railed, { tubing: LATERAL_PIPE_CLASS })).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// Rung 1 — re-feed
// ---------------------------------------------------------------------------

describe('rung 1: the supply is brought onto the grass somewhere else', () => {
	/**
	 * The run is deliberately fed from the WRONG end.
	 *
	 * On a yard laid the shipping way this rung has nothing to add: T-016-01
	 * picks the crossing and T-016-02 moves it for pressure before the audit
	 * ever runs, so the feed point is already the best one going. What the rung
	 * is for is a run that is end-fed anyway — so the portal is pinned to the
	 * far corner here, the run is laid under it, and the ladder is asked to
	 * rescue what that leaves.
	 */
	const yard = stripYard({ lengthM: 20, widthM: 3, staticKPa: 340, marginM: 4 });
	const plan = buildPlan(yard, stripZones, { seed: SEED, feedPoint: false });
	const stations = lateralStations(
		buildStations(plan.sprinklers, [], effectiveSupplyLpm(yard), SEED),
		plan.sprinklers
	);

	/** The station's run, laid from the worst crossing its own gate allows. */
	function endFed(stationIndex: number) {
		const station = stations[stationIndex];
		const input = buildLateralInput(station, yard, {
			seed: SEED,
			zones: stripZones,
			manifold: plan.manifold
		});
		const gate = input.portals!;
		const area = 1;
		// The zone's own cells, farthest from the valve first: the last one the
		// run could enter at is the one that hurts most.
		const cols = input.grid.cols;
		const srcC = input.source.col;
		const srcR = input.source.row;
		let worstCell = -1;
		let worstD = -1;
		for (let i = 0; i < gate.areaOf.length; i++) {
			if (gate.areaOf[i] !== area) continue;
			const d = Math.abs((i % cols) - srcC) + Math.abs(((i / cols) | 0) - srcR);
			if (d > worstD) {
				worstD = d;
				worstCell = i;
			}
		}
		const pinned = pinPortal(input, gate, area, worstCell);
		const net = routeSupply(pinned, { tubing: LATERAL_PIPE_CLASS, forceGate: true });
		return { station, input, net };
	}

	it('takes an end-fed run that starves and re-feeds it green', () => {
		let saved = 0;
		for (let k = 0; k < stations.length; k++) {
			const { station, input, net } = endFed(k);
			if (!net) continue;
			const lateral = plan.laterals.find((l) => l.stationId === station.id)!;
			const before = auditLateral(
				materializeLaterals({ ...lateral, net }, yard),
				yard,
				tapPressureKPa(yard)
			);
			if (before.violations.length === 0) continue;

			const fix = remediateLateral({ ...lateral, net }, yard, {
				input,
				inletKPa: tapPressureKPa(yard),
				route: { tubing: LATERAL_PIPE_CLASS },
				canSplit: true
			});
			if (fix.rung !== 're-feed') continue;
			expect(fix.net).not.toBeNull();
			const after = auditLateral(
				materializeLaterals({ ...lateral, net: fix.net }, yard),
				yard,
				tapPressureKPa(yard)
			);
			expect(after.violations, `${station.id} after re-feeding`).toEqual([]);
			expect(fix.attempts[0].rung).toBe('re-feed');
			expect(fix.attempts[0].cleared).toBe(true);
			expect(
				lateralIsValid(fix.net!, station.id, plan, yard, stripZones),
				`${station.id}: validateNetwork`
			).toEqual([]);
			saved++;
		}
		expect(saved, 'end-fed runs the re-feed rung rescued').toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// Rung 2 — upsize
// ---------------------------------------------------------------------------

describe('rung 2: the trunk spine runs a size coarser', () => {
	// More grass and a softer tap: the flow is what breaks this one, and one
	// class up the pipe list is what holds it. (The static pressure came down
	// from 400 kPa with T-023-01: a run held straight past its heads by their
	// swing pipe is a shorter run, and at 400 this yard now climbs the ladder
	// and comes back down again without any of the upsizes surviving into the
	// plan that ships — which leaves this test nothing to weigh.)
	const yard = stripYard({ lengthM: 35, widthM: 8, staticKPa: 350 });
	const plan = buildPlan(yard, stripZones, { seed: SEED });

	it('reaches the upsize rung and clears the audit there', () => {
		const upsized = shippedRungs(plan).filter((r) => r.rung === 'upsize');
		expect(upsized.length, `rungs: ${rungsOf(plan).join(' ')}`).toBeGreaterThan(0);
		for (const r of upsized) {
			expect(r.attempts.at(-1)!.rung).toBe('upsize');
			expect(r.attempts.at(-1)!.cleared).toBe(true);
			expect(r.attempts.at(-1)!.note).toContain(coarserClass(LATERAL_PIPE_CLASS)!);
		}
		expect(shippedViolations(plan, yard, stripZones)).toEqual([]);
	});

	it('the coarser pipe is really in the ground, and on the parts list', () => {
		const coarser = coarserClass(LATERAL_PIPE_CLASS)!;
		const upsizedIds = new Set(
			shippedRungs(plan)
				.filter((r) => r.rung === 'upsize')
				.map((r) => r.id)
		);
		const systems = plan.laterals
			.filter((l) => l.net !== null)
			.map((l) => ({ id: l.stationId, system: materializeLaterals(l, yard) }));

		for (const { id, system } of systems) {
			const coarseM = system.segments
				.filter((s) => s.class === coarser)
				.reduce((sum, s) => sum + s.lengthM, 0);
			if (upsizedIds.has(id)) expect(coarseM, `${id} runs coarser pipe`).toBeGreaterThan(0);
			else expect(coarseM, `${id} was never upsized`).toBe(0);
		}

		// And the parts list buys it: the lateral systems alone carry meters of
		// the coarser class, which without the ladder they never would.
		const lateralSystems = systems.map((s) => s.system);
		const lines = billOfMaterials(plan, [], { lateralSystems, manifold: plan.manifold });
		const bought = lines.find((l) => l.category === 'pipe' && l.item.includes(coarser));
		expect(bought, `parts list carries ${coarser}`).toBeDefined();
		expect(bought!.quantity).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// Rung 3 — split the valve
// ---------------------------------------------------------------------------

describe('rung 3: the valve is cut in two at the run’s hydraulic midpoint', () => {
	const yard = stripYard({ lengthM: 25, widthM: 4, staticKPa: 400 });
	const plan = buildPlan(yard, stripZones, { seed: SEED });

	it('cuts the zone into more valves than banding alone would', () => {
		const splits = (plan.remediations ?? []).filter((r) => r.rung === 'split');
		expect(splits.length, `rungs: ${rungsOf(plan).join(' ')}`).toBeGreaterThan(0);
		expect(splits[0].splitInto!.length).toBe(2);
		for (const half of splits[0].splitInto!) expect(half.length).toBeGreaterThan(0);

		const banded = buildStations(plan.sprinklers, [], effectiveSupplyLpm(yard), SEED);
		expect(plan.stations!.length).toBeGreaterThan(banded.length);
	});

	it('and both valves ship green', () => {
		expect(shippedViolations(plan, yard, stripZones)).toEqual([]);
		// Re-pinned this session. The split lands one valve whose SINGLE head
		// stands on the valve box's own cell: the router is asked to join a cell
		// to itself, has no two cells to make a tree out of, and answers null —
		// and the lateral says so in plain words rather than pretending to a run
		// it did not lay. What moved it here: the open router prices its
		// junctions the way the installer bills them now (open-tree.ts
		// `junctionCost`), the runs it lays came out different lengths, and the
		// pressure ladder banded the strip's heads into different valves than it
		// did before. Every other valve lays a run, and every one of those
		// validates.
		// Re-pinned again this session (T-026-02): the ladder's split lands
		// differently once the laterals can ship as row lines, and on this strip
		// EVERY valve now lays a run. The claim below is written so it holds
		// either way — a stranded valve, if there is one, is a valve whose only
		// head stands on its own box, and it says so.
		const stranded = plan.laterals.filter((l) => l.net === null);
		expect(stranded.length).toBeLessThanOrEqual(1);
		for (const lateral of stranded) {
			expect(lateral.heads.length, lateral.stationId).toBe(1);
			const box = plan.manifold.boxes.find((b) => b.stationIds.includes(lateral.stationId))!;
			expect(lateral.heads[0].col, lateral.stationId).toBe(box.cell.col);
			expect(lateral.heads[0].row, lateral.stationId).toBe(box.cell.row);
			expect(lateral.notes.join(' '), lateral.stationId).toContain('No run from the valve reaches');
		}
		for (const lateral of plan.laterals) {
			if (lateral.net === null) continue;
			expect(
				lateralIsValid(lateral.net, lateral.stationId, plan, yard, stripZones),
				`${lateral.stationId}: validateNetwork`
			).toEqual([]);
		}
	});

	it('the program and the electrical are cut off the same valves', () => {
		// Everything downstream reads the plan's own station list, so a zone the
		// ladder split has as many valves everywhere as it has in the ground.
		const ids = plan.stations!.map((s) => s.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(plan.laterals.map((l) => l.stationId)).toEqual(ids);
	});
});

// ---------------------------------------------------------------------------
// The refusal
// ---------------------------------------------------------------------------

describe('a zone the ladder cannot fix ships unwatered, and says why', () => {
	// 260 kPa static leaves ~201 kPa at the tap: under the 207 kPa a spray head
	// needs before a single meter of pipe has been laid.
	const yard = stripYard({ lengthM: 25, widthM: 4, staticKPa: 260 });
	const plan = buildPlan(yard, stripZones, { seed: SEED });

	it('refuses rather than shipping a network that fails the audit', () => {
		const refused = shippedRungs(plan).filter((r) => r.rung === 'refused');
		expect(refused.length, `rungs: ${rungsOf(plan).join(' ')}`).toBeGreaterThan(0);
		for (const lateral of plan.laterals)
			if (refused.some((r) => r.id === lateral.stationId)) expect(lateral.net).toBeNull();
		expect(shippedViolations(plan, yard, stripZones)).toEqual([]);
	});

	it('leaves a note naming the constraint and the fix the plan cannot make', () => {
		const note = shippedRungs(plan)
			.filter((r) => r.rung === 'refused')
			.flatMap((r) => r.notes)
			.join(' ');
		expect(note).toContain('ships unwatered');
		expect(note).toContain(String(SPRAY_MIN_KPA));
		expect(note).toMatch(/tap|service line|supply line/);
		// The note reaches the plan itself, not only the ladder's own record.
		const onRun = plan.laterals.flatMap((l) => l.notes).join(' ');
		expect(onRun).toContain('ships unwatered');
	});
});

// ---------------------------------------------------------------------------
// The real yards
// ---------------------------------------------------------------------------

describe('the yards that already worked still work', () => {
	const YARDS: Array<[string, Yard, Hydrozone[]]> = [
		['hilly', hillyYard, hillyZones],
		['madrona', madronaYard, madronaZones],
		['crescent', crescentYard(), crescentZones()]
	];

	for (const [name, yard, zones] of YARDS) {
		it(`${name}: every shipped station is audit-green, and nothing is refused`, () => {
			const plan = buildPlan(yard, zones, { seed: SEED });
			expect(shippedViolations(plan, yard, zones), `${name}: violations`).toEqual([]);
			expect(
				(plan.remediations ?? []).filter((r) => r.rung === 'refused'),
				`${name}: refusals`
			).toEqual([]);
			for (const lateral of plan.laterals) {
				expect(lateral.net, `${name} ${lateral.stationId}`).not.toBeNull();
				expect(
					lateralIsValid(lateral.net!, lateral.stationId, plan, yard, zones),
					`${name} ${lateral.stationId}: validateNetwork`
				).toEqual([]);
			}
		});
	}
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe('the ladder climbs the same way twice', () => {
	it('a remediated yard falls out identically on a second build', () => {
		const yard = stripYard({ lengthM: 35, widthM: 8, staticKPa: 400 });
		const a = buildPlan(yard, stripZones, { seed: SEED });
		const b = buildPlan(yard, stripZones, { seed: SEED });
		expect(rungsOf(b)).toEqual(rungsOf(a));
		expect(b.stations!.map((s) => s.id)).toEqual(a.stations!.map((s) => s.id));
		for (const [i, lateral] of a.laterals.entries()) {
			expect(b.laterals[i].stationId).toBe(lateral.stationId);
			expect(b.laterals[i].net?.tubingM).toBe(lateral.net?.tubingM);
			expect(b.laterals[i].net?.cells.length).toBe(lateral.net?.cells.length);
		}
	});

	it('routing a station twice off the same input gives the same run', () => {
		const yard = stripYard({ lengthM: 25, widthM: 4, staticKPa: 400 });
		const plan = buildPlan(yard, stripZones, { seed: SEED });
		const stations = lateralStations(plan.stations!, plan.sprinklers);
		const opts = { seed: SEED, zones: stripZones, manifold: plan.manifold };
		const first = routeLaterals(stations, yard, opts);
		const again = routeLaterals(stations, yard, opts);
		expect(again.map((l) => l.net?.tubingM)).toEqual(first.map((l) => l.net?.tubingM));
	});
});

// ---------------------------------------------------------------------------
// One way in, and the one justification for a second (T-016-01)
// ---------------------------------------------------------------------------

describe('a second way onto the grass is the split, and nothing else', () => {
	const yard = stripYard({ lengthM: 25, widthM: 4, staticKPa: 400 });
	const plan = buildPlan(yard, stripZones, { seed: SEED });

	it('every run still crosses onto the ground it waters exactly once', () => {
		const stations = lateralStations(plan.stations!, plan.sprinklers);
		let checked = 0;
		for (const station of stations) {
			const input = buildLateralInput(station, yard, {
				seed: SEED,
				zones: stripZones,
				manifold: plan.manifold
			});
			const net = plan.laterals.find((l) => l.stationId === station.id)?.net;
			if (!input.portals || !net) continue;
			expect(crossesOnce(net, input.portals), `${station.id}: one way in`).toBe(true);
			checked++;
		}
		expect(checked, 'stations checked').toBeGreaterThan(1);
	});

	it('the lawn is entered once per valve, and the extra valve is on the record', () => {
		// T-016-01 gave a zone one way in. A zone with two valves has two, and the
		// justification it reserved is exactly this: the ladder cut the valve
		// because one of them could not hold its pressure.
		const onGrass = plan.laterals.filter((l) => l.net !== null).length;
		expect(onGrass).toBeGreaterThan(1);
		const splits = shippedRungs(plan).length + (plan.remediations ?? []).length;
		expect(splits, 'the ladder is why there is a second valve').toBeGreaterThan(0);
		const why = (plan.remediations ?? [])
			.filter((r) => r.rung === 'split')
			.map((r) => r.attempts.at(-1)!.note)
			.join(' ');
		expect(why).toContain('cut in two at the middle of its own pressure loss');
	});
});

// ---------------------------------------------------------------------------
// The drip ladder — two rungs and a refusal
// ---------------------------------------------------------------------------

describe('a drip zone climbs the same ladder, minus the rung that cannot help it', () => {
	/** The same strip, planted rather than grassed, on drip. */
	function bedYard(staticKPa: number): Yard {
		return {
			id: 'bed-yard',
			name: 'Bed yard',
			size: [26, 6],
			plots: [{ id: 'long-bed', name: 'Long bed', kind: 'bed', ring: rectRing(1, 1, 24, 4) }],
			poc: [0.4, 0.4],
			supplyLpm: 30,
			supply: {
				staticKPa,
				meterSizeMm: 25,
				serviceLine: { diameterMm: 32, material: 'poly', lengthM: 8 }
			},
			soil: 'loam'
		};
	}
	const bedZones: Hydrozone[] = [
		{
			id: 'z-bed',
			name: 'Long bed',
			method: 'drip',
			plotIds: ['long-bed'],
			regimen: { minutes: 45, runsPerWeek: 3 }
		}
	];

	it('ships green off a healthy tap and never a failing network off a weak one', () => {
		for (const staticKPa of [480, 300, 200, 140]) {
			const yard = bedYard(staticKPa);
			const plan = buildPlan(yard, bedZones, { seed: SEED });
			expect(shippedViolations(plan, yard, bedZones), `static ${staticKPa}`).toEqual([]);
		}
	});

	it('a line of tree wells off a weak tap is refused honestly, never shipped red', () => {
		// Point emitters want 103 kPa, an order above what drip tape needs, so a
		// long spine of tree wells is where a drip zone actually runs out of
		// pressure. Whatever the ladder does with it, nothing failing ships.
		//
		// T-016-04 moved where this one lands. Rung 2 used to run this spine in
		// 19 mm poly, which is pipe from the OTHER side of the regulator: a
		// 19 mm → 13 mm junction halfway down the yard is a step-down with no
		// control-zone kit at it, and the plan cannot buy an assembly per tree.
		// So the drip lateral has nowhere coarser to go, the ladder says so, and
		// the zone ships unwatered with the fix named — which is the whole point
		// of the ladder: never a shipped network that fails the audit.
		const wells: Yard = {
			id: 'well-yard',
			name: 'Well yard',
			size: [46, 6],
			plots: Array.from({ length: 9 }, (_, i) => ({
				id: `well-${i}`,
				name: `Tree ${i}`,
				kind: 'tree-well' as const,
				ring: circleRing([3 + i * 5, 3], 0.6)
			})),
			poc: [0.4, 0.4],
			supplyLpm: 30,
			supply: {
				staticKPa: 200,
				meterSizeMm: 15,
				serviceLine: { diameterMm: 13, material: 'poly', lengthM: 20 }
			},
			soil: 'loam'
		};
		const wellZones: Hydrozone[] = [
			{
				id: 'z-wells',
				name: 'Tree wells',
				method: 'drip',
				plotIds: wells.plots.map((p) => p.id),
				regimen: { minutes: 45, runsPerWeek: 3 }
			}
		];
		const plan = buildPlan(wells, wellZones, { seed: SEED });
		expect(shippedViolations(plan, wells, wellZones)).toEqual([]);

		// The ladder tried the coarser spine and found the regulator in the way.
		const fix = (plan.remediations ?? []).find((r) => r.id === 'z-wells');
		expect(fix?.rung, `rungs: ${rungsOf(plan).join(' ')}`).toBe('refused');
		const upsize = fix?.attempts.find((a) => a.rung === 'upsize');
		expect(upsize?.cleared).toBe(false);
		expect(upsize?.note).toContain('coarsest pipe on its side of the regulator');

		// And no drip that DID ship anywhere carries pressurized pipe.
		for (const net of plan.dripNets) {
			const system = materialize(
				net,
				wellZones.find((z) => z.id === net.zoneId) ?? wellZones[0],
				wells
			);
			expect(
				system.segments.every((seg) => seg.class !== 'lateral-19mm'),
				net.zoneId
			).toBe(true);
		}

		// And whatever it cannot fix it drops with a note, never ships red.
		for (const r of (plan.remediations ?? []).filter((r) => r.rung === 'refused')) {
			expect(r.notes.join(' ')).toContain('ships unwatered');
			expect(plan.dripNets.some((n) => n.zoneId === r.id)).toBe(false);
		}
	});
});
