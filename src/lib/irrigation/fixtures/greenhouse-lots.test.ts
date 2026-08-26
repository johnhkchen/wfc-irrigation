/**
 * The greenhouse lots, walked the way a person would walk it: is the concrete
 * really concrete, are there really five pockets of dirt with no way between
 * them, and does each pocket get the answer it has earned — pipe on the two
 * big ones, a hose on the two small ones, and a drip line pinned overland
 * across the slab to the corner no hose reaches.
 *
 * This is the showcase for S-025, so the tests are written BY TIER: every
 * pocket is asked what service it got, and every shipped island is then asked
 * to stand up alone — validator-green from first principles, audit-green
 * against its own bib, and with not one meter of pipe or wire on anybody
 * else's ground.
 */
import { describe, expect, it } from 'vitest';
import { GREENHOUSE_MARKS, greenhouseLots, greenhouseZones, slabPieces } from './greenhouse-lots';
import { pointInRing, ringArea } from '../geometry';
import { isDiggable } from '../keep-out';
import { buildPlan, dripInputFor } from '../plan';
import { validateNetwork } from '../wfc';
import { trenchGrid } from '../manifold';
import { materialize } from '../materialize';
import { auditPlan } from '../audit';
import { auditDrip } from '../hydraulic-audit';
import { islandsOf, offIsland } from '../islands';
import { yardAtTap, yardTaps } from '../supply';
import { electricalByIsland } from '../electrical';
import { blastRadiusByIsland, blastRadiusLines } from '../repair';
import { digDayLines, digPassesByIsland } from '../passes';
import {
	HOSE_ITEM,
	HOSE_KIT_ITEM,
	HOSE_LENGTH_M,
	HOSE_SMALL_AREA_M2,
	HOSE_SMALL_LITERS_PER_WEEK,
	OVERLAND_DRIP_MAX_M,
	OVERLAND_TUBE_ITEM,
	zonesByBib,
	zonesByBibLine
} from '../hose';
import { HOSE_END_TIMER_ITEM } from '../components';
import { DEMO_YARDS } from '../../planner.svelte.ts';
import type { IrrigationPlan, IslandSystem, Vec2 } from '../types';

const SEED = 3;

const yard = greenhouseLots();
const zones = greenhouseZones();
const plot = (id: string) => yard.plots.find((p) => p.id === id)!;

const plan: IrrigationPlan = buildPlan(yard, zones, { seed: SEED });
const map = islandsOf(trenchGrid(yard), yard, zones);

/** The system watering the pocket that holds a plot — found, never assumed. */
function systemFor(plotId: string): IslandSystem {
	const zone = zones.find((z) => z.plotIds.includes(plotId))!;
	return plan.systems!.find((s) => s.zones.some((z) => z.id === zone.id))!;
}

/** Every point of pipe one system laid. */
function laidPoints(system: IslandSystem): Vec2[] {
	const out: Vec2[] = [];
	const nets = [
		...system.plan!.dripNets,
		...system.plan!.laterals.flatMap((l) => (l.net ? [l.net] : [])),
		...system.plan!.manifold.runs.flatMap((r) => (r.net ? [r.net] : []))
	];
	for (const net of nets) {
		const { origin, cellM } = net.grid;
		for (const cell of net.cells)
			out.push([origin[0] + (cell.col + 0.5) * cellM, origin[1] + (cell.row + 0.5) * cellM]);
	}
	return out;
}

// ---------------------------------------------------------------------------
// The ground
// ---------------------------------------------------------------------------

