import { describe, expect, it } from 'vitest';
import type {
	DripCell,
	DripNetwork,
	Hydrozone,
	PlotKind,
	Regimen,
	SoilTexture,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	Yard
} from './types';
import { E, W } from './types';
import { headModel } from './catalog';
import { rectRing } from './geometry';
import { DEFAULT_WINDOW, programForPlan } from './program';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { CANDIDATE_MINUTES, CANDIDATE_RUNS_PER_WEEK, recommendSchedules } from './recommend';

const SPRAY = headModel('spray-15');

/**
 * One dripline down the middle of a 4 x 1 m strip: eight 2 Lph emitters every
 * half meter, laid on a half-meter grid. Hand-built so the two yards below
 * differ in exactly one thing — the soil under them.
 */
function dripLine(zoneId: string, row: number): DripNetwork {
	const cells: DripCell[] = [];
	for (let i = 0; i < 8; i++) {
		cells.push({
			col: 2 + i,
			row,
			connections: (i > 0 ? W : 0) | (i < 7 ? E : 0),
			band: i,
			emitter: true
		});
	}
	return {
		zoneId,
		grid: { origin: [0, 0], cellM: 0.5, cols: 12, rows: 6 },
		source: { col: 2, row },
		cells,
		emitterLph: 2,
		tubingM: 4,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** A 6 x 3 m yard holding one watered strip, on whatever soil you ask for. */
function stripYard(soil: SoilTexture, kind: PlotKind): Yard {
	return {
		id: 'y',
		name: 'Test yard',
		size: [6, 3],
		plots: [{ id: 'p', name: 'Strip', kind, ring: rectRing(1, 1, 4, 1) }],
		poc: [0, 0],
		supplyLpm: 60,
		soil
	};
}

const stripZones: Hydrozone[] = [
	{
		id: 'z',
		name: 'Strip',
		method: 'drip',
		plotIds: ['p'],
		regimen: { minutes: 30, runsPerWeek: 2 }
	}
];

/** The one recommendation the strip yard produces. */
function stripPick(soil: SoilTexture, kind: PlotKind): Regimen {
	const recs = recommendSchedules(stripYard(soil, kind), stripZones, [], [dripLine('z', 2)]);
	expect(recs).toHaveLength(1);
	return recs[0].regimen;
}

// --- A two-zone yard: sprayed lawn out front, dripped bed alongside. --------

function head(id: string, at: Vec2): SprinklerHead {
	return {
		id,
		zoneId: 'lawn',
		plotId: 'turf',
		at,
		modelId: SPRAY.id,
		radiusM: SPRAY.radiusM,
		arcStartDeg: 0,
		arcDeg: 360,
		flowLpm: SPRAY.fullCircleFlowLpm
	};
}

function mixedYard(): Yard {
	return {
		id: 'mixed',
		name: 'Mixed yard',
		size: [12, 6],
		plots: [
			{ id: 'turf', name: 'Turf', kind: 'lawn', ring: rectRing(1, 3, 8, 2.5) },
			{ id: 'p', name: 'Strip', kind: 'bed', ring: rectRing(1, 1, 4, 1) },
			{ id: 'shed', name: 'Shed', kind: 'structure', ring: rectRing(10.5, 0.5, 1, 1) }
		],
		poc: [0, 0],
		supplyLpm: 60,
		soil: 'loam'
	};
}

const mixedZones: Hydrozone[] = [
	{
		id: 'lawn',
		name: 'Turf',
		method: 'spray',
		plotIds: ['turf'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'bed',
		name: 'Strip',
		method: 'drip',
		plotIds: ['p'],
		regimen: { minutes: 30, runsPerWeek: 2 }
	},
	{
		id: 'empty',
		name: 'Nothing yet',
		method: 'drip',
		plotIds: [],
		regimen: { minutes: 20, runsPerWeek: 2 }
	}
];

function mixedLayout(): SprinklerLayout {
	const heads = [head('h1', [3, 4]), head('h2', [3 + SPRAY.radiusM, 4])];
	return { zoneId: 'lawn', modelId: SPRAY.id, heads, rows: [], spacingM: SPRAY.radiusM, notes: [] };
}

const mixedNets = [dripLine('bed', 2)];

describe('recommendSchedules — the soil decides', () => {
	it('gives sand more mornings and shorter runs than clay, on the same turf', () => {
		const sand = stripPick('sand', 'lawn');
		const clay = stripPick('clay', 'lawn');

		expect(sand.runsPerWeek).toBeGreaterThanOrEqual(clay.runsPerWeek);
		expect(sand.minutes).toBeLessThanOrEqual(clay.minutes);
		// The strict half of the ordering: sand cannot hold a long soak.
		expect(sand.minutes).toBeLessThan(clay.minutes);
	});

	it('comes out the same way round on a deeper-rooted bed, both ways strict', () => {
		const sand = stripPick('sand', 'bed');
		const clay = stripPick('clay', 'bed');

		expect(sand.runsPerWeek).toBeGreaterThan(clay.runsPerWeek);
		expect(sand.minutes).toBeLessThan(clay.minutes);
	});

	it('only ever suggests a pair from the search grid', () => {
		for (const soil of ['sand', 'loam', 'clay'] as SoilTexture[]) {
			const pick = stripPick(soil, 'lawn');
			expect(CANDIDATE_MINUTES).toContain(pick.minutes);
			expect(CANDIDATE_RUNS_PER_WEEK).toContain(pick.runsPerWeek);
		}
	});
});

describe('recommendSchedules — the whole plan', () => {
	it('recommends every zone that waters something, and only those', () => {
		const recs = recommendSchedules(mixedYard(), mixedZones, [mixedLayout()], mixedNets);
		expect(recs.map((r) => r.zoneId)).toEqual(['lawn', 'bed']);
	});

	it('hands back a schedule the morning can actually fit', () => {
		const yard = mixedYard();
		const recs = recommendSchedules(yard, mixedZones, [mixedLayout()], mixedNets);
		const picked = new Map(recs.map((r) => [r.zoneId, r.regimen]));
		const zones = mixedZones.map((z) => ({ ...z, regimen: picked.get(z.id) ?? z.regimen }));
		const stations = buildStations([mixedLayout()], mixedNets, effectiveSupplyLpm(yard), 1);

		const program = programForPlan(
			stations,
			zones,
			[mixedLayout()],
			mixedNets,
			yard.soil,
			DEFAULT_WINDOW
		);
		expect(program.fits).toBe(true);
		expect(program.remedies).toEqual([]);
	});

	it('says the same thing twice for the same yard', () => {
		const first = recommendSchedules(mixedYard(), mixedZones, [mixedLayout()], mixedNets);
		const second = recommendSchedules(mixedYard(), mixedZones, [mixedLayout()], mixedNets);
		expect(second).toEqual(first);
	});
});

describe('recommendSchedules — how it explains itself', () => {
	const recs = recommendSchedules(mixedYard(), mixedZones, [mixedLayout()], mixedNets);

	it('always gives at least one reason, and never an empty one', () => {
		for (const rec of recs) {
			expect(rec.rationale.length).toBeGreaterThanOrEqual(1);
			for (const line of rec.rationale) expect(line.trim().length).toBeGreaterThan(0);
		}
	});

	it('keeps the trade words out of it', () => {
		const said = recs.flatMap((r) => r.rationale).join(' ');
		for (const jargon of ['MAD', 'percolation', 'evapotranspiration', 'hydrozone', 'PAW']) {
			expect(said).not.toContain(jargon);
		}
		expect(said).not.toMatch(/\bET\b/);
	});

	it('owns up when the morning is too short for everything', () => {
		const yard = mixedYard();
		const tight = { startMin: 240, endMin: 250, days: [1, 3, 5] };
		const recs = recommendSchedules(yard, mixedZones, [mixedLayout()], mixedNets, {
			window: tight
		});
		expect(recs.length).toBeGreaterThan(0);
		const tightTalk = recs.flatMap((r) => r.rationale).filter((l) => l.includes('tight'));
		expect(tightTalk.length).toBeGreaterThan(0);
	});
});
