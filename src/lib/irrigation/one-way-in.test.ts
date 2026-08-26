/**
 * One way in (T-016-01): a zone's supply crosses onto the ground it waters at
 * one cell, and branches once it is inside.
 *
 * The render this ticket was written against showed two and three near-parallel
 * runs walking into the same lawn — one approach per cluster of heads, each
 * breaking the turf on its own. An installer brings one pipe across the edge of
 * the grass and tees off inside it. So the crossing is chosen before the run is
 * routed (portals.ts) and enforced by the router (steiner.ts) rather than hoped
 * for afterwards.
 *
 * What is checked here:
 *
 * - the portal is the cell the criterion names — hops from the valve plus the
 *   worst path from the portal to anything thirsty inside, ties to the lowest
 *   row-major cell — and the gate refuses every other way in while leaving the
 *   way OUT free;
 * - every supply network on all three yards crosses into each piece of its
 *   zone's ground at most once, with nothing falling back to "crosses wherever
 *   it must";
 * - no network lays two of its own runs within a cell of each other for more
 *   than three meters, checked on the sample yard's back lawn and on the fence
 *   bed's supply;
 * - what the rule costs, run by run, against the same run laid with the rule
 *   off. Read the cost describe() below before changing anything: a run that
 *   already crossed once is shipped untouched, and the runs the rule actually
 *   moves come out DEARER rather than cheaper — the ticket asked for one portal
 *   to cost nothing and on these yards it does not, so the ceiling is pinned
 *   here to keep that a decision rather than a drift.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, dripInputFor } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import {
	OUTSIDE,
	SEALED_AREA,
	boundaryCrossings,
	crossesOnce,
	crossingsByArea,
	gateAllows,
	planPortals,
	portalGateFor,
	withoutGate,
	zoneAreas
} from './portals';
import { routeSupply } from './steiner';
import { selfParallelStretches } from './taut';
import { diggableMask } from './keep-out';
import { trenchGrid } from './manifold';
import { installerScore, laidM, validateNetwork } from './wfc';
import { buildLateralInput, lateralStations, materializeLaterals } from './laterals';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { auditLateral } from './hydraulic-audit';
import { pointInRing, rectRing } from './geometry';
import type { DripInput } from './wfc';
import type { DripNetwork, Hydrozone, IrrigationPlan, Vec2, Yard } from './types';

const SEED = 7;

/** How long two runs of one network may lie within a cell of each other. */
const PARALLEL_LIMIT_M = 3;

// ---------------------------------------------------------------------------
// The ground a zone owns, and the one cell it is entered at
// ---------------------------------------------------------------------------

/** Open ground with one square lawn in the middle of it and a tap at the corner. */
function lawnYard(): Yard {
	return {
		id: 'y-one-way',
		name: 'One lawn',
		size: [10, 10],
		plots: [{ id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(3, 3, 4, 4) }],
		poc: [0.25, 0.25],
		supplyLpm: 20,
		soil: 'loam'
	};
}

const lawnZone: Hydrozone = {
	id: 'z-lawn',
	name: 'Lawn',
	method: 'spray',
	plotIds: ['lawn'],
	regimen: { minutes: 10, runsPerWeek: 3 }
};

/** A solver input over a yard: one cell per half meter, the tap at band 0. */
function inputOver(
	yard: Yard,
	source: { col: number; row: number },
	emitters: Array<{ col: number; row: number }>
): DripInput {
	const grid = trenchGrid(yard, 0.5);
	return {
		zoneId: 'z-lawn',
		grid,
		passable: diggableMask(grid, yard),
		source,
		emitters,
		maxBands: 200,
		emitterLph: 4
	};
}

