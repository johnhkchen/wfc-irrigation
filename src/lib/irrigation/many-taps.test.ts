/**
 * T-025-01 — many taps.
 *
 * A yard used to have one tap and one connected piece of ground. A
 * concrete-partitioned lot has neither: a bib per pocket of dirt, and a slab
 * between the pockets that no pipe and no wire crosses. So the planner stops
 * planning "the yard" and starts planning each ISLAND of diggable ground on
 * its own — its own tap, its own valves, its own timer, its own everything.
 *
 * What these tests hold:
 *
 * - **The islands are the mask's own components.** `islands()` is a connected-
 *   components pass over `diggableMask` and nothing cleverer, so what counts as
 *   one pocket is exactly what a trencher would find.
 * - **Two islands ship two systems, each whole alone.** Each one re-validates
 *   from first principles, steps its pressure down exactly once at its own kit,
 *   and passes the walk-through — asked as a plan, because that is what it is.
 * - **Nothing crosses.** Not by rule: by construction. There are no diggable
 *   cells between the islands, so a run leaving one bib cannot arrive at the
 *   other, and every laid point is re-asked anyway.
 * - **A patch with no tap is refused out loud**, not planned badly and not
 *   quietly dropped.
 * - **A one-island yard is the yard it always was.** Every shipped fixture goes
 *   down the path it went down before there were islands, which is the
 *   regression gate for the whole ticket.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, dripInputFor } from './plan';
import { validateNetwork } from './wfc';
import { materialize } from './materialize';
import { materializeLaterals } from './laterals';
import { billOfMaterials, CONTROL_ZONE_ITEM } from './bom';
import { stepDowns, validatePressureDomains } from './pressure';
import { planHeadworks } from './headworks';
import { electricalBom, electricalByIsland, planElectrical } from './electrical';
import { HOSE_END_TIMER, HOSE_END_TIMER_ITEM } from './components';
import { auditPlan } from './audit';
import { auditDrip } from './hydraulic-audit';
import { blastRadiusByIsland, blastRadiusLines } from './repair';
import { DEFAULT_WINDOW, programsByIsland } from './program';
import { trenchGrid } from './manifold';
import { rectRing } from './geometry';
import { diggableMask } from './keep-out';
import { yardAtTap, yardTaps } from './supply';
import {
	cutZones,
	islandAt,
	islands,
	islandsOf,
	isPartitioned,
	nearestTapTo,
	noWaterNote,
	offIsland
} from './islands';
import type { Hydrozone, IrrigationPlan, IslandSystem, Plot, Tap, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

// ---------------------------------------------------------------------------
// A lot cut in two by its own path
// ---------------------------------------------------------------------------

/** The main tap on the west side of the slab. */
const MAIN_TAP: Tap = { at: [1, 6], kind: 'main-tap', flowLpm: 30, pressureKPa: 300 };
/** The bib on the east side of it, on a branch of the house plumbing. */
const EAST_BIB: Tap = { at: [19, 6], kind: 'hose-bib', flowLpm: 20, pressureKPa: 250 };

/**
 * Twenty meters by twelve, with a two-meter concrete path down the middle from
 * fence to fence. A bed on each side of it, and a tap on each side of it.
 *
 * The path is what makes this a two-island yard: it runs the full height, so
 * there is no way round it and no diggable cell that touches both sides.
 */
function splitYard(taps: Tap[] = [MAIN_TAP, EAST_BIB]): Yard {
	return {
		id: 'y-split',
		name: 'The split lot',
		size: [20, 12],
		poc: MAIN_TAP.at,
		supplyLpm: MAIN_TAP.flowLpm,
		soil: 'loam',
		taps,
		plots: [
			{ id: 'the-path', name: 'The path', kind: 'paving', ring: rectRing(9, 0, 2, 12) },
			{ id: 'west-bed', name: 'West bed', kind: 'bed', ring: rectRing(2, 3, 5, 6) },
			{ id: 'east-bed', name: 'East bed', kind: 'bed', ring: rectRing(13, 3, 5, 6) }
		]
	};
}

function splitZones(): Hydrozone[] {
	return [
		{
			id: 'z-west',
			name: 'West bed',
			method: 'drip',
			plotIds: ['west-bed'],
			regimen: { minutes: 45, runsPerWeek: 3 }
		},
		{
			id: 'z-east',
			name: 'East bed',
			method: 'drip',
			plotIds: ['east-bed'],
			regimen: { minutes: 45, runsPerWeek: 3 }
		}
	];
}