describe('the greenhouse lots', () => {
	it('is 32 x 20 m with every plot inside it', () => {
		expect(yard.size).toEqual([32, 20]);
		expect(yard.id).toBe('greenhouse-lots');
		expect(yard.name).toBe('The greenhouse lots');
		for (const p of yard.plots) {
			expect(p.ring.length, `${p.id} vertices`).toBeGreaterThanOrEqual(3);
			expect(ringArea(p.ring), `${p.id} area`).toBeGreaterThan(0);
			for (const [x, y] of p.ring) {
				expect(x, `${p.id} x`).toBeGreaterThanOrEqual(0);
				expect(x, `${p.id} x`).toBeLessThanOrEqual(32);
				expect(y, `${p.id} y`).toBeGreaterThanOrEqual(0);
				expect(y, `${p.id} y`).toBeLessThanOrEqual(20);
			}
		}
	});

	it('pours the slab over everything that is not a pocket or a pad', () => {
		const pieces = slabPieces();
		const paved = pieces.reduce((m, r) => m + r.w * r.h, 0);
		const pockets = GREENHOUSE_MARKS.pockets.reduce((m, p) => m + p.areaM2, 0);
		const pads = GREENHOUSE_MARKS.pads.reduce((m, r) => m + r.w * r.h, 0);
		// The three of them tile the lot exactly: no stray meter of dirt anywhere.
		expect(paved + pockets + pads).toBeCloseTo(32 * 20, 6);
		// And no two pieces of concrete are laid over each other.
		for (let i = 0; i < pieces.length; i++) {
			for (let j = i + 1; j < pieces.length; j++) {
				const a = pieces[i];
				const b = pieces[j];
				const over = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
				expect(over, `slab ${i + 1} over slab ${j + 1}`).toBe(false);
			}
		}
	});

	it('lets a spade into the five pockets and nowhere else', () => {
		for (const pocket of GREENHOUSE_MARKS.pockets) {
			const { x, y, w, h } = pocket.rect;
			const inside: Vec2 = [x + w / 2, y + h / 2];
			expect(isDiggable(inside, yard), `pocket ${pocket.letter}`).toBe(true);
			// A step outside any pocket is the old greenhouse floor.
			expect(isDiggable([x - 0.25, y + h / 2], yard), `west of ${pocket.letter}`).toBe(false);
			expect(isDiggable([x + w + 0.25, y + h / 2], yard), `east of ${pocket.letter}`).toBe(false);
		}
		// Nothing is dug in either unit.
		for (const pad of GREENHOUSE_MARKS.pads) {
			expect(isDiggable([pad.x + pad.w / 2, pad.y + pad.h / 2], yard)).toBe(false);
		}
	});

	it('plants each pocket plainly — veg, herbs, and one fig nobody can water', () => {
		expect(plot('a-veg').plants).toHaveLength(GREENHOUSE_MARKS.plantCounts['a-veg']);
		expect(plot('b-veg').plants).toHaveLength(GREENHOUSE_MARKS.plantCounts['b-veg']);
		for (const id of ['a-veg', 'b-veg'])
			for (const plant of plot(id).plants!) expect(plant.kind, id).toBe('vegetable');
		for (const plant of plot('c-herbs').plants!) expect(plant.kind).toBe('perennial');
		expect(plot('e-fig').plants).toHaveLength(1);
		expect(plot('e-fig').plants![0].kind).toBe('tree');
		// Every plant stands in the ground it is planted in.
		for (const p of yard.plots)
			for (const plant of p.plants ?? [])
				expect(pointInRing(plant.at, p.ring), `${p.id} ${plant.at}`).toBe(true);
	});

	it('leaves three standpipes: the main tap and two bibs, each on its own pocket', () => {
		const taps = yardTaps(yard);
		expect(taps).toHaveLength(3);
		expect(taps[0]).toEqual(GREENHOUSE_MARKS.taps.main);
		expect(taps[0].at).toEqual(yard.poc);
		expect(taps.map((t) => t.kind)).toEqual(['main-tap', 'hose-bib', 'hose-bib']);
		for (const tap of taps) expect(isDiggable(tap.at, yard), `${tap.at}`).toBe(true);
		// Three taps, three different pockets — nothing doubles up.
		expect(new Set(map.tapIslands).size).toBe(3);
	});
});

// ---------------------------------------------------------------------------
// Five pockets, five islands
// ---------------------------------------------------------------------------

describe('the concrete cuts the dirt into five pockets', () => {
	it('finds one island per pocket, at the size it was measured out', () => {
		expect(map.list).toHaveLength(5);
		for (const pocket of GREENHOUSE_MARKS.pockets) {
			const { x, y, w, h } = pocket.rect;
			const island = map.list.find(
				(i) =>
					i.centroid[0] > x && i.centroid[0] < x + w && i.centroid[1] > y && i.centroid[1] < y + h
			);
			expect(island, `pocket ${pocket.letter}`).toBeDefined();
			expect(island!.areaM2, `pocket ${pocket.letter}`).toBeCloseTo(pocket.areaM2, 6);
		}
	});

	it('gives every zone a pocket, and never splits one across two', () => {
		expect(map.portions).toHaveLength(zones.length);
		for (const portion of map.portions) expect(portion.split, portion.zone.id).toBe(false);
		expect(new Set(map.portions.map((p) => p.islandId)).size).toBe(5);
	});

	it('plans one system per pocket', () => {
		expect(plan.systems).toHaveLength(5);
		expect(new Set(plan.systems!.map((s) => s.islandId)).size).toBe(5);
	});
});

