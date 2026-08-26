import { describe, expect, it } from 'vitest';
import {
	ASSUMED_STATIC_KPA,
	SUPPLY_STUB_NOTE,
	describeTapMove,
	nearestOnRing,
	nearestWall,
	snapTap,
	structureWalls,
	tallyPlan,
	tapPressureKPa,
	worstHeadMargin
} from './tap';
import type { PlanTally } from './tap';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { buildPlan } from './plan';
import { materialize } from './materialize';
import { materializeLaterals } from './laterals';
import { planElectrical } from './electrical';
import { buildStations } from './stations';
import { effectiveSupplyLpm } from './supply';
import type { Vec2, Yard } from './types';

/** The house is the only building in the sample yard: x 10..22, y 6.5..14. */
const HOUSE_EAST_X = 22;

/** The whole plan, priced, for a yard whose tap sits wherever you put it. */
function tallyAt(poc: Vec2, opts: { tapIn?: boolean } = {}): ReturnType<typeof tallyPlan> {
	const yard: Yard = { ...sampleYard, poc };
	const plan = buildPlan(yard, sampleZones, { seed: 1, ...opts });
	const stations = buildStations(plan.sprinklers, plan.dripNets, effectiveSupplyLpm(yard), 1);
	return tallyPlan({
		yard,
		zones: sampleZones,
		sprinklers: plan.sprinklers,
		dripSystems: plan.dripNets
			.map((net) => {
				const zone = sampleZones.find((z) => z.id === net.zoneId);
				return zone ? materialize(net, zone, yard) : null;
			})
			.filter((s) => s !== null),
		lateralSystems: plan.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, yard)),
		manifold: plan.manifold,
		electrical: planElectrical(stations, plan.sprinklers, plan.dripNets, yard, {
			manifold: plan.manifold
		})
	});
}

describe('where a tap may go', () => {
	it('finds every wall of every building, and nothing else', () => {
		const walls = structureWalls(sampleYard);
		expect(walls).toHaveLength(4);
		expect(new Set(walls.map((w) => w.plotId))).toEqual(new Set(['house']));
		expect(walls.every((w) => w.name === 'House')).toBe(true);
	});

	it('has no walls in a yard with no buildings', () => {
		const bare: Yard = {
			...sampleYard,
			plots: sampleYard.plots.filter((p) => p.kind !== 'structure')
		};
		expect(structureWalls(bare)).toEqual([]);
		expect(nearestWall(bare, [5, 5])).toBeNull();
	});

	it('pulls a spot near a wall onto the wall', () => {
		const spot = snapTap(sampleYard, [22.8, 9]);
		expect(spot.onWall).toBe(true);
		expect(spot.plotId).toBe('house');
		expect(spot.at[0]).toBeCloseTo(HOUSE_EAST_X, 6);
		expect(spot.at[1]).toBeCloseTo(9, 6);
		expect(spot.note).toBeUndefined();
	});

	it('puts a spot inside the house on the nearest wall of it — there are no taps in a living room', () => {
		const spot = snapTap(sampleYard, [21, 10]);
		expect(spot.onWall).toBe(true);
		expect(spot.at[0]).toBeCloseTo(HOUSE_EAST_X, 6);
	});

	it('allows open ground, and says what it still needs', () => {
		const spot = snapTap(sampleYard, [5, 3]);
		expect(spot.onWall).toBe(false);
		expect(spot.at).toEqual([5, 3]);
		expect(spot.note).toBe(SUPPLY_STUB_NOTE);
	});

	it('keeps a spot inside the property line', () => {
		expect(snapTap(sampleYard, [-4, 40]).at).toEqual([0, 20]);
	});

	it('has no nearest point on a ring with no vertices', () => {
		expect(nearestOnRing([], [1, 1])).toBeNull();
	});
});

describe('what a head has left to work with', () => {
	it('assumes a measured-free yard reads 70 psi at the tap', () => {
		expect(tapPressureKPa(sampleYard)).toBe(ASSUMED_STATIC_KPA);
	});

	it('derives the working pressure when the supply was really measured', () => {
		const measured: Yard = {
			...sampleYard,
			supply: {
				staticKPa: 483,
				meterSizeMm: 20,
				serviceLine: { diameterMm: 25, material: 'poly', lengthM: 12 }
			}
		};
		expect(tapPressureKPa(measured)).toBeLessThan(ASSUMED_STATIC_KPA);
	});

	it('says nothing about a yard with no sprinklers', () => {
		expect(worstHeadMargin(sampleYard, [], [])).toBeNull();
	});

	it(
		'names the worst head in plain voice, and drops it when the tap moves away',
		{ timeout: 60_000 },
		() => {
			const near = buildPlan(sampleYard, sampleZones, { seed: 1 });
			const far: Yard = { ...sampleYard, poc: [0.2, 0.2] };
			const farPlan = buildPlan(far, sampleZones, { seed: 1 });

			const a = worstHeadMargin(sampleYard, sampleZones, near.sprinklers);
			const b = worstHeadMargin(far, sampleZones, farPlan.sprinklers);
			expect(a).not.toBeNull();
			expect(b).not.toBeNull();
			expect(a!.label).toMatch(/^the farthest head on the /);
			expect(a!.marginKPa).toBeCloseTo(a!.kPa - 207, 6);
			// The far corner is a longer run for the same heads, so less is left.
			expect(b!.kPa).toBeLessThan(a!.kPa);
		}
	);
});