/** One zone straddling the path — the case that has to be cut in two. */
function straddlingZone(): Hydrozone {
	return {
		id: 'z-herbs',
		name: 'Herb bed',
		method: 'drip',
		plotIds: ['west-bed', 'east-bed'],
		regimen: { minutes: 45, runsPerWeek: 3 }
	};
}

// ---------------------------------------------------------------------------
// Taps, plural
// ---------------------------------------------------------------------------

describe('Yard.taps', () => {
	it('gives a yard that names no taps the single main tap it always had', () => {
		const taps = yardTaps(sampleYard);
		expect(taps).toHaveLength(1);
		expect(taps[0].at).toEqual(sampleYard.poc);
		expect(taps[0].kind).toBe('main-tap');
		expect(taps[0].flowLpm).toBeGreaterThan(0);
		expect(taps[0].pressureKPa).toBeGreaterThan(0);
	});

	it('reads a named list back as it was written, main tap first', () => {
		const yard = splitYard();
		expect(yardTaps(yard)).toEqual([MAIN_TAP, EAST_BIB]);
		expect(yardTaps(yard)[0].at).toEqual(yard.poc);
	});

	it('plans one island off its own bib — flow and pressure follow the tap', () => {
		const yard = splitYard();
		const asBib = yardAtTap(yard, EAST_BIB);
		expect(asBib.poc).toEqual(EAST_BIB.at);
		expect(asBib.supplyLpm).toBe(EAST_BIB.flowLpm);
		expect(yardTaps(asBib)).toEqual([EAST_BIB]);
		// The GROUND is untouched — the same plots, the same keep-outs. That is
		// what keeps the islands apart, so it is the thing that must not move.
		expect(asBib.plots).toBe(yard.plots);
		expect(asBib.keepOuts).toBe(yard.keepOuts);
		expect(asBib.size).toBe(yard.size);
	});
});

// ---------------------------------------------------------------------------
// The islands themselves
// ---------------------------------------------------------------------------

describe('islands', () => {
	const yard = splitYard();
	const grid = trenchGrid(yard);
	const map = islands(grid, yard);

	it('finds one pocket per side of the path, and nothing in the path', () => {
		expect(map.list).toHaveLength(2);
		const [west, east] = map.list;
		expect(west.id).toBe('island-1');
		expect(east.id).toBe('island-2');
		expect(west.centroid[0]).toBeLessThan(9);
		expect(east.centroid[0]).toBeGreaterThan(11);
	});

	it('accounts for every diggable cell exactly once', () => {
		const mask = diggableMask(grid, yard);
		const diggable = mask.reduce((n, v) => n + v, 0);
		expect(map.list.reduce((n, i) => n + i.cells, 0)).toBe(diggable);
		for (let i = 0; i < mask.length; i++) {
			if (mask[i]) expect(map.at[i]).toBeGreaterThanOrEqual(0);
			else expect(map.at[i]).toBe(-1);
		}
	});

	it('puts each tap on the island it stands on', () => {
		expect(map.tapIslands).toEqual(['island-1', 'island-2']);
		expect(map.list[0].tapIndexes).toEqual([0]);
		expect(map.list[1].tapIndexes).toEqual([1]);
	});

	it('never joins two pockets that only touch at a corner', () => {
		// A checkerboard of hard standing: every diggable cell touches its
		// neighbors at the corners alone, so 4-neighbor components are singletons.
		const checker: Yard = {
			...yard,
			plots: [
				...[0, 1, 2, 3].map((k) => ({
					id: `slab-${k}`,
					name: `Slab ${k}`,
					kind: 'paving' as const,
					ring: rectRing(k % 2, Math.floor(k / 2), 1, 1)
				}))
			],
			size: [2, 2]
		};
		const small = islands(trenchGrid(checker), checker);
		for (const island of small.list) expect(island.cells).toBeGreaterThan(0);
		// Nothing is claimed twice, whatever the shape.
		const total = small.list.reduce((n, i) => n + i.cells, 0);
		expect(total).toBe(small.at.reduce((n, v) => n + (v >= 0 ? 1 : 0), 0));
	});

	it('measures the crow-flies gap to a patch it cannot reach', () => {
		const near = nearestTapTo(map, map.list[1], yardTaps(yard))!;
		expect(near.index).toBe(1); // its own bib, standing on it
		expect(near.straightM).toBeLessThan(1);

		const orphan = islands(trenchGrid(splitYard([MAIN_TAP])), splitYard([MAIN_TAP]));
		const fromMain = nearestTapTo(orphan, orphan.list[1], [MAIN_TAP])!;
		expect(fromMain.straightM).toBeGreaterThan(9);
		expect(fromMain.straightM).toBeLessThan(12);
	});
});

