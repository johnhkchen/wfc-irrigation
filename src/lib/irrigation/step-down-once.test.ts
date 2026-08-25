/**
 * T-016-04 — step down once.
 *
 * Pipe now says which side of the regulator it lives on, and `pressure.ts`
 * reads that back off a finished system: pressurized → low exactly once, at
 * the control-zone kit and nowhere else, never back up, and never at all on a
 * sprinkler run. These are the tests that trust the validator the way the
 * solver tests trust `validateNetwork` — every fixture is laid, materialized,
 * and re-asked; and the parts list is checked to buy exactly one kit per drip
 * valve, no more and no fewer.
 */
import { describe, expect, it } from 'vitest';
import {
	CONTROL_ZONE_STAGE_ORDER,
	PIPE_CLASSES,
	PIPE_CLASS_ORDER,
	POINT_EMITTER_REGULATOR_KPA,
	TAPE_REGULATOR_KPA,
	coarserInDomain,
	controlZoneKit,
	pressureDomainOf
} from './components';
import type { DripSystem, PipeClass } from './components';
import { CONTROL_ZONE_ITEM, billOfMaterials } from './bom';
import { stepDowns, validatePressureDomains } from './pressure';
import { KIT_NODE_ID, materialize } from './materialize';
import { materializeLaterals } from './laterals';
import { headworksSummary, planHeadworks } from './headworks';
import { planElectrical } from './electrical';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import type { Hydrozone, IrrigationPlan, Yard } from './types';

// ---------------------------------------------------------------------------
// The spec itself
// ---------------------------------------------------------------------------