// ---------------------------------------------------------------------------
// Pocket by pocket, BY TIER
// ---------------------------------------------------------------------------

describe('pocket A — the full system', () => {
	const system = systemFor('a-lawn');

	it('runs off the main tap, piped, wired to the timer on the wall', () => {
		expect(system.tap).toEqual(GREENHOUSE_MARKS.taps.main);
		expect(system.wired).toBe(true);
		expect(system.hose).toBeUndefined();
		expect(system.notes).toEqual([]);
	});

	it('sprays the lawn and drips the rows, off its own valves', () => {
		expect(system.plan!.sprinklers.map((s) => s.zoneId)).toEqual(['z-back-lawn']);
		expect(system.plan!.sprinklers[0].heads.length).toBeGreaterThan(0);
		expect(system.plan!.sprinklers[0].tooNarrowForSpray).toBeFalsy();
		expect(system.plan!.dripNets.map((n) => n.zoneId)).toEqual(['z-long-rows']);
		expect(system.plan!.stations!.map((s) => s.id).sort()).toEqual([
			'z-back-lawn-s1',
			'z-long-rows-s1'
		]);
	});

	it('waters both zones, and every plant in the rows', () => {
		const lawn = plan.report.zones.find((z) => z.zoneId === 'z-back-lawn')!;
		expect(lawn.verdict).toBe('ok');
		const rows = plan.report.zones.find((z) => z.zoneId === 'z-long-rows')!;
		expect(rows.plantWater!.watered).toBe(rows.plantWater!.total);
	});
});

describe('pocket B — piped drip and nothing else', () => {
	const system = systemFor('b-veg');

	it('runs off its own bib, on a battery timer because wire cannot cross', () => {
		expect(system.tap).toEqual(GREENHOUSE_MARKS.taps.east);
		expect(system.wired).toBe(false);
		expect(system.hose).toBeUndefined();
		expect(system.notes.join(' ').toLowerCase()).toContain("wire can't cross the slab");
	});

	it('is drip only — no heads on a veg patch', () => {
		expect(system.plan!.sprinklers).toEqual([]);
		expect(system.plan!.dripNets.map((n) => n.zoneId)).toEqual(['z-east-rows']);
	});

	it('ships the layout the score picked, and says what it beat', () => {
		const [net] = system.plan!.dripNets;
		const candidates = net.notes.find((n) => n.startsWith('in-bed candidates:'))!;
		const shipped = net.notes.find((n) => n.startsWith('router:'))!;
		expect(candidates).toBeDefined();
		// Whichever router won, the one that ships is the cheapest of the ones
		// that ran — the choice is the scorer's, not this fixture's.
		const scores = [...candidates.matchAll(/([a-zA-Z- ]+) (\d+\.\d\d)/g)].map((m) => [
			m[1].trim(),
			Number(m[2])
		]) as [string, number][];
		expect(scores.length).toBeGreaterThan(1);
		const best = scores.reduce((a, b) => (b[1] < a[1] ? b : a));
		expect(shipped).toContain(best[0]);
	});
});

describe('pocket C — no bib on it, a hose from B’s', () => {
	const system = systemFor('c-herbs');
	const hose = system.hose!;

	it('is on the hose tier because no pipe will ever reach it', () => {
		expect(hose).toBeDefined();
		expect(hose.run.why).toBe('no-tap');
		expect(hose.run.bib).toEqual(GREENHOUSE_MARKS.taps.east);
		expect(hose.run.pathM).toBeLessThanOrEqual(HOSE_LENGTH_M);
		expect(system.wired).toBe(false);
		expect(system.notes[0]).toContain('No pipe reaches this patch');
		expect(system.notes[0]).toContain('m of hose from the east bib');
	});

	it('ships a whole plan object: coil, timer, kit, schedule and water', () => {
		expect(hose.bom.map((l) => l.item)).toEqual([HOSE_ITEM, HOSE_END_TIMER_ITEM, HOSE_KIT_ITEM]);
		expect(hose.kit.outlets).toBe(GREENHOUSE_MARKS.plantCounts['c-herbs']);
		expect(hose.schedule.map((s) => s.zoneId)).toEqual(['z-herbs']);
		expect(hose.label).toBe('east bib — hose zone, manual hookup');
		const stats = plan.report.zones.find((z) => z.zoneId === 'z-herbs')!;
		expect(stats.litersPerWeek).toBeGreaterThan(0);
		expect(stats.plantWater!.watered).toBe(stats.plantWater!.total);
	});
});