describe('the ground a zone owns', () => {
	it('is one area where the pipe can get around inside it, and two where it cannot', () => {
		const yard = lawnYard();
		const grid = trenchGrid(yard, 0.5);
		const passable = diggableMask(grid, yard);
		expect(zoneAreas(grid, passable, yard, ['lawn']).count).toBe(1);

		// The same lawn with a paved walk down the middle of it: two pieces of
		// ground, and honestly two pipes.
		const split: Yard = {
			...yard,
			plots: [
				...yard.plots,
				{ id: 'walk', name: 'Walk', kind: 'paving', ring: rectRing(4.5, 3, 1, 4) }
			]
		};
		const splitAreas = zoneAreas(grid, diggableMask(grid, split), split, ['lawn']);
		expect(splitAreas.count).toBe(2);
		// The walk itself belongs to neither: nothing may be dug there at all.
		for (const col of [9, 10]) expect(splitAreas.areaOf[6 * grid.cols + col]).toBe(OUTSIDE);
	});

	it('leaves the ground outside every one of the zone’s plots alone', () => {
		const yard = lawnYard();
		const grid = trenchGrid(yard, 0.5);
		const areas = zoneAreas(grid, diggableMask(grid, yard), yard, ['lawn']);
		expect(areas.areaOf[0]).toBe(OUTSIDE);
		let inside = 0;
		for (const a of areas.areaOf) if (a !== OUTSIDE) inside++;
		// A 4 x 4 m lawn on a half-meter raster: 8 x 8 cells.
		expect(inside).toBe(64);
	});
});