describe('cutting a zone that spans the path', () => {
	const yard = splitYard();
	const map = islands(trenchGrid(yard), yard);

	it('leaves a zone that lands on one island exactly as it was', () => {
		const zones = splitZones();
		const portions = cutZones(map, yard, zones);
		expect(portions).toHaveLength(2);
		for (const portion of portions) {
			expect(portion.split).toBe(false);
			// Identity, not a copy: a one-island yard is planned from what it was handed.
			expect(portion.zone).toBe(zones.find((z) => z.id === portion.sourceZoneId));
		}
		expect(portions.map((p) => p.islandId)).toEqual(['island-1', 'island-2']);
	});

	it('splits a straddling zone per patch, named the way you would say it', () => {
		const portions = cutZones(map, yard, [straddlingZone()]);
		expect(portions).toHaveLength(2);
		expect(portions.map((p) => p.zone.name)).toEqual([
			'Herb bed — west patch',
			'Herb bed — east patch'
		]);
		expect(portions.map((p) => p.zone.id)).toEqual(['z-herbs--island-1', 'z-herbs--island-2']);
		expect(portions.map((p) => p.zone.plotIds)).toEqual([['west-bed'], ['east-bed']]);
		for (const portion of portions) {
			expect(portion.split).toBe(true);
			expect(portion.sourceZoneId).toBe('z-herbs');
			// Everything that is not the ground is carried across untouched.
			expect(portion.zone.method).toBe('drip');
			expect(portion.zone.regimen).toEqual({ minutes: 45, runsPerWeek: 3 });
		}
	});

	it('calls a partitioned lot partitioned, and a one-island yard not', () => {
		expect(isPartitioned(islandsOf(trenchGrid(yard), yard, splitZones()))).toBe(true);
		const grid = trenchGrid(sampleYard);
		expect(isPartitioned(islandsOf(grid, sampleYard, sampleZones))).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Two islands, two whole systems
// ---------------------------------------------------------------------------

/** One system's parts, materialized so the kit and the domains can be re-asked. */
function partsOf(system: IslandSystem, yard: Yard) {
	const plan = system.plan!;
	const tapYard = yardAtTap(yard, system.tap!);
	const dripSystems = plan.dripNets.map((net) =>
		materialize(
			net,
			system.zones.find((z) => z.id === net.zoneId)!,
			tapYard
		)
	);
	const lateralSystems = plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, tapYard));
	const bom = billOfMaterials(plan, dripSystems, {
		lateralSystems,
		manifold: plan.manifold
	});
	const electrical = planElectrical(plan.stations ?? [], plan.sprinklers, plan.dripNets, tapYard, {
		manifold: plan.manifold,
		wired: system.wired
	});
	const headworks = planHeadworks({
		stations: plan.stations ?? [],
		zones: system.zones,
		electrical,
		bom
	});
	return { plan, tapYard, dripSystems, lateralSystems, bom, electrical, headworks };
}

describe('a two-island yard ships two independent systems', () => {
	const yard = splitYard();
	const zones = splitZones();
	const plan = buildPlan(yard, zones, { seed: 3 });
	const map = islandsOf(trenchGrid(yard), yard, zones);

	it('plans one system per island, each off its own tap', { timeout: 120_000 }, () => {
		expect(plan.systems).toBeDefined();
		expect(plan.systems!.map((s) => s.islandId)).toEqual(['island-1', 'island-2']);
		expect(plan.systems!.map((s) => s.tap)).toEqual([MAIN_TAP, EAST_BIB]);
		for (const system of plan.systems!) {
			expect(system.plan, system.islandId).not.toBeNull();
			expect(system.plan!.dripNets.length, system.islandId).toBeGreaterThan(0);
			expect(system.plan!.stations!.length, system.islandId).toBeGreaterThan(0);
		}
		// The whole-yard view is the sum of the parts and nothing else.
		expect(plan.dripNets.map((n) => n.zoneId).sort()).toEqual(['z-east', 'z-west']);
		expect(plan.stations!.length).toBe(
			plan.systems!.reduce((n, s) => n + (s.plan?.stations?.length ?? 0), 0)
		);
	});

	it('never lays a meter of pipe on the wrong side of the path', () => {
		for (const system of plan.systems!) {
			const points = system.plan!.dripNets.flatMap((net) => {
				const { origin, cellM } = net.grid;
				return net.cells.map((cell): [number, number] => [
					origin[0] + (cell.col + 0.5) * cellM,
					origin[1] + (cell.row + 0.5) * cellM
				]);
			});
			expect(points.length, system.islandId).toBeGreaterThan(0);
			expect(offIsland(map, system.islandId, points), system.islandId).toEqual([]);
		}
		// And the two systems really are strangers: no shared valve, no shared zone.
		const [west, east] = plan.systems!;
		const westIds = new Set(west.plan!.stations!.map((s) => s.id));
		for (const station of east.plan!.stations!) expect(westIds.has(station.id)).toBe(false);
	});

	it('re-validates each island alone, from first principles', () => {
		for (const system of plan.systems!) {
			for (const net of system.plan!.dripNets) {
				const input = dripInputFor(system.plan!, net, { seed: 3 })!;
				expect(validateNetwork(net, input), `${system.islandId} ${net.zoneId}`).toEqual([]);
			}
		}
	});

	it('steps each island down once, at its own kit by its own bib', () => {
		for (const system of plan.systems!) {
			const { dripSystems, headworks, bom } = partsOf(system, yard);
			expect(dripSystems.length, system.islandId).toBeGreaterThan(0);
			for (const drip of dripSystems) {
				expect(validatePressureDomains(drip, { headworks }), drip.zoneId).toEqual([]);
				const crossings = stepDowns(drip);
				expect(crossings.length, drip.zoneId).toBeGreaterThan(0);
				for (const crossing of crossings) expect(crossing.from.kind, drip.zoneId).toBe('kit');
			}
			// T-016-04 holds PER ISLAND: one kit per drip valve on this patch.
			const dripValves = (system.plan!.stations ?? []).filter(
				(station) => station.emitterCells !== undefined
			);
			expect(dripValves.length, system.islandId).toBeGreaterThan(0);
			const kit = bom.find((line) => line.item === CONTROL_ZONE_ITEM);
			expect(kit?.quantity, system.islandId).toBe(dripValves.length);
		}
	});

	it('passes the walk-through island by island', () => {
		for (const system of plan.systems!) {
			// A valve asked for more than its own bib can give is the finding that
			// says a plan is not buildable, and neither island earns one — which is
			// the point: each is sized against ITS tap, not against the pair's.
			const findings = auditPlan(system.plan!, system.plan!.stations ?? []);
			expect(
				findings.filter((f) => f.kind === 'over-capacity').map((f) => f.message),
				system.islandId
			).toEqual([]);

			// And the hydraulics hold on their own, walked from this bib's pressure.
			const { dripSystems, tapYard } = partsOf(system, yard);
			for (const drip of dripSystems) {
				const audit = auditDrip(drip, tapYard, system.tap!.pressureKPa);
				expect(
					audit.violations.map((v) => v.message),
					`${system.islandId} ${drip.zoneId}`
				).toEqual([]);
			}
		}
	});

	it('reports the blast radius per island, not once for the pair', () => {
		const byIsland = blastRadiusByIsland(plan);
		expect(byIsland.map((b) => b.islandId)).toEqual(['island-1', 'island-2']);
		for (const { islandId, report } of byIsland) {
			expect(report, islandId).not.toBeNull();
			// Every station on this island's report is one of this island's.
			const mine = new Set(
				plan.systems!.find((s) => s.islandId === islandId)!.plan!.stations!.map((s) => s.id)
			);
			for (const id of report!.stationIds) expect(mine.has(id), `${islandId} ${id}`).toBe(true);
			expect(report!.segments.length, islandId).toBeGreaterThan(0);
		}
		const lines = blastRadiusLines(plan);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain('island-1');
		expect(lines[1]).toContain('island-2');
	});

	it('packs each island’s program on its own controller', () => {
		const byIsland = programsByIsland(plan, DEFAULT_WINDOW);
		expect(byIsland.map((p) => p.islandId)).toEqual(['island-1', 'island-2']);
		expect(byIsland.map((p) => p.wired)).toEqual([true, false]);
		for (const { islandId, program } of byIsland) {
			const system = plan.systems!.find((s) => s.islandId === islandId)!;
			const mine = new Set((system.plan!.stations ?? []).map((s) => s.id));
			expect(program, islandId).not.toBeNull();
			expect(program!.entries.length, islandId).toBeGreaterThan(0);
			// Nothing from the other patch is in this window, and the window is
			// whole: two timers both water from four to nine without a conflict.
			for (const entry of program!.entries)
				expect(mine.has(entry.stationId), `${islandId} ${entry.stationId}`).toBe(true);
			expect(program!.fits, islandId).toBe(true);
			for (const entry of program!.entries) {
				expect(entry.startMin, islandId).toBeGreaterThanOrEqual(DEFAULT_WINDOW.startMin);
				expect(entry.startMin + entry.minutes, islandId).toBeLessThanOrEqual(DEFAULT_WINDOW.endMin);
			}
		}
	});

	it('gives the patch the wire cannot reach a battery timer at the bib', () => {
		const [west, east] = plan.systems!;
		expect(west.wired).toBe(true);
		expect(east.wired).toBe(false);

		const byIsland = electricalByIsland(plan);
		expect(byIsland.map((e) => e.islandId)).toEqual(['island-1', 'island-2']);
		const wired = byIsland[0].electrical!;
		expect(wired.controllerStations).toBeGreaterThan(0);
		expect(wired.hoseEndTimers).toBeUndefined();
		expect(wired.wireRuns.length).toBe(west.plan!.stations!.length);

		const battery = byIsland[1].electrical!;
		expect(battery.controllerStations).toBe(0);
		expect(battery.solenoids).toBe(0);
		expect(battery.wireRuns).toEqual([]);
		expect(battery.hoseEndTimers).toBe(
			Math.ceil(east.plan!.stations!.length / HOSE_END_TIMER.outlets)
		);
		expect(battery.notes.join(' ').toLowerCase()).toContain("wire can't cross the slab");
		expect(east.notes.join(' ').toLowerCase()).toContain("wire can't cross the slab");

		// And the parts list buys them, with the spec on the row.
		const line = electricalBom(battery).find((l) => l.item === HOSE_END_TIMER_ITEM);
		expect(line?.quantity).toBe(battery.hoseEndTimers);
		expect(line?.spec).toContain(HOSE_END_TIMER.battery);
		expect(line?.spec).toContain(HOSE_END_TIMER.thread);
		expect(electricalBom(battery).some((l) => l.item.startsWith('sprinkler timer'))).toBe(false);
		expect(electricalBom(wired).some((l) => l.item === HOSE_END_TIMER_ITEM)).toBe(false);
		expect(electricalBom(wired).some((l) => l.item.startsWith('sprinkler timer'))).toBe(true);
	});

	it('waters both beds in the one water report', () => {
		expect(plan.report.zones.map((z) => z.zoneId).sort()).toEqual(['z-east', 'z-west']);
		for (const stats of plan.report.zones) {
			expect(Number.isFinite(stats.avgMm), stats.zoneId).toBe(true);
			expect(stats.litersPerWeek, stats.zoneId).toBeGreaterThan(0);
		}
	});

	it('gives the same plan twice for the same seed', { timeout: 180_000 }, () => {
		const again = buildPlan(splitYard(), splitZones(), { seed: 3 });
		expect(again.systems!.map((s) => s.islandId)).toEqual(['island-1', 'island-2']);
		expect(again.dripNets.map((n) => n.tubingM)).toEqual(plan.dripNets.map((n) => n.tubingM));
		expect(again.stations!.map((s) => s.id)).toEqual(plan.stations!.map((s) => s.id));
	});
});

// ---------------------------------------------------------------------------
// A patch with no water
// ---------------------------------------------------------------------------

describe('an island with planting and no tap', () => {
	// The east bed is walled in as well as tapless: since the hose (T-025-02)
	// and the overland drip line grew in under this test, a merely tapless
	// island inside thirty walkable meters is SERVED now, not refused — so the
	// refusal machinery is held by a patch nothing can reach at all. Meter-thick
	// walls, square on the cell raster, a courtyard with no gate.
	const yard: Yard = (() => {
		const base = splitYard([MAIN_TAP]);
		const walls: Plot[] = [
			{ id: 'wall-n', name: 'North wall', kind: 'structure', ring: rectRing(11.75, 2, 7.5, 1) },
			{ id: 'wall-s', name: 'South wall', kind: 'structure', ring: rectRing(11.75, 9, 7.5, 1) },
			{ id: 'wall-w', name: 'West wall', kind: 'structure', ring: rectRing(11.75, 2, 1, 8) },
			{ id: 'wall-e', name: 'East wall', kind: 'structure', ring: rectRing(18.25, 2, 1, 8) }
		];
		return { ...base, plots: [...base.plots, ...walls] };
	})();
	const zones = splitZones();
	const plan = buildPlan(yard, zones, { seed: 3 });

	// The walls add sliver islands, so the orphan is found by its zone rather
	// than by a hardcoded island id.
	const eastSystem = () => plan.systems!.find((s) => s.zones.some((z) => z.id === 'z-east'))!;

	it('refuses it in plain words, naming the nearest tap and the gap', () => {
		const orphan = eastSystem();
		expect(orphan.plan).toBeNull();
		expect(orphan.tap).toBeNull();
		expect(orphan.notes).toHaveLength(1);
		expect(orphan.notes[0]).toMatch(
			/^No water on this patch — nearest tap is \d+(\.\d)? m away across the slab\.$/
		);
	});

	it('shows the bed unwatered rather than pretending', () => {
		expect(plan.dripNets.map((n) => n.zoneId)).toEqual(['z-west']);
		const east = plan.report.zones.find((z) => z.zoneId === 'z-east')!;
		expect(east.litersPerWeek).toBe(0);
		expect(east.verdict).toBe('under');
		expect(east.notes.join(' ')).toContain('No water on this patch');
	});

	it('still plans the patch that does have a tap, whole', () => {
		const west = plan.systems!.find((s) => s.zones.some((z) => z.id === 'z-west'))!;
		expect(west.plan!.dripNets.length).toBeGreaterThan(0);
		const findings = auditPlan(west.plan!, west.plan!.stations ?? []);
		expect(findings.filter((f) => f.kind === 'over-capacity').map((f) => f.message)).toEqual([]);
	});

	it('says the same thing straight from the map', () => {
		const map = islandsOf(trenchGrid(yard), yard, zones);
		const island = map.list.find((i) => i.id === eastSystem().islandId)!;
		expect(noWaterNote(map, island, yardTaps(yard))).toBe(eastSystem().notes[0]);
	});

	it('reports no blast radius for a patch with no pipe', () => {
		const byIsland = blastRadiusByIsland(plan);
		expect(byIsland.find((b) => b.islandId === eastSystem().islandId)!.report).toBeNull();
		expect(blastRadiusLines(plan).join(' ')).toContain('no pipe on it to break');
	});
});

// ---------------------------------------------------------------------------
// The regression gate
// ---------------------------------------------------------------------------

/**
 * Every yard that shipped before islands existed is one island with one tap,
 * and goes down the same code path it always did — `systems` absent, and the
 * plan the plan it was. This is what the other 1200-odd tests are standing on:
 * they never see an island, because there is only ever one.
 */
describe('single-tap fixtures are untouched', () => {
	const fixtures: Array<[string, Yard, Hydrozone[]]> = [
		['the sample yard', sampleYard, sampleZones],
		['the madrona yard', madronaYard, madronaZones],
		['the crescent yard', crescentYard(), crescentZones()]
	];

	it.each(fixtures)('%s plans as one system, with no islands to speak of', (_name, yard, zones) => {
		expect(yard.taps).toBeUndefined();
		const map = islandsOf(trenchGrid(yard), yard, zones);
		expect(isPartitioned(map)).toBe(false);
		expect(islandAt(map, yard.poc)).not.toBeNull();
	});

	it('plans the sample yard with no systems array at all', { timeout: 120_000 }, () => {
		const plan: IrrigationPlan = buildPlan(sampleYard, sampleZones, { seed: 7 });
		expect(plan.systems).toBeUndefined();
		expect(plan.dripNets.map((n) => n.zoneId).sort()).toEqual(['z-bed', 'z-trees']);
		// The one-island blast radius is still asked and answered the old way.
		const byIsland = blastRadiusByIsland(plan);
		expect(byIsland).toHaveLength(1);
		expect(blastRadiusLines(plan)).toHaveLength(1);
		expect(blastRadiusLines(plan)[0]).not.toContain('island-');
	});
});
