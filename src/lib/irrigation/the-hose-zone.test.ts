/**
 * T-025-02 — the hose zone.
 *
 * T-025-01 taught the planner that a slab is a wall: no diggable cells cross a
 * driveway, so a pocket of dirt with no tap of its own is refused out loud.
 * That refusal is honest about PIPE and wrong about the yard, because there is
 * a tier below pipe that nobody had told the planner about — the hose. A hose
 * travels overland, crosses the concrete, and hangs back on its hook.
 *
 * What these tests hold:
 *
 * - **Reach is walked, not measured.** The shortest WALKABLE path from the
 *   bib, over concrete and lawn and never through a wall, at the same
 *   clearance the free space keeps.
 * - **A patch inside reach ships a whole plan object**, not a shrug: parts,
 *   a schedule off the same soil clock, water on the heatmap, and a line under
 *   its bib in the station list.
 * - **A patch past reach is refused in exactly the words T-025-01 refused it
 *   in.** The hose adds a tier; it does not soften the note.
 * - **A tiny patch with its own bib chooses the kit**, and says the arithmetic
 *   that decided it.
 * - **Single-tap fixtures are untouched**, which is the regression gate.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan } from './plan';
import { trenchGrid } from './manifold';
import { rectRing } from './geometry';
import { islandsOf } from './islands';
import { electricalByIsland } from './electrical';
import { programsByIsland } from './program';
import { HOSE_END_TIMER_ITEM } from './components';
import { auditPlan } from './audit';
import { yardTaps } from './supply';
import {
	HOSE_CELL_M,
	HOSE_ITEM,
	HOSE_KIT_ITEM,
	HOSE_KIT_SETUP,
	HOSE_LENGTH_M,
	HOSE_SMALL_AREA_M2,
	HOSE_SMALL_LITERS_PER_WEEK,
	OVERLAND_DRIP_MAX_M,
	OVERLAND_TUBE_ITEM,
	boughtHoseM,
	bibWord,
	hoseKitFor,
	hoseLengthM,
	hoseReach,
	hoseRunFor,
	hoseRuns,
	hoseSchedule,
	hoseStationLabel,
	isSmallPatch,
	kitVsTrench,
	patchDemand,
	reachIsland,
	walkableSpace,
	walkableYard
} from './hose';
import { pointInRing } from './geometry';
import {
	BURIED_DASH_M,
	HOSE_DOT_M,
	HOSE_LEGEND_WORDS,
	HOSE_LINEWORK,
	PIPE_LEGEND_ROWS,
	hosePath,
	pipeWidthM
} from './linework';
import type { Hydrozone, Plot, Tap, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

// ---------------------------------------------------------------------------
// A lot with a bib right up against the path
// ---------------------------------------------------------------------------

/** The main tap on the west side of the slab, a step off its edge. */
const NEAR_TAP: Tap = { at: [8, 6], kind: 'main-tap', flowLpm: 30, pressureKPa: 300 };
/** The same tap, moved across to the far fence — out of hose reach of the east bed. */
const FAR_TAP: Tap = { at: [1, 6], kind: 'main-tap', flowLpm: 30, pressureKPa: 300 };

/**
 * Twenty meters by twelve, with a two-meter concrete path down the middle from
 * fence to fence, and a bed on each side of it. One tap, on the west side.
 *
 * The path runs the full height, so there is no way round it for a trench —
 * which is exactly what makes the east bed a patch the hose has to answer for.
 */
function hoseYard(taps: Tap[] = [NEAR_TAP], eastBed = rectRing(13, 3, 5, 6)): Yard {
	return {
		id: 'y-hose',
		name: 'The hose lot',
		size: [20, 12],
		poc: taps[0].at,
		supplyLpm: taps[0].flowLpm,
		soil: 'loam',
		taps,
		plots: [
			{ id: 'the-path', name: 'The path', kind: 'paving', ring: rectRing(9, 0, 2, 12) },
			{ id: 'west-bed', name: 'West bed', kind: 'bed', ring: rectRing(2, 3, 5, 6) },
			{ id: 'east-bed', name: 'East bed', kind: 'bed', ring: eastBed }
		]
	};
}

function hoseZones(): Hydrozone[] {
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
			regimen: { minutes: 25, runsPerWeek: 2 }
		}
	];
}

/** The island the east bed stands on, on a yard cut by the path. */
function eastIsland(yard: Yard, zones: Hydrozone[]) {
	const map = islandsOf(trenchGrid(yard), yard, zones);
	const island = map.list.find((i) => i.centroid[0] > 11)!;
	return { map, island };
}