describe('choosing the one way in', () => {
	const yard = lawnYard();
	const grid = trenchGrid(yard, 0.5);
	const cols = grid.cols;
	const areas = zoneAreas(grid, diggableMask(grid, yard), yard, ['lawn']);

	it('takes the cell that minimizes getting there plus getting round inside', () => {
		// One head at the far corner of the lawn. The valve is at the yard's
		// north-west corner, so the nearest corner of the grass is the cheapest
		// approach and the diagonally opposite head is the longest walk from it.
		const source = { col: 0, row: 0 };
		const far = { col: 13, row: 13 };
		const gate = planPortals(inputOver(yard, source, [far]), areas);
		const choice = gate.choices[0];
		expect(choice.area).toBe(1);

		// Every candidate the criterion allows, scored the way the criterion
		// says: the pick is the lowest score, and no other cell beats it.
		const chosen = choice.row * cols + choice.col;
		expect(gate.portalOf[1]).toBe(chosen);
		expect(choice.approachCells + choice.worstInAreaCells).toBeGreaterThan(0);
		expect(choice.why).toContain('cells from the valve to the edge');

		// The near corner of the lawn (6,6) is the first cell of the area in
		// row-major order and the shortest approach; the head is 14 cells away
		// from it inside the grass. Anything further in costs more to reach and
		// saves less inside, so the corner wins outright.
		expect(choice.col).toBe(6);
		expect(choice.row).toBe(6);
		expect(choice.approachCells).toBe(12);
		expect(choice.worstInAreaCells).toBe(14);
	});

	it('breaks a tie by the lowest row-major cell', () => {
		// A lawn one cell deep, with the one thing it waters at its west end and
		// the valve up above its east end. Sliding the entry a cell west along
		// that edge buys a cell of walking inside and costs a cell of walking to
		// it: every cell from the west end to below the valve scores the same.
		// The rule says the lowest row-major cell takes a tie, which is the west
		// end itself.
		const strip: Yard = {
			...yard,
			plots: [{ id: 'lawn', name: 'Strip', kind: 'lawn', ring: rectRing(3, 3, 3, 0.5) }]
		};
		const stripAreas = zoneAreas(grid, diggableMask(grid, strip), strip, ['lawn']);
		expect(stripAreas.count).toBe(1);
		const input = inputOver(strip, { col: 9, row: 0 }, [{ col: 6, row: 6 }]);
		const gate = planPortals(input, stripAreas);
		const portal = gate.portalOf[1];
		expect(portal).toBe(6 * cols + 6);
		expect(gate.choices[0].approachCells + gate.choices[0].worstInAreaCells).toBe(9);
		// The three cells east of it score the same and lost only on index.
		for (const col of [7, 8, 9]) expect(stripAreas.areaOf[6 * cols + col]).toBe(1);
		// Same answer on a second call: nothing here reads a clock or an rng.
		expect(
			planPortals(inputOver(strip, { col: 9, row: 0 }, [{ col: 6, row: 6 }]), stripAreas)
				.portalOf[1]
		).toBe(portal);
	});

	it('seals ground the zone waters nothing in, and says so', () => {
		// No emitters inside the lawn at all: the run has no business on the
		// grass, so the gate shuts it rather than picking a way in.
		const gate = planPortals(inputOver(yard, { col: 0, row: 0 }, [{ col: 19, row: 19 }]), areas);
		expect(gate.portalOf[1]).toBe(SEALED_AREA);
		expect(gate.choices[0].why).toContain('nothing in this area wants water');
	});

	it('lets the pipe out anywhere and back in nowhere', () => {
		const gate = planPortals(inputOver(yard, { col: 0, row: 0 }, [{ col: 13, row: 13 }]), areas);
		const portal = gate.portalOf[1];
		const outside = portal - 1 - cols; // the cell the approach arrives from
		expect(areas.areaOf[outside]).toBe(OUTSIDE);

		// In at the portal: yes. In anywhere else on that edge: no.
		expect(gateAllows(gate, outside, portal)).toBe(true);
		const elsewhere = portal + 2 * cols;
		expect(areas.areaOf[elsewhere]).toBe(1);
		expect(gateAllows(gate, elsewhere - cols * 0 - 1, elsewhere)).toBe(false);
		// Out is free wherever the run reaches the edge — a head standing on the
		// lip of the lawn is fed, not walked around.
		expect(gateAllows(gate, elsewhere, elsewhere - 1)).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// The yards: enforced, not hoped
// ---------------------------------------------------------------------------

/** Every supply network of one plan, with the zone whose ground it crosses. */
function zoneSupply(
	plan: IrrigationPlan,
	zones: readonly Hydrozone[]
): Array<{ label: string; zone: Hydrozone; net: DripNetwork }> {
	const out: Array<{ label: string; zone: Hydrozone; net: DripNetwork }> = [];
	for (const lateral of plan.laterals) {
		const zone = zones.find((z) => z.id === lateral.zoneId);
		if (zone && lateral.net) out.push({ label: lateral.stationId, zone, net: lateral.net });
	}
	for (const net of plan.dripNets) {
		const zone = zones.find((z) => z.id === net.zoneId);
		if (zone) out.push({ label: `drip ${net.zoneId}`, zone, net });
	}
	return out;
}

/** The areas a network's own grid cuts its zone's ground into. */
function areasFor(yard: Yard, zone: Hydrozone, net: DripNetwork) {
	return zoneAreas(net.grid, diggableMask(net.grid, yard), yard, zone.plotIds);
}

/** Cells of a network standing inside one area. */
function cellsInArea(net: DripNetwork, areaOf: Int32Array, area: number): number {
	const { cols } = net.grid;
	let n = 0;
	for (const cell of net.cells) if (areaOf[cell.row * cols + cell.col] === area) n++;
	return n;
}

const YARDS: Array<[string, Yard, Hydrozone[]]> = [
	['the sample yard', sampleYard, [...sampleZones]],
	['the Madrona yard', madronaYard, [...madronaZones]],
	['the crescent yard', crescentYard(), crescentZones()]
];

describe('every zone is entered once', () => {
	for (const [name, yard, zones] of YARDS) {
		const plan = buildPlan(yard, zones, { seed: SEED });

		it(`${name}: one way into each piece of ground a supply run waters`, () => {
			const supply = zoneSupply(plan, zones);
			expect(supply.length).toBeGreaterThan(0);
			for (const { label, zone, net } of supply) {
				const areas = areasFor(yard, zone, net);
				const crossings = crossingsByArea(net, {
					areaOf: areas.areaOf,
					portalOf: new Int32Array(areas.count + 1),
					choices: [],
					notes: []
				});
				for (let area = 1; area <= areas.count; area++) {
					// Exactly one where the run has pipe on that ground, none where it
					// stays off it — never two.
					const inside = cellsInArea(net, areas.areaOf, area);
					expect(crossings[area], `${name} ${label}: ways into area ${area}`).toBe(
						inside > 0 ? 1 : 0
					);
				}
			}
		});

		it(`${name}: no run gave up and crossed wherever it liked`, () => {
			for (const { label, net } of zoneSupply(plan, zones))
				expect(
					net.notes.filter((note) => note.includes('crosses wherever it must')),
					`${name} ${label}`
				).toEqual([]);
		});

		it(`${name}: every run is still a valid tree`, () => {
			const stations = lateralStations(
				buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard), SEED),
				plan.sprinklers
			);
			for (const station of stations) {
				const lateral = plan.laterals.find((l) => l.stationId === station.id)!;
				if (!lateral.net) continue;
				const input = buildLateralInput(station, yard, {
					seed: SEED,
					manifold: plan.manifold,
					zones
				});
				expect(validateNetwork(lateral.net, input, yard), `${name} ${station.id}`).toEqual([]);
			}
			for (const zone of zones) {
				const net = plan.dripNets.find((d) => d.zoneId === zone.id);
				if (!net) continue;
				const input = dripInputFor(plan, net, { seed: SEED })!;
				expect(validateNetwork(net, input, yard), `${name} ${zone.id}`).toEqual([]);
			}
		});
	}
});

describe('the portal a station is routed under', () => {
	it('is on the boundary of its own zone, and the run crosses there', () => {
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const stations = lateralStations(
			buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(sampleYard), SEED),
			plan.sprinklers
		);
		let checked = 0;
		for (const station of stations) {
			const input = buildLateralInput(station, sampleYard, {
				seed: SEED,
				manifold: plan.manifold,
				zones: sampleZones
			});
			const gate = input.portals;
			expect(gate, `${station.id}: carries a gate`).toBeDefined();
			const net = plan.laterals.find((l) => l.stationId === station.id)?.net;
			if (!gate || !net) continue;
			expect(crossesOnce(net, gate), `${station.id}: crosses once`).toBe(true);
			for (const crossing of boundaryCrossings(net, gate.areaOf)) {
				const portal = gate.portalOf[crossing.area];
				const cell = crossing.row * input.grid.cols + crossing.col;
				// Either the run was held to the portal, or it obeyed the rule on
				// its own and was left where it landed.
				expect(gate.areaOf[cell], `${station.id}: crossing inside area`).toBe(crossing.area);
				expect(crossing.edges, `${station.id}: one pipe through the cut`).toBe(1);
				if (portal >= 0 && net.notes.some((n) => n.startsWith('laid again under that rule')))
					expect(cell, `${station.id}: crossed at its portal`).toBe(portal);
			}
			checked++;
		}
		expect(checked, 'stations checked').toBeGreaterThan(2);
	});

	it('falls out the same way twice', () => {
		const a = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const b = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		for (const [i, lateral] of a.laterals.entries()) {
			const other = b.laterals[i];
			expect(lateral.net?.cells.length).toBe(other.net?.cells.length);
			expect(lateral.net?.tubingM).toBe(other.net?.tubingM);
		}
	});
});

// ---------------------------------------------------------------------------
// One network beside itself
// ---------------------------------------------------------------------------

describe('a network never runs beside itself for long', () => {
	const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });

	it('the back lawn: no two runs within a cell for more than 3 m', () => {
		const back = plan.laterals.filter((l) => l.zoneId === 'z-back' && l.net);
		expect(back.length).toBeGreaterThan(1);
		for (const lateral of back) {
			const stretches = selfParallelStretches(lateral.net!, { yard: sampleYard });
			const worst = stretches[0]?.meters ?? 0;
			expect(worst, `${lateral.stationId}: worst parallel stretch`).toBeLessThanOrEqual(
				PARALLEL_LIMIT_M
			);
		}
	});

	it('the fence bed: its SUPPLY never doubles back, whatever the bed does inside', () => {
		const bed = plan.dripNets.find((d) => d.zoneId === 'z-bed')!;
		const ring = sampleYard.plots.find((p) => p.id === 'fence-bed')!.ring;
		// The bed's own lattice is meant to lie beside itself — that is what a
		// serpentine dripline is. The question is about the pipe getting there.
		const supply = selfParallelStretches(bed, {
			yard: sampleYard,
			keep: (p: Vec2) => !pointInRing(p, ring)
		});
		expect(supply[0]?.meters ?? 0).toBeLessThanOrEqual(PARALLEL_LIMIT_M);
		// And the measure is not simply blind: inside the bed it finds the
		// lattice's own parallel runs.
		expect(selfParallelStretches(bed, { yard: sampleYard })[0].meters).toBeGreaterThan(
			PARALLEL_LIMIT_M
		);
	});

	it('holds on the other two yards as well', () => {
		for (const [name, yard, zones] of YARDS.slice(1)) {
			const other = buildPlan(yard, zones, { seed: SEED });
			for (const lateral of other.laterals) {
				if (!lateral.net) continue;
				const worst = selfParallelStretches(lateral.net, { yard })[0]?.meters ?? 0;
				expect(worst, `${name} ${lateral.stationId}`).toBeLessThanOrEqual(PARALLEL_LIMIT_M);
			}
		}
	});
});

