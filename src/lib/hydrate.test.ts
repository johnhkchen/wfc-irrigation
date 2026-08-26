import { describe, expect, it } from 'vitest';
import { buildPlan } from './irrigation/plan.ts';
import type { PlanCommit } from './irrigation/plan.ts';
import { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard.ts';
import { madronaYard, madronaZones } from './irrigation/fixtures/madrona-yard.ts';
import { STAGE_ORDER, hydratePlan, reached } from './hydrate.ts';
import type { HydrationStage } from './hydrate.ts';
import type { Hydrozone, Yard } from './irrigation/types.ts';

/**
 * Both paths get their own copy of the zones: `buildPlan` hands the array it
 * was given straight back on the plan, and a test that shared one array
 * between the two runs would be comparing a thing with itself.
 */
const copy = (zones: Hydrozone[]): Hydrozone[] => structuredClone(zones);

/** Drive a hydration to the end, collecting everything it said on the way. */
async function hydrate(yard: Yard, zones: Hydrozone[], seed = 1) {
	const commits: PlanCommit[] = [];
	const stages: HydrationStage[] = [];
	const breaths: (PlanCommit | null)[] = [];
	const plan = await hydratePlan(
		yard,
		copy(zones),
		{ seed },
		{
			commit: (c) => commits.push(c),
			stage: (s) => stages.push(s),
			breathe: (c) => {
				breaths.push(c);
				return Promise.resolve();
			}
		}
	);
	return { plan, commits, stages, breaths };
}

describe('the staged plan is the one-shot plan', () => {
	it('lands on exactly what buildPlan lands on, for the sample yard', async () => {
		const oneShot = buildPlan(sampleYard, copy(sampleZones), { seed: 1 });
		const { plan } = await hydrate(sampleYard, sampleZones, 1);
		expect(plan).toEqual(oneShot);
	});

	it('lands on exactly what buildPlan lands on for the Madrona house too', async () => {
		const oneShot = buildPlan(madronaYard, copy(madronaZones), { seed: 4 });
		const { plan } = await hydrate(madronaYard, madronaZones, 4);
		expect(plan).toEqual(oneShot);
	});

	it('carries the same seed through: a different seed still differs', async () => {
		const one = await hydrate(sampleYard, sampleZones, 1);
		const two = await hydrate(sampleYard, sampleZones, 2);
		expect(one.plan).toEqual(buildPlan(sampleYard, copy(sampleZones), { seed: 1 }));
		expect(two.plan).toEqual(buildPlan(sampleYard, copy(sampleZones), { seed: 2 }));
	});

	it('is the same plan twice over — staging decides nothing', async () => {
		const a = await hydrate(sampleYard, sampleZones, 3);
		const b = await hydrate(sampleYard, sampleZones, 3);
		expect(a.plan).toEqual(b.plan);
	});
});

describe('what the page is handed on the way', () => {
	it('commits the layers in the order the screen fills', async () => {
		const { commits } = await hydrate(sampleYard, sampleZones);
		expect(commits.map((c) => c.kind)).toEqual(['heads', 'pipes', 'drip', 'report']);
	});

	it('walks the stages forwards, never back', async () => {
		const { stages } = await hydrate(sampleYard, sampleZones);
		expect(stages).toEqual(['heads', 'pipes', 'pipes', 'water', 'plants', 'settled']);
		let at = 0;
		for (const stage of stages) {
			const i = STAGE_ORDER.indexOf(stage);
			expect(i, `${stage} came after a later stage`).toBeGreaterThanOrEqual(at);
			at = i;
		}
	});

	it('hands out whole snapshots — never a zone halfway routed', async () => {
		const { commits, plan } = await hydrate(sampleYard, sampleZones);
		const heads = commits.find((c) => c.kind === 'heads')!;
		const pipes = commits.find((c) => c.kind === 'pipes')!;
		const drip = commits.find((c) => c.kind === 'drip')!;
		// Every head the finished plan has is already down when heads commits,
		// every run is in when pipes commits, and so on: a layer arrives whole.
		expect(heads.sprinklers).toEqual(plan!.sprinklers);
		expect(pipes.laterals).toEqual(plan!.laterals);
		expect(pipes.stations).toEqual(plan!.stations);
		expect(drip.dripNets).toEqual(plan!.dripNets);
		// The boxes by the tap are all there when the pipes commit; the boxes out
		// over a tee are chosen by the drip, so the manifold settles with it.
		expect(pipes.manifold.boxes.every((box) => !box.remote)).toBe(true);
		expect(drip.manifold).toEqual(plan!.manifold);
	});

	it('breathes at every seam, not only at the commits', async () => {
		const { breaths, commits } = await hydrate(sampleYard, sampleZones);
		// Every zone's routing, every rung of the ladder — plus the two stages
		// the page steps through on its own after the plan is in hand.
		expect(breaths.length).toBeGreaterThan(commits.length);
		expect(breaths.filter((c) => c !== null)).toHaveLength(commits.length);
	});

	it('does not touch the DOM or a clock — it only awaits what it is given', async () => {
		// The proof is that the whole thing runs here, in node, with a breathe
		// that resolves immediately and no window anywhere.
		const { plan } = await hydrate(sampleYard, sampleZones);
		expect(plan).not.toBeNull();
	});
});

describe('a hydration that has been overtaken', () => {
	it('stops where it is and hands back nothing', async () => {
		const commits: PlanCommit[] = [];
		let steps = 0;
		const plan = await hydratePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1 },
			{
				commit: (c) => commits.push(c),
				breathe: () => Promise.resolve(),
				cancelled: () => ++steps > 3
			}
		);
		expect(plan).toBeNull();
		expect(commits.length).toBeLessThan(4);
	});
});

describe('reached', () => {
	it('says how far along a stage is', () => {
		expect(reached('pipes', 'heads')).toBe(true);
		expect(reached('pipes', 'pipes')).toBe(true);
		expect(reached('pipes', 'water')).toBe(false);
		expect(reached('ground', 'heads')).toBe(false);
		expect(reached('settled', 'plants')).toBe(true);
	});
});
