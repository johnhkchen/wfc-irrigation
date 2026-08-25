import { describe, expect, it } from 'vitest';
import { billOfMaterials } from './bom';
import { electricalBom, planElectrical } from './electrical';
import {
	CONTROL_ZONE_ITEM,
	SOLENOID_ITEM,
	headworksSummary,
	headworksWordLines,
	inSentence,
	planHeadworks,
	timerItem
} from './headworks';
import { TIMER_BESIDE_M, nearestWall, placeTimer } from './tap';
import { dist } from './geometry';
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

describe('headworksSummary', () => {
	it('says what is in the assembly, counted off the assembly itself', () => {
		const valves = kinds(works, 'valve').length;
		const kits = kinds(works, 'control-zone').length;
		expect(headworksSummary(works)).toBe(
			`Timer, backflow, ${valves} valves, ${kits} filter + reducer kits`
		);
	});

	it('counts one of a thing in the singular', () => {
		const one: Headworks = {
			parts: works.parts.filter(
				(p) => p.kind === 'timer' || p.id === 'backflow' || p.id === 'valve-1'
			),
			size: works.size
		};
		expect(headworksSummary(one)).toBe('Timer, backflow, 1 valve');
	});

	it('has nothing to say about an assembly with no parts', () => {
		expect(headworksSummary({ parts: [], size: [0, 0] })).toBe('');
	});
});

describe('placeTimer', () => {
	it('hangs the timer on the wall by the tap, a step along it', () => {
		const at = placeTimer(sampleYard);
		const near = nearestWall(sampleYard, at);
		expect(near).not.toBeNull();
		// On the wall — within a millimeter of it — and not on top of the tap.
		expect(near!.distM).toBeLessThan(1e-3);
		expect(dist(at, sampleYard.poc)).toBeGreaterThan(0.5);
	});

	it('never runs off the end of the wall it is on', () => {
		for (const poc of [
			[9.2, 6.8],
			[22.4, 6.8],
			[10, 13.6],
			[16, 6.5]
		] as const) {
			const yard: Yard = { ...sampleYard, poc: [poc[0], poc[1]] };
			const at = placeTimer(yard);
			expect(nearestWall(yard, at)!.distM, `${poc}`).toBeLessThan(1e-3);
			expect(at[0], `${poc}`).toBeGreaterThanOrEqual(0);
			expect(at[1], `${poc}`).toBeGreaterThanOrEqual(0);
			expect(at[0], `${poc}`).toBeLessThanOrEqual(yard.size[0]);
			expect(at[1], `${poc}`).toBeLessThanOrEqual(yard.size[1]);
		}
	});

	it('stands it beside a tap with no wall near enough', () => {
		const bare: Yard = { ...sampleYard, plots: [], poc: [2, 6.8] };
		expect(placeTimer(bare)).toEqual([2 + TIMER_BESIDE_M, 6.8]);
	});

	it('is the same spot every time', () => {
		expect(placeTimer(sampleYard)).toEqual(placeTimer(sampleYard));
	});
});
