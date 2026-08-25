import { describe, expect, it } from 'vitest';
import { billOfMaterials } from './bom';
import { electricalBom, planElectrical } from './electrical';
import {
	CONTROL_ZONE_ITEM,
	HEADWORKS_UNIT_MAX_M,
	HEADWORKS_UNIT_MIN_M,
	SOLENOID_ITEM,
	headworksWordLines,
	inSentence,
	placeHeadworks,
	planHeadworks,
	timerItem
} from './headworks';
import type { Headworks } from './headworks';
import { materialize } from './materialize';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { Yard } from './types';

/** The sample yard's tap: what T-003-01 says this house can safely give. */
const CAPACITY_LPM = 30;

const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);
const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard);

const systems = plan.dripNets
	.map((net) => {
		const zone = sampleZones.find((z) => z.id === net.zoneId);
		return zone ? materialize(net, zone, sampleYard) : null;
	})
	.filter((s) => s !== null);

const bom = [
	...billOfMaterials(
		{
			yard: sampleYard,
			zones: sampleZones,
			sprinklers: plan.sprinklers,
			dripNets: plan.dripNets,
			laterals: plan.laterals,
			manifold: plan.manifold,
			report: plan.report
		},
		systems
	),
	...electricalBom(electrical)
];

const works = planHeadworks({ stations, zones: sampleZones, electrical, bom });

const kinds = (w: Headworks, kind: string): typeof w.parts =>
	w.parts.filter((p) => p.kind === kind);

describe('planHeadworks', () => {
	it('assembles the timer, the backflow preventer and one valve per station', () => {
		expect(stations.length).toBeGreaterThan(0);
		expect(kinds(works, 'timer')).toHaveLength(1);
		expect(kinds(works, 'backflow')).toHaveLength(1);
		expect(kinds(works, 'valve')).toHaveLength(stations.length);
	});

	it('numbers the valves the way the station cards do — station 1 is valve 1', () => {
		const valves = kinds(works, 'valve');
		valves.forEach((valve, i) => {
			expect(valve.station).toBe(i + 1);
			expect(valve.zoneId).toBe(stations[i].zoneId);
			expect(valve.word).toBe(`Valve ${i + 1}`);
		});
	});

	it('gives every glyph a word of its own — never an icon alone', () => {
		for (const part of works.parts) {
			expect(part.glyph.length, part.id).toBeGreaterThan(0);
			expect(part.word.trim(), part.id).not.toBe('');
			expect(part.label.trim(), part.id).not.toBe('');
		}
	});

	it('says what each part is in plain voice', () => {
		const timer = kinds(works, 'timer')[0];
		expect(timer.label).toBe(
			`Timer — ${electrical.controllerStations} stations, on the wall by the tap`
		);
		const bedValve = kinds(works, 'valve').find((v) => v.zoneId === 'z-bed');
		expect(bedValve?.label).toBe(`Valve ${bedValve?.station} — fence bed`);
		expect(kinds(works, 'control-zone')[0].label).toBe(
			'Filter + pressure reducer — protects the drip'
		);
	});

	it('names parts only as the parts list already names them', () => {
		const items = new Set(bom.map((line) => line.item));
		for (const part of works.parts) {
			if (part.bomItem === undefined) continue;
			expect(items, part.id).toContain(part.bomItem);
		}
		expect(kinds(works, 'timer')[0].bomItem).toBe(timerItem(electrical.controllerStations));
		expect(kinds(works, 'valve')[0].bomItem).toBe(SOLENOID_ITEM);
		expect(kinds(works, 'control-zone')[0].bomItem).toBe(CONTROL_ZONE_ITEM);
	});

	it('claims no part the list does not buy', () => {
		const bare = planHeadworks({ stations, zones: sampleZones, electrical, bom: [] });
		for (const part of bare.parts) expect(part.bomItem, part.id).toBeUndefined();
	});

	it('hangs one control-zone kit per drip zone, under that zone’s first valve', () => {
		const dripZones = sampleZones.filter((z) => z.method === 'drip');
		const kits = kinds(works, 'control-zone');
		expect(kits.map((k) => k.zoneId)).toEqual(dripZones.map((z) => z.id));
		// One kit per drip zone is exactly what the parts list buys.
		const kitLine = bom.find((line) => line.item === CONTROL_ZONE_ITEM);
		expect(kits).toHaveLength(kitLine?.quantity ?? 0);
		for (const kit of kits) {
			const first = kinds(works, 'valve').find((v) => v.zoneId === kit.zoneId);
			expect(kit.at[0], kit.zoneId).toBe(first?.at[0]);
			expect(kit.at[1], kit.zoneId).toBeGreaterThan(first?.at[1] ?? 0);
		}
	});

	it('sprays no valves over ground nothing controls', () => {
		const empty = planHeadworks({ stations: [], zones: sampleZones, electrical, bom });
		expect(empty.parts).toEqual([]);
		expect(empty.size).toEqual([0, 0]);
	});

	it('is the same assembly every time', () => {
		expect(planHeadworks({ stations, zones: sampleZones, electrical, bom })).toEqual(works);
	});

	it('keeps every part inside the strip it reports', () => {
		for (const part of works.parts) {
			expect(part.at[0], part.id).toBeGreaterThanOrEqual(0);
			expect(part.at[0], part.id).toBeLessThanOrEqual(works.size[0]);
			expect(part.at[1], part.id).toBeGreaterThanOrEqual(0);
			expect(part.at[1], part.id).toBeLessThanOrEqual(works.size[1]);
		}
	});
});

