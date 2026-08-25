import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOOP_PROFILER, ROOT_SPAN, makeProfiler, report } from './profile';
import type { SpanNode } from './profile';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

/** A clock that ticks 7 ms every time anybody looks at it. */
const fakeClock = (): (() => number) => {
	let t = 0;
	return () => (t += 7);
};

/** The child of `node` with this name, or a failure that says which was missing. */
const child = (node: SpanNode, name: string): SpanNode => {
	const found = node.children.find((c) => c.name === name);
	expect(found, `${node.name} has no child named ${name}`).toBeDefined();
	return found!;
};

describe('makeProfiler', () => {
	it('nests spans by call order', () => {
		const p = makeProfiler(fakeClock());
		const endOuter = p.start('outer');
		const endInner = p.start('inner');
		endInner();
		endOuter();
		const endBeside = p.start('beside');
		endBeside();

		const root = p.tree();
		expect(root.name).toBe(ROOT_SPAN);
		expect(root.children.map((c) => c.name)).toEqual(['outer', 'beside']);
		expect(child(root, 'outer').children.map((c) => c.name)).toEqual(['inner']);
		expect(child(root, 'beside').children).toEqual([]);
	});

	it('adds up siblings that share a name', () => {
		const p = makeProfiler(fakeClock());
		for (let i = 0; i < 3; i++) {
			const end = p.start('the taut pass');
			end();
		}
		const root = p.tree();
		expect(root.children).toHaveLength(1);
		// Each lap costs one tick to open and one to close: 7 ms apiece, 21 in all.
		expect(child(root, 'the taut pass').totalMs).toBeCloseTo(21, 9);
	});

	it('keeps selfMs plus its children equal to totalMs, everywhere', () => {
		const p = makeProfiler(fakeClock());
		const endA = p.start('a');
		const endB = p.start('b');
		const endC = p.start('c');
		endC();
		endB();
		const endD = p.start('d');
		endD();
		endA();

		const walk = (node: SpanNode): void => {
			let inChildren = 0;
			for (const c of node.children) inChildren += c.totalMs;
			expect(node.selfMs + inChildren, `${node.name} selfMs`).toBeCloseTo(node.totalMs, 9);
			expect(node.selfMs, `${node.name} selfMs`).toBeGreaterThanOrEqual(0);
			node.children.forEach(walk);
		};
		walk(p.tree());
	});

	it('ignores a span ended twice', () => {
		const p = makeProfiler(fakeClock());
		const end = p.start('once');
		end();
		const after = child(p.tree(), 'once').totalMs;
		end();
		end();
		expect(child(p.tree(), 'once').totalMs).toBeCloseTo(after, 9);
	});

	it('reports a span still running with the time it has run so far', () => {
		const p = makeProfiler(fakeClock());
		p.start('still going');
		const first = child(p.tree(), 'still going').totalMs;
		const later = child(p.tree(), 'still going').totalMs;
		expect(first).toBeGreaterThan(0);
		expect(later).toBeGreaterThan(first);
	});
});

describe('report', () => {
	it('picks the chain that cost the most, root to leaf', () => {
		// A hand-built tree, so the answer is known rather than timed: the cheap
		// branch is deeper, the dear one is where the time actually went.
		const leaf = (name: string, totalMs: number): SpanNode => ({
			name,
			totalMs,
			selfMs: totalMs,
			children: []
		});
		const root: SpanNode = {
			name: ROOT_SPAN,
			totalMs: 100,
			selfMs: 10,
			children: [
				{
					name: 'cheap',
					totalMs: 20,
					selfMs: 5,
					children: [
						{ name: 'cheap inner', totalMs: 15, selfMs: 5, children: [leaf('cheap leaf', 10)] }
					]
				},
				{ name: 'dear', totalMs: 70, selfMs: 20, children: [leaf('dear leaf', 50)] }
			]
		};

		const out = report(root);
		expect(out.totalMs).toBe(100);
		expect(out.longestPath.map((s) => s.name)).toEqual([ROOT_SPAN, 'dear', 'dear leaf']);
		expect(out.longestPath.map((s) => s.totalMs)).toEqual([100, 70, 50]);
	});

	it('answers a bare root with the root itself', () => {
		const out = report({ name: ROOT_SPAN, totalMs: 3, selfMs: 3, children: [] });
		expect(out.longestPath).toEqual([{ name: ROOT_SPAN, totalMs: 3 }]);
	});
});

describe('NOOP_PROFILER', () => {
	it('hands back one shared thunk, so a span costs no allocation', () => {
		const a = NOOP_PROFILER.start('one');
		const b = NOOP_PROFILER.start('another');
		expect(a).toBe(b);
		expect(a()).toBeUndefined();
	});

	it('is frozen', () => {
		expect(Object.isFrozen(NOOP_PROFILER)).toBe(true);
	});
});

/**
 * The engine keeps no clock of its own. `profile.ts` is the only file in
 * `src/lib/irrigation/` allowed to say the words at all, and there only in its
 * doc comment — time arrives as an injected `now`.
 */
describe('the engine never reads a clock', () => {
	it('has no performance or Date token outside profile.ts', () => {
		const dir = new URL('.', import.meta.url).pathname;
		const offenders: string[] = [];
		const walk = (at: string): void => {
			for (const entry of readdirSync(at, { withFileTypes: true })) {
				const path = join(at, entry.name);
				if (entry.isDirectory()) {
					walk(path);
					continue;
				}
				if (!entry.name.endsWith('.ts')) continue;
				// The engine is what ships. Tests are allowed a clock — a couple of
				// them hold a solver to a wall-time budget, which is their job.
				if (entry.name.endsWith('.test.ts')) continue;
				if (entry.name === 'profile.ts') continue;
				const src = readFileSync(path, 'utf8');
				src.split('\n').forEach((line, i) => {
					if (/\bperformance\b|\bDate\b/.test(line))
						offenders.push(`${entry.name}:${i + 1} ${line.trim()}`);
				});
			}
		};
		walk(dir);
		expect(offenders).toEqual([]);
	});

	it('mentions them in profile.ts only inside its doc comment', () => {
		const src = readFileSync(new URL('./profile.ts', import.meta.url).pathname, 'utf8');
		const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
		expect(/\bperformance\b|\bDate\b/.test(code)).toBe(false);
	});
});

/**
 * Profiling is a measurement, not an ingredient: a profiled run and an
 * unprofiled run are the same run, down to the byte.
 */
describe('profiling never changes the plan', () => {
	it('plans the sample yard identically with and without a profiler', { timeout: 120_000 }, () => {
		const plain = buildPlan(sampleYard, sampleZones, { seed: 7 });
		const counter = makeProfiler(fakeClock());
		const measured = buildPlan(sampleYard, sampleZones, { seed: 7, profiler: counter });

		expect(JSON.stringify(measured)).toBe(JSON.stringify(plain));

		// And the measuring really happened: the stages are named and timed.
		const tree = counter.tree();
		const names = new Set<string>();
		const walk = (node: SpanNode): void => {
			names.add(node.name);
			node.children.forEach(walk);
		};
		walk(tree);
		for (const expected of [
			'lay heads: front lawn',
			'route: fence bed',
			'cut the valves',
			'lay the laterals',
			'the water report'
		]) {
			expect(names, `span ${expected}`).toContain(expected);
		}
		expect(report(tree).longestPath.length).toBeGreaterThan(1);
	});
});