describe('pocket D — its own bib, and still not worth a trench', () => {
	const system = systemFor('d-planter');
	const hose = system.hose!;

	it('chose the kit over opening the ground, on its own arithmetic', () => {
		expect(hose.run.why).toBe('too-small');
		expect(hose.run.bib).toEqual(GREENHOUSE_MARKS.taps.west);
		expect(hose.run.demand.areaM2).toBeLessThanOrEqual(HOSE_SMALL_AREA_M2);
		expect(hose.run.demand.litersPerWeek).toBeLessThanOrEqual(HOSE_SMALL_LITERS_PER_WEEK);
		expect(hose.run.sums.kitWins).toBe(true);
		expect(hose.run.sums.kitCostM).toBeLessThan(hose.run.sums.trenchCostM);
	});

	it('says the sum out loud, both sides of it', () => {
		expect(system.notes[0]).toContain('A kit beats trenching here');
		expect(system.notes[0]).toContain('m-equivalent, against');
		expect(system.notes[0]).toContain(
			`inside the ${HOSE_SMALL_AREA_M2} m² / ${HOSE_SMALL_LITERS_PER_WEEK} L rule`
		);
		expect(hose.label).toBe('west bib — hose zone, manual hookup');
	});
});

describe('pocket E — past any hose, on a drip line across the slab', () => {
	const system = systemFor('e-fig');
	const hose = system.hose!;

	it('gets the overland tier: too far for a hose, inside a 13 mm line', () => {
		expect(hose).toBeDefined();
		expect(hose.run.why).toBe('no-tap-overland');
		expect(hose.run.bib).toEqual(GREENHOUSE_MARKS.taps.east);
		expect(hose.run.pathM).toBeGreaterThan(HOSE_LENGTH_M);
		expect(hose.run.pathM).toBeLessThanOrEqual(OVERLAND_DRIP_MAX_M);
		expect(system.wired).toBe(false);
		expect(system.notes[0]).toContain('drip line runs overland');
		expect(system.notes[0]).toContain('pinned at the slab edges');
	});

	it('buys tube by the meter, not a hose, and runs on its own timer', () => {
		expect(hose.bom.map((l) => l.item)).toEqual([
			OVERLAND_TUBE_ITEM,
			HOSE_END_TIMER_ITEM,
			HOSE_KIT_ITEM
		]);
		expect(hose.label).toBe('east bib — drip line over the slab, on its own timer');
	});

	it('waters the fig rather than refusing it', () => {
		const stats = plan.report.zones.find((z) => z.zoneId === 'z-fig')!;
		expect(stats.litersPerWeek).toBeGreaterThan(0);
		expect(stats.plantWater!.watered).toBe(stats.plantWater!.total);
	});
});

// ---------------------------------------------------------------------------
// Every shipped island, standing up alone
// ---------------------------------------------------------------------------