describe('pressure domains on the pipe spec', () => {
	it('puts the mainline and the 19 mm lateral above the regulator, the drip below', () => {
		expect(pressureDomainOf('mainline')).toBe('pressurized');
		expect(pressureDomainOf('lateral-19mm')).toBe('pressurized');
		expect(pressureDomainOf('lateral-13mm')).toBe('low');
		expect(pressureDomainOf('feeder-6mm')).toBe('low');
		expect(pressureDomainOf('drip-tape')).toBe('low');
	});

	it('gives every class a domain, and never flips back coarse-to-fine', () => {
		let seenLow = false;
		for (const cls of PIPE_CLASS_ORDER) {
			const domain = PIPE_CLASSES[cls].pressureDomain;
			expect(domain, cls).toBeDefined();
			if (domain === 'low') seenLow = true;
			// Coarse to fine, the list crosses the regulator once and stays across.
			else expect(seenLow, cls).toBe(false);
		}
		expect(seenLow).toBe(true);
	});

	it('will not upsize a drip lateral into pressurized pipe', () => {
		// A sprinkler lateral has somewhere coarser to go; the drip lateral does
		// not, because the next size up is on the other side of the regulator.
		expect(coarserInDomain('lateral-19mm')).toBe('mainline');
		expect(coarserInDomain('feeder-6mm')).toBe('lateral-13mm');
		expect(coarserInDomain('lateral-13mm')).toBeNull();
		expect(coarserInDomain('mainline')).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// The validator, on hand-built systems that break each rule one at a time
// ---------------------------------------------------------------------------

const kitRef = { kind: 'kit', id: KIT_NODE_ID } as const;

/** A one-run system: kit → one segment of `cls` → one device. */
function bare(cls: PipeClass, kind: DripSystem['devices'][number]['kind']): DripSystem {
	return {
		zoneId: 'z-hand',
		kit: controlZoneKit(kind === 'inline-tape' ? 'tape' : 'point-emitter'),
		segments: [{ id: 'seg-1', class: cls, from: [0, 0], to: [4, 0], lengthM: 4 }],
		fittings: [],
		bends: 0,
		devices: [{ id: 'dev-1', kind, at: [4, 0], flowLph: 4 }],
		edges: [
			{ child: { kind: 'segment', id: 'seg-1' }, parent: kitRef },
			{ child: { kind: 'device', id: 'dev-1' }, parent: { kind: 'segment', id: 'seg-1' } }
		],
		notes: []
	};
}

describe('validatePressureDomains', () => {
	it('passes a drip run that steps down once, at its kit', () => {
		const system = bare('lateral-13mm', 'emitter-pc');
		expect(validatePressureDomains(system)).toEqual([]);
		const crossings = stepDowns(system);
		expect(crossings).toHaveLength(1);
		expect(crossings[0].from).toEqual(kitRef);
	});

	it('passes a sprinkler run, which crosses nothing and needs no kit', () => {
		const system = bare('lateral-19mm', 'sprinkler-head');
		expect(stepDowns(system)).toEqual([]);
		expect(validatePressureDomains(system)).toEqual([]);
	});

	it('refuses drip tubing hung straight off pressurized pipe', () => {
		// mainline → dripline mid-run: the free adapter this ticket exists to ban.
		const system = bare('lateral-13mm', 'emitter-pc');
		system.segments.unshift({
			id: 'seg-0',
			class: 'mainline',
			from: [-6, 0],
			to: [0, 0],
			lengthM: 6
		});
		system.edges[0] = {
			child: { kind: 'segment', id: 'seg-1' },
			parent: { kind: 'segment', id: 'seg-0' }
		};
		system.edges.unshift({ child: { kind: 'segment', id: 'seg-0' }, parent: kitRef });

		const v = validatePressureDomains(system);
		expect(v.join('\n')).toContain('control-zone kit');
		expect(v.some((line) => line.includes('segment seg-1'))).toBe(true);
	});

	it('refuses pressurized pipe below the regulator', () => {
		const system = bare('lateral-13mm', 'emitter-pc');
		system.segments.push({
			id: 'seg-2',
			class: 'lateral-19mm',
			from: [4, 0],
			to: [8, 0],
			lengthM: 4
		});
		system.edges.push({
			child: { kind: 'segment', id: 'seg-2' },
			parent: { kind: 'segment', id: 'seg-1' }
		});
		expect(validatePressureDomains(system).join('\n')).toContain('never steps back up');
	});

	it('refuses a sprinkler fed through a step-down', () => {
		const system = bare('lateral-13mm', 'sprinkler-head');
		expect(validatePressureDomains(system).join('\n')).toContain('line pressure');
	});

	it('refuses the wrong regulator for the zone style', () => {
		const tape = bare('lateral-13mm', 'inline-tape');
		expect(validatePressureDomains(tape)).toEqual([]);
		expect(tape.kit.regulatorKPa).toBe(TAPE_REGULATOR_KPA);

		const wrong = { ...tape, kit: controlZoneKit('point-emitter') };
		const v = validatePressureDomains(wrong).join('\n');
		expect(v).toContain(`${POINT_EMITTER_REGULATOR_KPA} kPa`);
		expect(v).toContain(`${TAPE_REGULATOR_KPA} kPa`);
	});

	it('refuses a kit plumbed out of its safety order', () => {
		const system = bare('lateral-13mm', 'emitter-pc');
		const shuffled = {
			...system,
			kit: { ...system.kit, components: [...system.kit.components].reverse() }
		};
		expect(validatePressureDomains(shuffled).join('\n')).toContain(
			CONTROL_ZONE_STAGE_ORDER.join(' → ')
		);
	});
});

// ---------------------------------------------------------------------------
// The fixtures, laid end to end
// ---------------------------------------------------------------------------

/** Everything one fixture needs said once: the plan and its materialized parts. */
function laid(yard: Yard, zones: Hydrozone[]) {
	const plan = buildPlan(yard, zones, { seed: 1 });
	const dripSystems = plan.dripNets.map((net) =>
		materialize(
			net,
			zones.find((z) => z.id === net.zoneId)!,
			yard
		)
	);
	const lateralSystems = plan.laterals
		.filter((lateral) => lateral.net !== null)
		.map((lateral) => materializeLaterals(lateral, yard));
	const stations =
		plan.stations ?? buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard));
	const full: IrrigationPlan = { ...plan, stations };
	const bom = billOfMaterials(full, dripSystems, {
		lateralSystems,
		manifold: plan.manifold
	});
	const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, yard);
	const headworks = planHeadworks({ stations, zones, electrical, bom });
	return { plan: full, dripSystems, lateralSystems, bom, headworks, stations };
}

const fixtures: Array<[string, Yard, Hydrozone[]]> = [
	['the sample yard', sampleYard, sampleZones],
	['the hilly yard', hillyYard, hillyZones],
	['the madrona yard', madronaYard, madronaZones],
	['the crescent yard', crescentYard(), crescentZones()]
];

describe.each(fixtures)('%s', (_name, yard, zones) => {
	const { plan, dripSystems, lateralSystems, bom, headworks, stations } = laid(yard, zones);

	it('steps every drip zone down once, at its kit', { timeout: 120_000 }, () => {
		expect(dripSystems.length).toBeGreaterThan(0);
		for (const system of dripSystems) {
			expect(validatePressureDomains(system, { headworks }), system.zoneId).toEqual([]);
			// One per branch leaving the kit, and every one of them AT the kit —
			// the path check (exactly one crossing per emitter) is the validator's.
			const crossings = stepDowns(system);
			expect(crossings.length, system.zoneId).toBeGreaterThan(0);
			for (const crossing of crossings) expect(crossing.from.kind, system.zoneId).toBe('kit');
		}
	});

	it('runs every sprinkler lateral at line pressure, start to finish', () => {
		expect(lateralSystems.length).toBeGreaterThan(0);
		for (const system of lateralSystems) {
			expect(validatePressureDomains(system, { headworks }), system.zoneId).toEqual([]);
			expect(stepDowns(system), system.zoneId).toEqual([]);
		}
	});

	it('buys one kit per drip valve — no more, no fewer', () => {
		const dripValves = stations.filter((station) => station.emitterCells !== undefined);
		expect(dripValves.length).toBeGreaterThan(0);

		const kitLine = bom.find((line) => line.item === CONTROL_ZONE_ITEM);
		expect(kitLine?.category).toBe('control-zone');
		expect(kitLine?.quantity).toBe(dripValves.length);

		// …and the strip on the plan draws exactly the kits the list buys.
		const drawn = headworks.parts.filter((part) => part.kind === 'control-zone').length;
		expect(drawn).toBe(dripValves.length);
		expect(headworksSummary(headworks)).toContain(
			`${drawn} filter + reducer ${drawn === 1 ? 'kit' : 'kits'}`
		);
	});

	it('never lists drip tubing without a kit between it and the pressurized pipe', () => {
		const lowPipe = bom.filter(
			(line) =>
				line.category === 'pipe' &&
				line.item in PIPE_CLASSES &&
				pressureDomainOf(line.item as PipeClass) === 'low'
		);
		const kitLine = bom.find((line) => line.item === CONTROL_ZONE_ITEM);
		if (lowPipe.length > 0) expect(kitLine?.quantity ?? 0).toBeGreaterThan(0);

		// Every meter of low-pressure pipe on the list belongs to a system that
		// really does sit under a kit — which is what the validator just said.
		for (const system of [...dripSystems, ...lateralSystems]) {
			const low = system.segments.filter((seg) => pressureDomainOf(seg.class) === 'low');
			if (low.length === 0) continue;
			const crossings = stepDowns(system);
			expect(crossings.length, system.zoneId).toBeGreaterThan(0);
			for (const crossing of crossings) expect(crossing.from.kind, system.zoneId).toBe('kit');
		}
	});

	it('sits every step-down downstream of the headworks backflow', () => {
		const backflow = headworks.parts.find((part) => part.kind === 'backflow');
		expect(backflow).toBeDefined();
		for (const part of headworks.parts.filter((p) => p.kind === 'control-zone')) {
			expect(part.at[0], part.id).toBeGreaterThan(backflow!.at[0]);
		}
	});

	it('never upsized a drip spine across the regulator', () => {
		// Rung 2 of the ladder promotes a trunk spine a size coarser, and the
		// promoted class rides on the cells. Whatever it chose, it stayed below
		// the regulator — a drip cell is never pressurized pipe.
		const promoted = plan.dripNets.flatMap((net) =>
			net.cells
				.filter((cell) => cell.pipeClass !== undefined)
				.map((cell) => `${net.zoneId} (${cell.col},${cell.row}) ${cell.pipeClass}`)
		);
		expect(
			promoted.filter((row) => !row.endsWith('lateral-13mm') && !row.endsWith('feeder-6mm'))
		).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// A drip zone on two valves takes two kits — the economy said out loud
// ---------------------------------------------------------------------------

describe('a drip zone cut onto two valves', () => {
	it('hangs a second kit and buys it', () => {
		const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
		const dripZone = sampleZones.find((z) => z.method === 'drip')!;
		const net = plan.dripNets.find((n) => n.zoneId === dripZone.id)!;

		// Cut this zone's valve in two by hand: half its cells on each, exactly
		// the shape the ladder's rung 3 hands back (stations.ts `StationSplits`).
		const ids = net.cells.map((cell) => `c${cell.col}-r${cell.row}`);
		const half = Math.floor(ids.length / 2);
		const splits = new Map([[dripZone.id, [ids.slice(0, half), ids.slice(half)]]]);
		const stations = buildStations(
			plan.sprinklers,
			plan.dripNets,
			effectiveSupplyLpm(sampleYard),
			1,
			{ splits }
		);
		expect(stations.filter((s) => s.zoneId === dripZone.id)).toHaveLength(2);

		const dripSystems = plan.dripNets.map((n) =>
			materialize(
				n,
				sampleZones.find((z) => z.id === n.zoneId)!,
				sampleYard
			)
		);
		const bom = billOfMaterials({ ...plan, stations }, dripSystems, {
			manifold: plan.manifold
		});
		const electrical = planElectrical(stations, plan.sprinklers, plan.dripNets, sampleYard);
		const works = planHeadworks({ stations, zones: sampleZones, electrical, bom });

		const dripValves = stations.filter((s) => s.emitterCells !== undefined).length;
		expect(bom.find((line) => line.item === CONTROL_ZONE_ITEM)?.quantity).toBe(dripValves);
		expect(works.parts.filter((p) => p.kind === 'control-zone')).toHaveLength(dripValves);
		expect(
			works.parts.filter((p) => p.kind === 'control-zone' && p.zoneId === dripZone.id)
		).toHaveLength(2);
		expect(bom.find((line) => line.item === CONTROL_ZONE_ITEM)?.spec).toContain(
			`${dripZone.id} runs off 2 valves`
		);
	});
});
