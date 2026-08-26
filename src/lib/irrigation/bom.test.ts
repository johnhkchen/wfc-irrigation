import { describe, expect, it } from 'vitest';
import {
	LAYING_ITEM,
	SWEPT_BEND_ITEM,
	arcBand,
	billOfMaterials,
	pipeQuantityM,
	stationPipeMeters
} from './bom';
import type { BomLine, SupplyParts } from './bom';
import { materialize } from './materialize';
import type { DripSystem, PipeClass, PipeSegment } from './components';
import { controlZoneKit } from './components';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { IrrigationPlan, SprinklerHead, Vec2 } from './types';
import { emptyManifold } from './manifold';

const roll = (totalM: number) => Math.ceil((totalM * 1.1) / 5) * 5;

/**
 * Elbows the sample yard's list carried before T-001-05's bend rules landed —
 * every turn cell bought a fitting. Recorded here so the reclassification has
 * something to be measured against.
 */
const ELBOWS_BEFORE_BEND_RULES = 36;

// ---------------------------------------------------------------------------
// The real thing: the sample yard, planned and materialized end to end.
// ---------------------------------------------------------------------------

describe('billOfMaterials over the sample yard', () => {
	it('counts every head, pipe class, fitting, device and kit', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		expect(plan.dripNets.length).toBeGreaterThan(0);
		expect(plan.sprinklers.length).toBeGreaterThan(0);

		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const bom = billOfMaterials(plan, systems);

		// Heads: the lines partition the placed heads, none lost or double-counted.
		const headCount = plan.sprinklers.reduce((n, layout) => n + layout.heads.length, 0);
		expect(headCount).toBeGreaterThan(0);
		const headLines = bom.filter((l) => l.category === 'head');
		expect(headLines.reduce((n, l) => n + l.quantity, 0)).toBe(headCount);

		// Lateral pipe: the materialized nets' tubing, +10% waste, rounded to 5 m.
		const lateralM = systems.reduce(
			(sum, s) =>
				sum +
				s.segments
					.filter((seg) => seg.class === 'lateral-13mm')
					.reduce((n, seg) => n + seg.lengthM, 0),
			0
		);
		const lateral = bom.find((l) => l.category === 'pipe' && l.item === 'lateral-13mm');
		expect(lateral?.unit).toBe('m');
		expect(lateral?.quantity).toBe(roll(lateralM));

		// One kit per drip system.
		const kit = bom.find((l) => l.category === 'control-zone');
		expect(kit?.quantity).toBe(systems.length);
		expect(kit?.unit).toBe('each');

		// Every category shows up, and nothing lists a zero.
		for (const category of ['head', 'pipe', 'fitting', 'device', 'control-zone'] as const) {
			expect(
				bom.some((l) => l.category === category),
				`${category} missing`
			).toBe(true);
		}
		for (const line of bom) expect(line.quantity, line.item).toBeGreaterThan(0);

		// Deterministic: same inputs, same list, right down to the order.
		expect(billOfMaterials(plan, systems)).toEqual(bom);
	});

	it('sweeps poly corners instead of buying elbows for them', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const bom = billOfMaterials(plan, systems);

		// Both fitting lines are exactly what the systems carry.
		const elbows = systems.reduce(
			(n, s) => n + s.fittings.filter((f) => f.kind === 'elbow').length,
			0
		);
		const bends = systems.reduce((n, s) => n + s.bends, 0);
		expect(bom.find((l) => l.item === 'elbow')?.quantity ?? 0).toBe(elbows);
		expect(bends).toBeGreaterThan(0);

		const swept = bom.find((l) => l.item === SWEPT_BEND_ITEM);
		expect(swept?.category).toBe('fitting');
		expect(swept?.quantity).toBe(bends);

		// The whole point of T-001-05: fewer elbows than the pass used to buy.
		expect(elbows).toBeLessThan(ELBOWS_BEFORE_BEND_RULES);
	});

	it('orders by category then item', { timeout: 60_000 }, () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				sampleZones.find((z) => z.id === net.zoneId)!,
				sampleYard
			)
		);
		const bom = billOfMaterials(plan, systems);

		const order: BomLine['category'][] = ['head', 'pipe', 'fitting', 'device', 'control-zone'];
		const ranks = bom.map((l) => order.indexOf(l.category));
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

		for (const category of order) {
			const items = bom.filter((l) => l.category === category).map((l) => l.item);
			expect(items).toEqual([...items].sort());
		}
	});
});

// ---------------------------------------------------------------------------
// A micro-fixture: four heads on the four arc-band boundaries, and two pipe
// classes with lengths that pin the +10%/5 m rounding.
// ---------------------------------------------------------------------------

const at: Vec2 = [0, 0];

const head = (id: string, arcDeg: number): SprinklerHead => ({
	id,
	zoneId: 'z-hand',
	plotId: 'p-hand',
	at,
	modelId: 'spray-15',
	radiusM: 3.7,
	arcStartDeg: 0,
	arcDeg,
	flowLpm: 1
});

const segment = (id: string, cls: PipeClass, lengthM: number): PipeSegment => ({
	id,
	class: cls,
	from: at,
	to: [lengthM, 0],
	lengthM
});

const handPlan = {
	yard: sampleYard,
	zones: [],
	sprinklers: [
		{
			zoneId: 'z-hand',
			modelId: 'spray-15',
			heads: [head('h-q', 90), head('h-h', 180), head('h-f', 270), head('h-360', 360)],
			rows: [],
			spacingM: 3.7,
			notes: []
		}
	],
	dripNets: [],
	laterals: [],
	manifold: emptyManifold(sampleYard),
	report: {
		grid: { origin: at, cellM: 1, cols: 0, rows: 0, mmPerWeek: new Float32Array(0) },
		zones: []
	}
} satisfies IrrigationPlan;

