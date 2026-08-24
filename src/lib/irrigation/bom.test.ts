import { describe, expect, it } from 'vitest';
import { arcBand, billOfMaterials, pipeQuantityM } from './bom';
import type { BomLine } from './bom';
import { materialize } from './materialize';
import type { DripSystem, PipeClass, PipeSegment } from './components';
import { controlZoneKit } from './components';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { IrrigationPlan, SprinklerHead, Vec2 } from './types';

const roll = (totalM: number) => Math.ceil((totalM * 1.1) / 5) * 5;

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
			spacingM: 3.7,
			notes: []
		}
	],
	dripNets: [],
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
		expect(pipe.map((l) => [l.item, l.quantity, l.unit])).toEqual([
			['lateral-13mm', 5, 'm'],
			['mainline', 55, 'm']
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