// ---------------------------------------------------------------------------
// How far a hose goes
// ---------------------------------------------------------------------------

describe('hose reach', () => {
	it('is 25 ft unless the yard says otherwise', () => {
		expect(HOSE_LENGTH_M).toBeCloseTo(7.6, 6);
		expect(hoseLengthM(hoseYard())).toBe(HOSE_LENGTH_M);
		expect(hoseLengthM({ ...hoseYard(), hoseLengthM: 15.2 })).toBe(15.2);
	});

	it('buys the coil the run fits in, not the run', () => {
		expect(boughtHoseM(3.1, hoseYard())).toBeCloseTo(7.6, 6);
		expect(boughtHoseM(7.6, hoseYard())).toBeCloseTo(7.6, 6);
		expect(boughtHoseM(9, hoseYard())).toBeCloseTo(15.2, 6);
	});

	it('walks straight across the concrete, because a hose does', () => {
		const yard = hoseYard();
		// [8,6] to [12,6] crosses the full width of the paved path.
		const walk = hoseReach(yard, [8, 6], [12, 6])!;
		expect(walk).not.toBeNull();
		expect(walk.lengthM).toBeCloseTo(4, 3);
	});

	it('keeps everything but buildings and walls out of its way', () => {
		const yard = hoseYard();
		const walkable = walkableYard(yard);
		expect(walkable.plots).toHaveLength(0); // no structures on this lot at all
		expect(walkable.keepOuts).toEqual([]);
		// The diggable free space refuses the middle of the path; the walkable one
		// does not, and that difference IS the hose tier.
		const fs = walkableSpace(yard, HOSE_CELL_M);
		expect(fs.obstacles).toHaveLength(0);
	});

	it('goes round a wall rather than through it', () => {
		const walled: Yard = {
			...hoseYard(),
			plots: [
				...hoseYard().plots,
				{ id: 'shed', name: 'The shed', kind: 'structure', ring: rectRing(9, 4, 2, 4) }
			]
		};
		const straight = 4;
		const walk = hoseReach(walled, [8, 6], [12, 6])!;
		expect(walk).not.toBeNull();
		expect(walk.lengthM).toBeGreaterThan(straight + 0.5);
		// Sampled along its whole length: never inside the shed.
		const shed = walled.plots.find((p) => p.id === 'shed')!.ring;
		for (let i = 1; i < walk.points.length; i++) {
			const a = walk.points[i - 1];
			const b = walk.points[i];
			for (let s = 0; s <= 40; s++) {
				const t = s / 40;
				expect(pointInRing([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], shed)).toBe(false);
			}
		}
	});

	it('finds the nearest landing on an island, over every bib', () => {
		const yard = hoseYard();
		const zones = hoseZones();
		const { map, island } = eastIsland(yard, zones);
		const reach = reachIsland(map, yard, island)!;
		expect(reach).not.toBeNull();
		expect(reach.bibIndex).toBe(0);
		expect(reach.landing[0]).toBeGreaterThan(11);
		expect(reach.pathM).toBeLessThan(HOSE_LENGTH_M);
		// The landing is on the island it was asked about.
		const col = Math.floor((reach.landing[0] - map.grid.origin[0]) / map.grid.cellM);
		const row = Math.floor((reach.landing[1] - map.grid.origin[1]) / map.grid.cellM);
		expect(map.at[row * map.grid.cols + col]).toBe(island.index);
	});

	it('reaches nothing on the far side when the tap is at the far fence', () => {
		const yard = hoseYard([FAR_TAP]);
		const zones = hoseZones();
		const { map, island } = eastIsland(yard, zones);
		expect(reachIsland(map, yard, island)).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// A patch with no tap, inside reach
// ---------------------------------------------------------------------------

describe('an island with no tap, inside hose reach', () => {
	const yard = hoseYard();
	const zones = hoseZones();
	const plan = buildPlan(yard, zones, { seed: 3 });
	const east = plan.systems!.find((s) => s.hose)!;

	it('ships a hose zone rather than a refusal', () => {
		expect(east.plan).not.toBeNull();
		expect(east.hose).toBeDefined();
		expect(east.hose!.run.why).toBe('no-tap');
		expect(east.wired).toBe(false);
		expect(east.notes[0]).toContain('No pipe reaches this patch');
		expect(east.notes[0]).toContain('m of hose from the west tap');
	});

	it('stands the plan on the hose end, which is a tap on the patch', () => {
		expect(east.tap!.kind).toBe('hose-bib');
		expect(east.tap!.at).toEqual(east.hose!.run.landing);
		expect(east.plan!.dripNets.length).toBeGreaterThan(0);
		expect(
			auditPlan(east.plan!, east.plan!.stations ?? []).filter((f) => f.kind === 'over-capacity')
		).toEqual([]);
	});

	it('buys the coil, the timer and a kit sized to the patch — and no trench', () => {
		const items = east.hose!.bom.map((line) => line.item);
		expect(items).toEqual([HOSE_ITEM, HOSE_END_TIMER_ITEM, HOSE_KIT_ITEM]);
		expect(east.hose!.bom.every((line) => line.quantity === 1)).toBe(true);
		expect(east.hose!.bom[0].spec).toContain('25 ft');
		expect(east.hose!.kit.sizedBy).toBe('area');
		expect(east.hose!.kit.size).toBeGreaterThanOrEqual(east.hose!.kit.outlets);
	});

	it('says when to water it, off the same soil clock', () => {
		const schedule = east.hose!.schedule;
		expect(schedule.map((s) => s.zoneId)).toEqual(['z-east']);
		expect(schedule[0].minutes).toBe(25);
		expect(schedule[0].days).toEqual([0, 3]);
		expect(schedule[0].words).toBe('water Sundays and Wednesdays, 25 minutes on the kit');
		expect(east.hose!.notes).toContain(schedule[0].words);
	});

	it('deposits its water on the heatmap like any other zone', () => {
		const stats = plan.report.zones.find((z) => z.zoneId === 'z-east')!;
		expect(stats.litersPerWeek).toBeGreaterThan(0);
		expect(stats.avgMm).toBeGreaterThan(0);
	});

	it('lists under its bib, with the hookup named', () => {
		expect(east.hose!.label).toBe('west tap — hose zone, manual hookup');
		expect(hoseStationLabel(yard, east.hose!.run)).toBe(east.hose!.label);
		const program = programsByIsland(plan).find((p) => p.islandId === east.islandId)!;
		expect(program.wired).toBe(false);
		expect(program.program).not.toBeNull();
	});

	it('runs on a battery timer at the bib, with no wire at all', () => {
		const electrical = electricalByIsland(plan).find(
			(e) => e.islandId === east.islandId
		)!.electrical!;
		expect(electrical.wireRuns).toEqual([]);
		expect(electrical.hoseEndTimers).toBeGreaterThan(0);
	});

	it('gathers onto the plan so a drawing need not walk the systems', () => {
		expect(plan.hoseZones).toHaveLength(1);
		expect(plan.hoseZones![0]).toBe(east.hose);
	});
});

// ---------------------------------------------------------------------------
// A patch past hose reach — the overland drip line
// ---------------------------------------------------------------------------

describe('an island past hose reach', () => {
	const yard = hoseYard([FAR_TAP]);
	const zones = hoseZones();
	const plan = buildPlan(yard, zones, { seed: 3 });

	it('gets a permanent drip line overland instead of a refusal', () => {
		// Too far for the hose on the hook, but drip is not a trench's prisoner:
		// 13 mm poly pinned across the slab reaches it inside OVERLAND_DRIP_MAX_M.
		const east = plan.systems!.find((s) => s.hose !== undefined)!;
		expect(east).toBeDefined();
		const run = east.hose!.run;
		expect(run.why).toBe('no-tap-overland');
		expect(run.pathM).toBeGreaterThan(hoseLengthM(yard));
		expect(run.pathM).toBeLessThanOrEqual(OVERLAND_DRIP_MAX_M);
		expect(east.notes[0]).toContain('drip line runs overland');
		expect(east.hose!.bom.map((l) => l.item)).toEqual([
			OVERLAND_TUBE_ITEM,
			HOSE_END_TIMER_ITEM,
			HOSE_KIT_ITEM
		]);
		expect(east.hose!.label).toContain('drip line over the slab');
	});

	it('waters the bed off the line', () => {
		const east = plan.report.zones.find((z) => z.zoneId === 'z-east')!;
		expect(east.litersPerWeek).toBeGreaterThan(0);
		expect(plan.hoseZones).toHaveLength(1);
	});
});

// ---------------------------------------------------------------------------
// A patch nothing reaches at all
// ---------------------------------------------------------------------------

/**
 * The east bed walled in on every side: a courtyard with no gate. The walls
 * are a full meter thick and land square on the trench raster's cell centers,
 * so both the diggable mask and the walkable space read them as solid.
 */
function walledYard(): Yard {
	const base = hoseYard([FAR_TAP]);
	const walls: Plot[] = [
		{ id: 'wall-n', name: 'North wall', kind: 'structure', ring: rectRing(11.75, 2, 7.5, 1) },
		{ id: 'wall-s', name: 'South wall', kind: 'structure', ring: rectRing(11.75, 9, 7.5, 1) },
		{ id: 'wall-w', name: 'West wall', kind: 'structure', ring: rectRing(11.75, 2, 1, 8) },
		{ id: 'wall-e', name: 'East wall', kind: 'structure', ring: rectRing(18.25, 2, 1, 8) }
	];
	return { ...base, plots: [...base.plots, ...walls] };
}

describe('an island no hose and no line can reach', () => {
	const yard = walledYard();
	const zones = hoseZones();
	const plan = buildPlan(yard, zones, { seed: 3 });

	it('is refused in exactly the words T-025-01 refused it in', () => {
		const orphan = plan.systems!.find((s) => s.plan === null)!;
		expect(orphan.hose).toBeUndefined();
		expect(orphan.tap).toBeNull();
		expect(orphan.notes).toHaveLength(1);
		expect(orphan.notes[0]).toMatch(
			/^No water on this patch — nearest tap is \d+(\.\d)? m away across the slab\.$/
		);
	});

	it('shows the bed unwatered rather than pretending', () => {
		const east = plan.report.zones.find((z) => z.zoneId === 'z-east')!;
		expect(east.litersPerWeek).toBe(0);
		expect(plan.hoseZones).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// Too small to be worth a trench
// ---------------------------------------------------------------------------

/** A two-by-one-and-a-half bed on the east side, with its own bib beside it. */
const EAST_BIB: Tap = { at: [12, 6], kind: 'hose-bib', flowLpm: 20, pressureKPa: 250 };
const TINY_BED = rectRing(14, 5.25, 2, 1.5);

describe('a tiny island that owns a bib', () => {
	const yard = hoseYard([NEAR_TAP, EAST_BIB], TINY_BED);
	const zones = hoseZones();

	it('is inside the smallness rule, both ways', () => {
		const { map, island } = eastIsland(yard, zones);
		const demand = patchDemand(map, yard, island);
		expect(demand.areaM2).toBeCloseTo(3, 6);
		expect(demand.litersPerWeek).toBeCloseTo(45, 6);
		expect(demand.areaM2).toBeLessThanOrEqual(HOSE_SMALL_AREA_M2);
		expect(demand.litersPerWeek).toBeLessThanOrEqual(HOSE_SMALL_LITERS_PER_WEEK);
		expect(isSmallPatch(demand)).toBe(true);
	});

	it('chooses the kit over trenching, and shows the sum', () => {
		const { map, island } = eastIsland(yard, zones);
		const run = hoseRunFor(map, yard, island)!;
		expect(run).not.toBeNull();
		expect(run.why).toBe('too-small');
		expect(run.sums.kitWins).toBe(true);
		expect(run.sums.kitCostM).toBeCloseTo(run.sums.boughtHoseM * 0.3 + HOSE_KIT_SETUP, 6);
		expect(run.sums.trenchCostM).toBeGreaterThan(run.sums.kitCostM);
		expect(run.note).toContain('A kit beats trenching here');
		expect(run.note).toContain('m-equivalent, against');
		expect(run.note).toContain('25 to cut the take-off in');
		expect(run.note).toContain(
			`inside the ${HOSE_SMALL_AREA_M2} m² / ${HOSE_SMALL_LITERS_PER_WEEK} L rule`
		);
	});

	it('refuses the kit once the patch is worth opening the ground for', () => {
		const big = hoseYard([NEAR_TAP, EAST_BIB], rectRing(13, 3, 5, 6));
		const { map, island } = eastIsland(big, zones);
		const demand = patchDemand(map, big, island);
		expect(isSmallPatch(demand)).toBe(false);
		expect(hoseRunFor(map, big, island)).toBeNull();
	});

	it('names the bib it hangs off', () => {
		expect(bibWord(yard, EAST_BIB)).toBe('east bib');
		expect(bibWord(yard, NEAR_TAP)).toBe('west tap');
	});

	it('plans as a hose zone end to end', { timeout: 120_000 }, () => {
		const plan = buildPlan(yard, zones, { seed: 3 });
		const east = plan.systems!.find((s) => s.hose)!;
		expect(east.hose!.run.why).toBe('too-small');
		expect(east.hose!.bom.map((l) => l.item)).toEqual([
			HOSE_ITEM,
			HOSE_END_TIMER_ITEM,
			HOSE_KIT_ITEM
		]);
		expect(east.wired).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// The pieces on their own
// ---------------------------------------------------------------------------

describe('the kit and the sums', () => {
	it('sizes the kit by plants where somebody named them', () => {
		expect(hoseKitFor({ areaM2: 3, litersPerWeek: 45, plants: 7 })).toMatchObject({
			sizedBy: 'plants',
			outlets: 7,
			size: 10
		});
		expect(hoseKitFor({ areaM2: 3, litersPerWeek: 45, plants: 26 }).size).toBe(50);
	});

	it('sizes it by area where nobody did', () => {
		expect(hoseKitFor({ areaM2: 3, litersPerWeek: 45, plants: 0 })).toMatchObject({
			sizedBy: 'area',
			outlets: 6,
			size: 10
		});
	});

	it('prices a trench that cannot be dug at infinity', () => {
		const sums = kitVsTrench(hoseYard(), 3, null, [12, 6]);
		expect(sums.trenchM).toBe(Infinity);
		expect(sums.trenchCostM).toBe(Infinity);
		expect(sums.kitWins).toBe(true);
	});

	it('spells the days the soil clock spread the runs across', () => {
		expect(hoseSchedule([hoseZones()[0]])[0].words).toBe(
			'water Sundays, Tuesdays and Thursdays, 45 minutes on the kit'
		);
	});

	it('finds every hose island of a yard, in island order', () => {
		const yard = hoseYard();
		const zones = hoseZones();
		const map = islandsOf(trenchGrid(yard), yard, zones);
		const runs = hoseRuns(map, yard);
		expect(runs.map((r) => r.islandId)).toEqual(['island-2']);
		expect(yardTaps(yard)).toHaveLength(1);
	});
});

// ---------------------------------------------------------------------------
// How it is drawn
// ---------------------------------------------------------------------------

describe('hose linework', () => {
	it('is dotted where buried pipe is dashed, and lighter than any of it', () => {
		expect(HOSE_LINEWORK.dashArray).toBe(`${HOSE_DOT_M[0]} ${HOSE_DOT_M[1]}`);
		expect(HOSE_LINEWORK.dashArray).not.toBe(`${BURIED_DASH_M[0]} ${BURIED_DASH_M[1]}`);
		expect(HOSE_LINEWORK.widthM).toBeLessThan(pipeWidthM('mainline'));
		expect(HOSE_LINEWORK.widthM).toBeCloseTo(pipeWidthM('mainline') / 2, 6);
	});

	it('says in the key that it is not buried', () => {
		expect(HOSE_LEGEND_WORDS).toBe('hose run — not buried');
		for (const row of PIPE_LEGEND_ROWS) expect(row.words).not.toBe(HOSE_LEGEND_WORDS);
	});

	it('draws the walk it was planned as, corner for corner', () => {
		const yard = hoseYard();
		const zones = hoseZones();
		const map = islandsOf(trenchGrid(yard), yard, zones);
		const [run] = hoseRuns(map, yard);
		const d = hosePath(run.path);
		expect(d.startsWith('M ')).toBe(true);
		expect(d.match(/L /g)).toHaveLength(run.path.length - 1);
		expect(hosePath([])).toBe('');
	});
});

// ---------------------------------------------------------------------------
// The regression gate
// ---------------------------------------------------------------------------

describe('single-tap fixtures are untouched', () => {
	const fixtures: Array<[string, Yard, Hydrozone[]]> = [
		['the sample yard', sampleYard, sampleZones],
		['the madrona yard', madronaYard, madronaZones],
		['the crescent yard', crescentYard(), crescentZones()]
	];

	it.each(fixtures)('%s puts nothing on a hose', (_name, yard, zones) => {
		const map = islandsOf(trenchGrid(yard), yard, zones);
		expect(hoseRuns(map, yard)).toEqual([]);
	});

	it('plans the sample yard with no hose zones at all', { timeout: 120_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });
		expect(plan.systems).toBeUndefined();
		expect(plan.hoseZones).toBeUndefined();
	});
});