// 4.5 m of lateral → 4.95 m with waste → one 5 m increment.
// 46 m of mainline → 50.6 m with waste → eleven 5 m increments = 55 m.
const handSystem: DripSystem = {
	zoneId: 'z-hand',
	kit: controlZoneKit('point-emitter'),
	segments: [segment('s-lat', 'lateral-13mm', 4.5), segment('s-main', 'mainline', 46)],
	fittings: [],
	bends: 0,
	devices: [],
	edges: [],
	notes: []
};

describe('arc bands and pipe rounding', () => {
	it('bands arcs at exactly 135, 225 and 360 degrees', () => {
		expect(arcBand(90)).toBe('Q');
		expect(arcBand(135)).toBe('Q');
		expect(arcBand(180)).toBe('H');
		expect(arcBand(225)).toBe('H');
		expect(arcBand(270)).toBe('F');
		expect(arcBand(359.9)).toBe('F');
		expect(arcBand(360)).toBe('360');
	});

	it('gives each arc band its own head line', () => {
		const bom = billOfMaterials(handPlan, [handSystem]);
		const heads = bom.filter((l) => l.category === 'head');
		expect(heads.map((l) => l.item)).toEqual([
			'spray-15 3.7m 360',
			'spray-15 3.7m F',
			'spray-15 3.7m H',
			'spray-15 3.7m Q'
		]);
		for (const line of heads) expect(line.quantity).toBe(1);
	});

	it('buys pipe in 5 m increments after a 10% waste allowance', () => {
		expect(pipeQuantityM(4.5)).toBe(5);
		expect(pipeQuantityM(46)).toBe(55);

		const bom = billOfMaterials(handPlan, [handSystem]);
		const pipe = bom.filter((l) => l.category === 'pipe');
		// The laying line rides alongside the classes (T-022-01): the same
		// meters, said as the day of work they are rather than as the parts
		// they are bought as. It rounds up whole meters, like the trench line.
		expect(pipe.map((l) => [l.item, l.quantity, l.unit])).toEqual([
			['lateral-13mm', 5, 'm'],
			['mainline', 55, 'm'],
			[LAYING_ITEM, 51, 'm']
		]);
	});

	it('lists one control-zone kit per system', () => {
		const bom = billOfMaterials(handPlan, [handSystem, handSystem]);
		const kit = bom.filter((l) => l.category === 'control-zone');
		expect(kit).toHaveLength(1);
		expect(kit[0].quantity).toBe(2);
		expect(kit[0].unit).toBe('each');
	});
});

// ---------------------------------------------------------------------------
// The supply half (T-009-02): laterals per station, mainline, and the trench.
// ---------------------------------------------------------------------------

describe('stationPipeMeters', () => {
	const supply: SupplyParts = {
		lateralSystems: [
			{ ...handSystem, zoneId: 'z-a-s1', segments: [segment('s1', 'lateral-19mm', 20)] },
			{ ...handSystem, zoneId: 'z-a-s2', segments: [segment('s2', 'lateral-19mm', 30)] }
		]
	};

	it('gives each valve its own lateral meters', () => {
		const rows = stationPipeMeters(supply);
		expect(rows.map((r) => [r.stationId, r.lateralM])).toEqual([
			['z-a-s1', 20],
			['z-a-s2', 30]
		]);
		// No manifold in hand: nothing to say about mainline, and it says zero.
		expect(rows.every((r) => r.mainlineM === 0)).toBe(true);
	});

	it('counts only 19 mm lateral, not whatever else a system carries', () => {
		const mixed: SupplyParts = {
			lateralSystems: [
				{
					...handSystem,
					zoneId: 'z-b-s1',
					segments: [segment('s1', 'lateral-19mm', 12), segment('s2', 'feeder-6mm', 0.3)]
				}
			]
		};
		expect(stationPipeMeters(mixed)[0].lateralM).toBe(12);
	});

	it('has nothing to say about a plan with no supply at all', () => {
		expect(stationPipeMeters({})).toEqual([]);
	});
});

describe('the parts list with the supply half in hand', () => {
	const lateralSystems = [
		{ ...handSystem, zoneId: 'z-a-s1', segments: [segment('s1', 'lateral-19mm', 20)] },
		{ ...handSystem, zoneId: 'z-a-s2', segments: [segment('s2', 'lateral-19mm', 30)] }
	];

	it('breaks the 19 mm lateral out per station on the line that buys it', () => {
		const bom = billOfMaterials(handPlan, [handSystem], { lateralSystems });
		const line = bom.find((l) => l.item === 'lateral-19mm')!;
		expect(line.category).toBe('pipe');
		// 50 m laid → 55 m with waste → eleven 5 m increments.
		expect(line.quantity).toBe(roll(50));
		expect(line.spec).toContain('z-a-s1 20.0');
		expect(line.spec).toContain('z-a-s2 30.0');
	});

	it('leaves the list exactly as it was when no supply is handed in', () => {
		expect(billOfMaterials(handPlan, [handSystem], {})).toEqual(
			billOfMaterials(handPlan, [handSystem])
		);
	});

	it('does not buy the heads on a lateral twice', () => {
		// A lateral's devices ARE the heads, already counted off the layouts.
		const withHead = [
			{
				...lateralSystems[0],
				devices: [{ id: 'dev-1', kind: 'sprinkler-head' as const, at, flowLph: 600 }]
			}
		];
		const bom = billOfMaterials(handPlan, [handSystem], { lateralSystems: withHead });
		expect(bom.filter((l) => l.item === 'sprinkler-head')).toHaveLength(0);
		const headCount = bom.filter((l) => l.category === 'head').reduce((n, l) => n + l.quantity, 0);
		expect(headCount).toBe(4);
	});
});