// ---------------------------------------------------------------------------
// What the rule costs
// ---------------------------------------------------------------------------

/**
 * The ticket asked for one portal to cost nothing — "one portal should never
 * cost more than three". On these yards it does not come out that way, and the
 * numbers below are the evidence rather than a target.
 *
 * Where a run already crossed once of its own accord — most of them — the rule
 * changes nothing at all, because a run is laid free first and only held to its
 * portal when it walked in twice (steiner.ts). Where it did walk in twice, the
 * single entry is DEARER: the second entry was not a redundant approach, it was
 * a cheaper tree, and `installerScore` has no term for cutting into a lawn
 * twice. The sample yard's front lawn is the worst of it.
 */
describe('what one way in costs, against the same run with the rule off', () => {
	/** Every station of a yard, as the input that lays it. */
	function stationInputs(yard: Yard, zones: Hydrozone[]) {
		const plan = buildPlan(yard, zones, { seed: SEED });
		const stations = lateralStations(
			buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard), SEED),
			plan.sprinklers
		);
		return stations.map((station) => ({
			label: station.id,
			input: buildLateralInput(station, yard, { seed: SEED, manifold: plan.manifold, zones })
		}));
	}

	/** One station laid twice: free of the rule, and held to it. */
	function bothWays(input: DripInput) {
		const gate = input.portals!;
		const free = routeSupply(withoutGate(input), { tubing: 'lateral-19mm' });
		const shipped = routeSupply(input, { tubing: 'lateral-19mm' });
		return { gate, free, shipped };
	}

	it('a run that already crossed once is shipped untouched', () => {
		let untouched = 0;
		for (const [name, yard, zones] of YARDS)
			for (const { label, input } of stationInputs(yard, zones)) {
				const { gate, free, shipped } = bothWays(input);
				expect(free, `${name} ${label}: routed free`).not.toBeNull();
				if (!crossesOnce(free!, gate)) continue;
				// Laid free it already came onto the grass once, so the rule has
				// nothing to say and the run ships exactly as it landed.
				expect(laidM(shipped!), `${name} ${label}: meters`).toBeCloseTo(laidM(free!), 9);
				expect(shipped!.fittings, `${name} ${label}: fittings`).toEqual(free!.fittings);
				expect(installerScore(shipped!), `${name} ${label}: score`).toBeCloseTo(
					installerScore(free!),
					9
				);
				untouched++;
			}
		expect(untouched, 'runs the rule left alone').toBeGreaterThan(0);
	});

	it('a run it moves crosses once, and stays inside half again of what it was', () => {
		let moved = 0;
		for (const [name, yard, zones] of YARDS)
			for (const { label, input } of stationInputs(yard, zones)) {
				const { gate, free, shipped } = bothWays(input);
				if (!free || crossesOnce(free, gate)) continue;
				expect(shipped, `${name} ${label}: routed under the rule`).not.toBeNull();
				expect(crossesOnce(shipped!, gate), `${name} ${label}: crosses once now`).toBe(true);
				// It costs meters. The sample yard's z-front-s3 is the worst of the
				// three yards at about 1.44x, and half again is a wall: past it
				// something has gone wrong rather than merely dear.
				expect(
					installerScore(shipped!),
					`${name} ${label}: score against the free run`
				).toBeLessThanOrEqual(installerScore(free) * 1.5);
				moved++;
			}
		expect(moved, 'runs the rule moved').toBeGreaterThan(0);
	});

	it('the sample yard, network by network', () => {
		const shipped = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const control = buildPlan(sampleYard, [...sampleZones], { seed: SEED, portals: false });
		const moved = new Map<string, [number, number]>();
		for (const { label, net } of zoneSupply(shipped, sampleZones)) {
			const before = zoneSupply(control, sampleZones).find((c) => c.label === label);
			if (!before) continue;
			const was = installerScore(before.net);
			const now = installerScore(net);
			if (Math.abs(was - now) > 1e-9) moved.set(label, [was, now]);
		}
		// Five station runs move on this yard: the three the render showed walking
		// into the front lawn more than once, and two on the back lawn that a run
		// planned in the open (T-019-01) now also walks into twice — a route
		// chosen on true distances cuts the corner of a lawn where a rectilinear
		// one stepped round it, so the rule has more to hold.
		//
		// Re-pinned this session: z-back-s3 dropped off the list. Junctions now
		// settle on the installer's bill rather than on the Fermat point
		// (open-tree.ts `junctionCost`), and the trunk that valve gets is
		// straight enough to come onto its lawn once on its own — so holding it
		// to one way in costs it nothing and its score does not move.
		//
		// Re-pinned again this session (T-026-02): z-front-s1 dropped off in its
		// turn. That valve now ships as ROW LINES — one pull down each row of
		// heads the layout laid, with the header on their near ends — and a comb
		// like that comes onto its lawn once by construction, so holding it to
		// one way in costs it nothing either.
		//
		// Re-pinned again this session (T-026-03): z-back-s3 and z-front-s1 are
		// back. The open planner now knows where the ground is already open
		// (freespace.ts `TRENCH_FOLLOW_FACTOR`) and the sharing credit is capped
		// at what digging the run's own meters would come to (wfc.ts
		// `SHARED_CREDIT_CAP_PER_DUG_M`), so both valves are laid on a different
		// bill from the one they were laid on last session and the portal has
		// something to hold again. Six of the yard's six station runs move; what
		// this pin is for is noticing that the SET moved, not defending any
		// particular member of it.
		//
		// Re-pinned again this session (T-026-04): z-back-s3 drops off once more.
		// Its open plan cut that lawn on five separate bearings against the grid
		// comb's two, and a bearing is now a re-sight somebody pays for
		// (passes.ts `BEARING_FAMILY_COST`) — so the comb ships, and a comb comes
		// onto its lawn once by construction with nothing left for the portal to
		// hold.
		const stations = [...moved].filter(([label]) => !label.startsWith('drip '));
		expect(stations.map(([label]) => label).sort()).toEqual([
			'z-back-s1',
			'z-back-s2',
			'z-front-s1',
			'z-front-s2',
			'z-front-s3'
		]);
		// A run held to one way in gets dearer, and the wall is that it stays
		// within about half again of the run that walked in wherever it liked —
		// past that something has gone wrong rather than merely dear. (It was a
		// third until T-023-01: the free run got CHEAPER — a lateral held
		// straight past its heads by their swing pipe lays less pipe — so the
		// same absolute price of crossing once reads as a bigger share of a
		// smaller number. The worst here is z-front-s3 at about 1.41.)
		// There used to be exemptions from "dearer", and they were exemptions
		// worth naming: since T-024-02 two SHAPES compete for every lateral, and
		// where the portal changed which of them won, the rule had not made the
		// run dearer — it had made a different layout the cheaper one.
		//
		// Re-pinned this session: there are none left. Junctions now settle on
		// the installer's bill rather than on the Fermat point (open-tree.ts
		// `junctionCost`), the free-space tree came back straight enough to beat
		// the trident outright on every lateral this yard has, and z-back-s3 —
		// the other exemption, where the portal steered the greedy build into a
		// cheaper basin — stopped moving at all. So the rule costs something on
		// every run it touches, and nothing anywhere else, which is the plainest
		// shape this claim has ever had.
		// Re-pinned this session (T-026-03): one run comes out CHEAPER for being
		// held, and it is named here rather than waved through. z-back-s3 lays
		// the same 24.06 m either way — the gate steers the greedy build into a
		// basin the free run never found, and the chain of cells under that same
		// pipe carries a fitting less. The rule did not make that run dearer, so
		// "dearer" is asked of every run it did; the ceiling is asked of all of
		// them.
		//
		// Re-pinned again this session (T-026-04): the one that comes out cheaper
		// is z-front-s1 rather than z-back-s3. z-back-s3 ships as a grid comb now
		// that a bearing costs something (passes.ts `BEARING_FAMILY_COST`), and a
		// comb comes onto its lawn once whatever the portal says — so it stopped
		// moving at all, and the run the gate steers into a cheaper basin is the
		// front lawn's first valve instead. The claim is unchanged: where the
		// rule made a run dearer it is asked to have, and where it did not it is
		// named.
		const gotCheaper = stations
			.filter(([, [was, now]]) => now < was)
			.map(([label]) => label)
			.sort();
		expect(gotCheaper).toEqual(['z-front-s1']);
		for (const [label, [was, now]] of stations) {
			if (!gotCheaper.includes(label))
				expect(now, `${label} got dearer, not cheaper`).toBeGreaterThan(was);
			expect(now, `${label} stayed inside half again`).toBeLessThanOrEqual(was * 1.45);
		}
		// The drip zones are not held to the rule by their own routing — an
		// emitter field is the solver's job either way — so where one of them
		// moves at all it is because the trench the yard shares moved under it.
		// That is the sequencing, not the price of one way in.
	});
});

