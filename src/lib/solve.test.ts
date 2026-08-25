/**
 * Solving over the boundary — in node, with no worker anywhere near it.
 *
 * The protocol (`solve-protocol.ts`) is deliberately framework-free, so the
 * whole of it can be driven here: a port that calls the far side on this very
 * thread, with every message pushed through `structuredClone` on the way, which
 * is exactly what a real `postMessage` does to it. If a payload could not
 * survive the crossing, these fail; if the two sides ever disagreed about a
 * plan, these fail.
 *
 * What is checked:
 *
 * - the plan that comes back over the protocol IS `buildPlan`'s plan, per
 *   fixture, and the stages arrive in the same order the inline path commits
 *   them;
 * - every payload that crosses round-trips through `structuredClone`
 *   deep-equal — no functions, no class instances, nothing that would throw;
 * - a far side that dies — at the door or halfway through — still leaves the
 *   caller with a plan, laid inline;
 * - node, having no `Worker`, solves inline and says so.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan } from './irrigation/plan.ts';
import type { PlanCommit } from './irrigation/plan.ts';
import type { Hydrozone, Yard } from './irrigation/types.ts';
import { readSolve, runSolve } from './solve-protocol.ts';
import type { SolveMessage, SolvePort } from './solve-protocol.ts';
import { hydratePlan } from './hydrate.ts';
import { faultyPort, solvePlan, workerAvailable } from './solve.ts';
import { sampleYard, sampleZones } from './irrigation/fixtures/sample-yard.ts';
import { hillyYard, hillyZones } from './irrigation/fixtures/hilly-yard.ts';
import { madronaYard, madronaZones } from './irrigation/fixtures/madrona-yard.ts';
import { crescentYard, crescentZones } from './irrigation/fixtures/crescent-yard.ts';

/** Every yard, so "identical results" means identical on all of them. */
const FIXTURES: { title: string; yard: Yard; zones: Hydrozone[]; seed: number }[] = [
	{ title: 'sample', yard: sampleYard, zones: sampleZones, seed: 1 },
	{ title: 'hilly', yard: hillyYard, zones: hillyZones, seed: 2 },
	{ title: 'madrona', yard: madronaYard, zones: madronaZones, seed: 4 },
	{ title: 'crescent', yard: crescentYard(), zones: crescentZones(), seed: 7 }
];

/** Both paths get their own zones — `buildPlan` hands its array back on the plan. */
const copy = (zones: Hydrozone[]): Hydrozone[] => structuredClone(zones);

/** A clock that ticks 3 ms every time the far side looks at it. */
const fakeClock = (): (() => number) => {
	let t = 0;
	return () => (t += 3);
};

interface LocalPortOptions {
	/** Every message that crossed, in order — the wire, kept for inspection. */
	seen?: SolveMessage[];
	/** Die after this many messages, the way a worker that threw would. */
	failAfter?: number;
	/** Count the stand-downs: a worker nobody closes is one still solving. */
	closes?: { count: number };
}

/**
 * The far side, on this thread, with a real crossing in the middle.
 *
 * `structuredClone` on both the request and every message is the whole point:
 * it is the same algorithm `postMessage` runs, so anything that would fail in
 * a browser fails here, in node, in a test that names the payload.
 */
function localPort(options: LocalPortOptions = {}): SolvePort {
	let deliver: ((message: SolveMessage) => void) | null = null;
	let die: ((reason: string) => void) | null = null;
	let closed = false;
	let sent = 0;
	return {
		post(request) {
			const crossed = structuredClone(request);
			runSolve(
				crossed,
				(message) => {
					if (closed) return;
					if (options.failAfter !== undefined && sent >= options.failAfter) {
						closed = true;
						die?.('the worker stopped answering');
						return;
					}
					sent++;
					const back = structuredClone(message);
					options.seen?.push(back);
					deliver?.(back);
				},
				fakeClock()
			);
		},
		onMessage: (handler) => (deliver = handler),
		onError: (handler) => (die = handler),
		close: () => {
			closed = true;
			if (options.closes) options.closes.count++;
		}
	};
}

/**
 * The sample yard, laid once each way and kept.
 *
 * Half these tests want the same run to look at from a different angle, and a
 * yard costs a second or two to lay — so it is laid once and shared rather
 * than a dozen times over.
 */
let wireOnce: ReturnType<typeof overTheWire> | null = null;
const sampleOverTheWire = (): ReturnType<typeof overTheWire> =>
	(wireOnce ??= overTheWire(sampleYard, sampleZones, 1));

let planOnce: ReturnType<typeof buildPlan> | null = null;
const samplePlan = (): ReturnType<typeof buildPlan> =>
	(planOnce ??= buildPlan(sampleYard, copy(sampleZones), { seed: 1 }));

/** Drive one hydration over the protocol, collecting what it said on the way. */
async function overTheWire(yard: Yard, zones: Hydrozone[], seed: number) {
	const seen: SolveMessage[] = [];
	const commits: PlanCommit[] = [];
	const steps = readSolve(localPort({ seen }), {
		kind: 'solve',
		yard,
		zones: copy(zones),
		options: { seed }
	});
	const plan = await hydratePlan(
		yard,
		[],
		{},
		{ steps, breathe: () => Promise.resolve(), commit: (c) => commits.push(c) }
	);
	return { plan, commits, seen };
}