describe('pricing a plan', () => {
	it('counts pipe, wire, tubing and fittings off the parts the plan really has', () => {
		const tally = tallyAt(sampleYard.poc);
		expect(tally.pipeM).toBeGreaterThan(0);
		expect(tally.wireM).toBeGreaterThan(0);
		expect(tally.tubingM).toBeGreaterThan(0);
		expect(tally.fittings).toBeGreaterThan(0);
		expect(tally.worst).not.toBeNull();
	});

	it(
		'moving the tap into the far corner costs wire — the trench got longer',
		{ timeout: 60_000 },
		() => {
			// Measured with every valve at the headworks, which is the arrangement
			// this claim is about: the wire follows the mainline out to the boxes,
			// and a tap in the corner is a longer walk to all of them.
			const here = tallyAt(sampleYard.poc, { tapIn: false });
			const corner = tallyAt([0.2, 0.2], { tapIn: false });
			expect(corner.wireM).toBeGreaterThan(here.wireM);
		}
	);

	it(
		'and the tee-in pass changes none of it: no bed on this yard buys a box',
		{ timeout: 60_000 },
		() => {
			// Re-pinned this session. Drip went LOW-PRESSURE end to end, so the
			// fence bed's supply lies on grade where it used to be sleeved, the
			// headworks origin came out cheaper than the best tee-in at BOTH tap
			// positions, and no solenoid leaves the box by the tap either way.
			// The tee-in pass is therefore a no-op on this board — the wire reads
			// exactly as it does with the pass switched off — and the corner tap
			// is still the longer walk. (The yard where a box is still bought is
			// the constructed far-lawn fixture in tap-in.test.ts.)
			const here = tallyAt(sampleYard.poc);
			const corner = tallyAt([0.2, 0.2]);
			expect(corner.wireM).toBeGreaterThan(here.wireM);
			expect(here.wireM).toBe(tallyAt(sampleYard.poc, { tapIn: false }).wireM);
			expect(corner.wireM).toBe(tallyAt([0.2, 0.2], { tapIn: false }).wireM);
		}
	);
});

const tally = (over: Partial<PlanTally> = {}): PlanTally => ({
	pipeM: 100,
	wireM: 80,
	tubingM: 40,
	fittings: 12,
	worst: {
		zoneId: 'z-front',
		headId: 'h1',
		label: 'the farthest head on the front lawn',
		kPa: 260,
		marginKPa: 53
	},
	...over
});

describe('saying what the move did', () => {
	it('says the savings, and the pressure it cost, in one plain sentence', () => {
		const delta = describeTapMove(
			tally(),
			tally({
				pipeM: 82,
				wireM: 68,
				worst: {
					zoneId: 'z-front',
					headId: 'h1',
					label: 'the farthest head on the front lawn',
					kPa: 245,
					marginKPa: 38
				}
			}),
			4.2
		);
		expect(delta.sentence).toBe(
			'Moving the tap here saves 18 m of pipe and 12 m of wire; the farthest head on the front lawn loses 15 kPa of headroom.'
		);
		expect(delta.movedM).toBe(4.2);
	});

	it('separates what it saved from what it cost', () => {
		const delta = describeTapMove(tally(), tally({ pipeM: 90, tubingM: 46, fittings: 13 }), 3);
		expect(delta.sentence).toContain('saves 10 m of pipe');
		expect(delta.sentence).toContain('costs 6 m of tubing and 1 fitting');
	});

	it('says plainly when nothing you buy changed', () => {
		expect(describeTapMove(tally(), tally(), 0.4).sentence).toBe(
			'Moving the tap here changes nothing you have to buy; the farthest head on the front lawn keeps the headroom it had.'
		);
	});

	it('leaves the pressure clause off a yard with no sprinklers at all', () => {
		const flat = tally({ worst: null });
		expect(describeTapMove(flat, tally({ worst: null, pipeM: 90 }), 2).sentence).toBe(
			'Moving the tap here saves 10 m of pipe.'
		);
	});

	it('carries every figure as a signed row, headroom included', () => {
		const delta = describeTapMove(tally(), tally({ pipeM: 90 }), 2);
		expect(delta.rows.map((r) => r.what)).toEqual([
			'pipe',
			'wire',
			'tubing',
			'fittings',
			'headroom'
		]);
		expect(delta.rows[0]).toMatchObject({ before: 100, after: 90, delta: -10, unit: 'm' });
	});
});