// ---------------------------------------------------------------------------
// Nothing downstream broke
// ---------------------------------------------------------------------------

describe('the plan still holds together', () => {
	it('the sample yard’s laterals still pass the hydraulic audit off a healthy valve', () => {
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const systems = plan.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, sampleYard));
		expect(systems.length).toBeGreaterThan(0);
		for (const system of systems)
			expect(auditLateral(system, sampleYard, 400).violations).toEqual([]);
	});

	it('the Madrona and crescent yards still route every zone', () => {
		for (const [name, yard, zones] of YARDS.slice(1)) {
			const plan = buildPlan(yard, zones, { seed: SEED });
			for (const lateral of plan.laterals)
				expect(lateral.net, `${name} ${lateral.stationId}`).not.toBeNull();
			expect(plan.dripNets.length, `${name}: drip zones routed`).toBe(
				zones.filter((z) => z.method === 'drip').length
			);
		}
	});

	it('a station routed with no zones in hand still knows its own ground', () => {
		// A caller holding only stations — no zone list — falls back to the plots
		// its heads stand in, and still crosses onto them once.
		const plan = buildPlan(sampleYard, [...sampleZones], { seed: SEED });
		const stations = lateralStations(
			buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(sampleYard), SEED),
			plan.sprinklers
		);
		const bare = buildLateralInput(stations[0], sampleYard, {
			seed: SEED,
			manifold: plan.manifold
		});
		expect(bare.portals).toBeDefined();
		expect(bare.portals!.areaOf.some((a) => a !== OUTSIDE)).toBe(true);
	});

	it('turning the rule off gives the planner back exactly as it was', () => {
		const off = buildPlan(sampleYard, [...sampleZones], { seed: SEED, portals: false });
		for (const lateral of off.laterals) {
			expect(lateral.net).not.toBeNull();
			expect(lateral.net!.notes.some((n) => n.includes('one way in'))).toBe(false);
		}
	});
});

describe('the gate a run is handed', () => {
	it('is absent where the zone owns no diggable ground on the grid', () => {
		const yard = lawnYard();
		const input = inputOver(yard, { col: 0, row: 0 }, [{ col: 13, row: 13 }]);
		expect(portalGateFor(input, yard, ['no-such-plot'])).toBeNull();
		expect(portalGateFor(input, yard, ['lawn'])).not.toBeNull();
	});

	it('says in plain words how many pieces of ground the zone is', () => {
		const yard = lawnYard();
		const gate = portalGateFor(
			inputOver(yard, { col: 0, row: 0 }, [{ col: 13, row: 13 }]),
			yard,
			lawnZone.plotIds
		)!;
		expect(gate.notes.join(' ')).toContain('waters 1 area');
	});
});