describe('the plan that comes over the wire is the plan', () => {
	for (const { title, yard, zones, seed } of FIXTURES) {
		it(
			`lands on exactly buildPlan's plan for the ${title} yard`,
			{ timeout: 120_000 },
			async () => {
				const oneShot = title === 'sample' ? samplePlan() : buildPlan(yard, copy(zones), { seed });
				const { plan } =
					title === 'sample' ? await sampleOverTheWire() : await overTheWire(yard, zones, seed);
				expect(plan).toEqual(oneShot);
			}
		);
	}

	it('commits the same layers in the same order the inline path does', async () => {
		const inline: PlanCommit[] = [];
		await hydratePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1 },
			{ breathe: () => Promise.resolve(), commit: (c) => inline.push(c) }
		);
		const { commits } = await sampleOverTheWire();
		expect(commits.map((c) => c.kind)).toEqual(inline.map((c) => c.kind));
		expect(commits).toEqual(inline);
	});
});

describe('everything that crosses survives the crossing', () => {
	it('round-trips every message through structuredClone deep-equal', async () => {
		const { seen, plan } = await sampleOverTheWire();
		expect(seen.length).toBeGreaterThan(4);
		for (const message of seen) {
			expect(structuredClone(message), `a ${message.kind} message`).toEqual(message);
		}
		// And the snapshots inside them, named one at a time, so a failure says
		// which layer stopped being plain data.
		for (const message of seen) {
			if (message.kind !== 'step' || !message.step.commit) continue;
			const commit = message.step.commit;
			expect(structuredClone(commit), `the ${commit.kind} snapshot`).toEqual(commit);
		}
		expect(structuredClone(plan), 'the finished plan').toEqual(plan);
	});

	it('carries the request across too — yard, zones and options', async () => {
		const seen: SolveMessage[] = [];
		const request = {
			kind: 'solve' as const,
			yard: sampleYard,
			zones: copy(sampleZones),
			options: { seed: 1, portals: true, feedPoint: true, profile: false }
		};
		expect(structuredClone(request)).toEqual(request);
		const steps = readSolve(localPort({ seen }), request);
		const plan = await hydratePlan(sampleYard, [], {}, { steps, breathe: () => Promise.resolve() });
		expect(plan).toEqual(samplePlan());
	});

	it('sends the span tree home when the request asks to be timed', async () => {
		let tree = null as null | { name: string; totalMs: number };
		const steps = readSolve(
			localPort(),
			{
				kind: 'solve',
				yard: sampleYard,
				zones: copy(sampleZones),
				options: { seed: 1, profile: true }
			},
			(sent) => (tree = sent)
		);
		await hydratePlan(sampleYard, [], {}, { steps, breathe: () => Promise.resolve() });
		expect(tree, 'a tree came back with the plan').not.toBeNull();
		expect(tree!.name).toBe('everything');
		expect(tree!.totalMs).toBeGreaterThan(0);
	});
});

describe('a far side that lets the page down', () => {
	it('still lands the plan when the worker refuses the job at the door', async () => {
		const commits: PlanCommit[] = [];
		const solved = await solvePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1, port: faultyPort },
			{ breathe: () => Promise.resolve(), commit: (c) => commits.push(c) }
		);
		expect(solved.plan).toEqual(samplePlan());
		expect(solved.solvedIn).toBe('inline');
		expect(solved.fellBack).toMatch(/broken on purpose/);
		expect(commits.map((c) => c.kind)).toEqual(['heads', 'pipes', 'drip', 'report']);
	});

	it('still lands the plan when the worker dies halfway through', async () => {
		const commits: PlanCommit[] = [];
		const solved = await solvePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1, port: () => localPort({ failAfter: 3 }) },
			{ breathe: () => Promise.resolve(), commit: (c) => commits.push(c) }
		);
		expect(solved.plan).toEqual(samplePlan());
		expect(solved.solvedIn).toBe('inline');
		expect(solved.fellBack).toMatch(/stopped answering/);
		// The layers that did land are whole layers, laid again by the inline run.
		expect(commits.map((c) => c.kind)).toContain('report');
	});

	it('stands a worker down when its solve is overtaken', async () => {
		const closes = { count: 0 };
		let steps = 0;
		const solved = await solvePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1, port: () => localPort({ closes }) },
			{ breathe: () => Promise.resolve(), cancelled: () => ++steps > 3 }
		);
		expect(solved.plan).toBeNull();
		expect(closes.count).toBeGreaterThan(0);
	});

	it('treats a factory that throws as a worker that failed', async () => {
		const solved = await solvePlan(
			sampleYard,
			copy(sampleZones),
			{
				seed: 1,
				port: () => {
					throw new Error('no worker here');
				}
			},
			{ breathe: () => Promise.resolve() }
		);
		expect(solved.solvedIn).toBe('inline');
		expect(solved.fellBack).toBe('no worker here');
		expect(solved.plan).not.toBeNull();
	});
});

describe('where there is no main thread worth leaving', () => {
	it('has no worker in node, and says so', () => {
		expect(workerAvailable()).toBe(false);
	});

	it('solves inline by default here, and lands the same plan', async () => {
		const solved = await solvePlan(
			sampleYard,
			copy(sampleZones),
			{ seed: 1 },
			{ breathe: () => Promise.resolve() }
		);
		expect(solved.solvedIn).toBe('inline');
		expect(solved.fellBack).toBeNull();
		expect(solved.plan).toEqual(samplePlan());
	});
});