describe('inSentence', () => {
	it('lowercases a heading-style name and leaves a proper one alone', () => {
		expect(inSentence('Fence bed')).toBe('fence bed');
		expect(inSentence('BBQ corner')).toBe('BBQ corner');
		expect(inSentence('')).toBe('');
	});
});

describe('headworksWordLines', () => {
	it('breaks a long word onto a second line, on a space and never inside a word', () => {
		expect(headworksWordLines('Filter + reducer')).toEqual(['Filter +', 'reducer']);
		expect(headworksWordLines('Timer')).toEqual(['Timer']);
		expect(headworksWordLines('Backflow')).toEqual(['Backflow']);
		expect(headworksWordLines('Valve 10')).toEqual(['Valve 10']);
	});

	it('keeps every part’s word inside two lines', () => {
		for (const part of works.parts) {
			expect(headworksWordLines(part.word), part.id).toHaveLength(part.word.length > 9 ? 2 : 1);
		}
	});
});

describe('placeHeadworks', () => {
	it('takes the side of the tap with more open ground', () => {
		// The sample tap sits at the house's front-east corner: west has the room.
		expect(placeHeadworks(sampleYard, works).side).toBe('west');
		const westTap: Yard = { ...sampleYard, poc: [2, 6.8] };
		expect(placeHeadworks(westTap, works).side).toBe('east');
	});

	it('keeps the whole strip on the plan', () => {
		for (const poc of [
			[0, 0],
			[30, 20],
			[15, 10],
			[22.4, 6.8]
		] as const) {
			const yard: Yard = { ...sampleYard, poc: [poc[0], poc[1]] };
			const { origin, unitM } = placeHeadworks(yard, works);
			expect(unitM).toBeGreaterThanOrEqual(HEADWORKS_UNIT_MIN_M);
			expect(unitM).toBeLessThanOrEqual(HEADWORKS_UNIT_MAX_M);
			expect(origin[0], `${poc}`).toBeGreaterThanOrEqual(0);
			expect(origin[1], `${poc}`).toBeGreaterThanOrEqual(0);
			expect(origin[0] + works.size[0] * unitM, `${poc}`).toBeLessThanOrEqual(yard.size[0] + 1e-9);
			expect(origin[1] + works.size[1] * unitM, `${poc}`).toBeLessThanOrEqual(yard.size[1] + 1e-9);
		}
	});

	it('hangs the strip below the tap, never over it', () => {
		const { origin } = placeHeadworks(sampleYard, works);
		expect(origin[1]).toBeGreaterThan(sampleYard.poc[1]);
	});
});