describe('every island that ships is whole on its own', () => {
	const built = () => plan.systems!.filter((s) => s.plan !== null);

	it('ships all five systems, three of them off the pipe network', () => {
		expect(built()).toHaveLength(5);
		expect(plan.hoseZones).toHaveLength(3);
	});

	it('re-validates each drip network from first principles', () => {
		for (const system of built()) {
			for (const net of system.plan!.dripNets) {
				const input = dripInputFor(system.plan!, net, { seed: SEED })!;
				expect(
					validateNetwork(net, input, yardAtTap(yard, system.tap!)),
					`${system.islandId} ${net.zoneId}`
				).toEqual([]);
			}
		}
	});

	it('passes the walk-through and the hydraulics, patch by patch', () => {
		for (const system of built()) {
			expect(
				auditPlan(system.plan!, system.plan!.stations ?? []).map((f) => f.message),
				system.islandId
			).toEqual([]);

			const tapYard = yardAtTap(yard, system.tap!);
			for (const net of system.plan!.dripNets) {
				const zone = system.zones.find((z) => z.id === net.zoneId)!;
				const drip = materialize(net, zone, tapYard);
				const audit = auditDrip(drip, tapYard, system.tap!.pressureKPa);
				expect(
					audit.violations.map((v) => v.message),
					`${system.islandId} ${net.zoneId}`
				).toEqual([]);
			}
		}
	});

	it('lays not one meter of pipe on anybody else’s pocket', () => {
		for (const system of built()) {
			const points = laidPoints(system);
			expect(points.length, system.islandId).toBeGreaterThan(0);
			expect(offIsland(map, system.islandId, points), system.islandId).toEqual([]);
		}
		// And no two systems share a valve.
		const ids = built().flatMap((s) => s.plan!.stations!.map((st) => st.id));
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('runs wire on the main tap’s pocket only, and batteries everywhere else', () => {
		const byIsland = electricalByIsland(plan);
		const wiredId = plan.systems!.find((s) => s.wired)!.islandId;
		for (const { islandId, electrical } of byIsland) {
			if (!electrical) continue;
			if (islandId === wiredId) {
				expect(electrical.wireRuns.length, islandId).toBeGreaterThan(0);
				for (const run of electrical.wireRuns)
					expect(offIsland(map, islandId, [run.valveAt]), `${islandId} ${run.stationId}`).toEqual(
						[]
					);
			} else {
				expect(electrical.wireRuns, islandId).toEqual([]);
				expect(electrical.hoseEndTimers, islandId).toBeGreaterThan(0);
			}
		}
	});
});

// ---------------------------------------------------------------------------
// What the whole lot reads like
// ---------------------------------------------------------------------------

describe('the lot read as a whole', () => {
	it('groups the zone list by the bib somebody turns', () => {
		const groups = zonesByBib(plan);
		expect(groups.map((g) => g.label)).toEqual([
			'west bib — hose zone',
			'west tap — 2 zones',
			// The herbs' hose and the fig's overland line both hang off the east
			// bib now — nothing on this lot is refused any more.
			'east bib — 1 zone, 2 hose zones'
		]);
		expect(zonesByBibLine(plan)).toBe(groups.map((g) => g.label).join(' · '));
		// Every zone on the plan is in exactly one group.
		const listed = groups.flatMap((g) => g.zones.map((z) => z.id));
		expect(listed.sort()).toEqual(plan.zones.map((z) => z.id).sort());
	});

	it('counts five small dig days, not one imaginary big one', () => {
		const byIsland = digPassesByIsland(plan);
		expect(byIsland).toHaveLength(5);
		const lines = digDayLines(plan);
		expect(lines).toHaveLength(5);
		for (const [i, { islandId, passes }] of byIsland.entries()) {
			expect(lines[i]).toContain(islandId);
			const system = plan.systems!.find((s) => s.islandId === islandId)!;
			if (system.plan === null) expect(passes, islandId).toEqual([]);
			// Every pass this patch cuts is cut on this patch.
			for (const pass of passes)
				expect(offIsland(map, islandId, pass.points), `${islandId} ${pass.id}`).toEqual([]);
		}
		// A dig day on one patch is small; the yard never claims one big one.
		const longest = Math.max(...byIsland.flatMap((b) => b.passes.map((p) => p.lengthM)), 0);
		expect(longest).toBeLessThan(yard.size[0]);
	});

	it('reports the blast radius per island, and none at all where there is no pipe', () => {
		const byIsland = blastRadiusByIsland(plan);
		expect(byIsland).toHaveLength(5);
		const lines = blastRadiusLines(plan);
		expect(lines).toHaveLength(5);
		for (const { islandId, report } of byIsland) {
			const system = plan.systems!.find((s) => s.islandId === islandId)!;
			if (system.plan === null) {
				expect(report, islandId).toBeNull();
				continue;
			}
			const mine = new Set(system.plan!.stations!.map((s) => s.id));
			for (const id of report!.stationIds) expect(mine.has(id), `${islandId} ${id}`).toBe(true);
		}
		// Every pocket ships pipe now — the fig's included — so no island gets
		// the "no pipe on it to break" line any more.
		expect(lines.some((l) => l.includes('no pipe on it to break'))).toBe(false);
	});

	it('offers the lot in the showcase picker, by name', () => {
		const entry = DEMO_YARDS.find((d) => d.id === yard.id)!;
		expect(entry).toBeDefined();
		expect(entry.label).toBe('The greenhouse lots');
		expect(entry.zones.map((z) => z.id)).toEqual(zones.map((z) => z.id));
	});

	it('gives the same lot the same plan, seed for seed', { timeout: 180_000 }, () => {
		const again = buildPlan(greenhouseLots(), greenhouseZones(), { seed: SEED });
		expect(again.systems!.map((s) => s.islandId)).toEqual(plan.systems!.map((s) => s.islandId));
		expect(JSON.stringify(again.dripNets)).toEqual(JSON.stringify(plan.dripNets));
		expect(JSON.stringify(again.sprinklers)).toEqual(JSON.stringify(plan.sprinklers));
		expect(digDayLines(again)).toEqual(digDayLines(plan));
	});
});
