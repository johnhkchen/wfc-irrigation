/**
 * `pnpm run profile` — where the planner's time goes, on every yard we keep.
 *
 * This file IS the script. It is a vitest entry rather than a node one on
 * purpose: the engine is TypeScript with extensionless imports, so a plain
 * node script could only run it by adding a build step or a loader, and the
 * ticket allows no new dependencies. Vitest already resolves this tree, so
 * `pnpm run profile` is `vitest --project=server --run` pointed at this one
 * file (through `scripts/profile.mjs`, which only carries `--budget` across),
 * and CI gets the same run for free as part of the server suite.
 *
 * What it prints, per fixture: the longest path as one line, then the span
 * tree as a table of name / total ms / self ms.
 *
 * What it asserts is that the measuring happened — a report with time in it, a
 * longest path under the root, and the sample yard's stages all named — and
 * that the yard stayed inside its budget.
 *
 * The budgets live in `docs/knowledge/perf-budgets.md` and are held to here
 * (T-018-02). Which yards are held to them depends on how the file was run:
 *
 * - `pnpm run profile --budget` — every fixture. This is the gate.
 * - an ordinary run, including the server suite — the sample yard alone, so
 *   `pnpm test` still catches a solver crawling without spending the better
 *   part of a minute on four yards to say so.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Hydrozone, Yard } from './types';
import { buildPlan } from './plan';
import { ROOT_SPAN, makeProfiler, report } from './profile';
import { formatLongestPath, formatReport, reportRows } from './profile-text';
import { budgetVerdict, parseBudgets } from './perf-budget';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

/** Every yard the planner is measured on, in the order the readout prints them. */
const FIXTURES: { title: string; yard: Yard; zones: Hydrozone[] }[] = [
	{ title: 'sample', yard: sampleYard, zones: sampleZones },
	{ title: 'hilly', yard: hillyYard, zones: hillyZones },
	{ title: 'madrona', yard: madronaYard, zones: madronaZones },
	{ title: 'crescent', yard: crescentYard(), zones: crescentZones() }
];

/** The seed every fixture is laid on, so two runs of the script compare. */
const SEED = 7;

/** Where the budgets are written down, in the file a person maintains. */
const BUDGETS = parseBudgets(
	readFileSync(new URL('../../../docs/knowledge/perf-budgets.md', import.meta.url), 'utf8')
);

/**
 * Whether every fixture is held to its budget, or only the sample yard.
 *
 * Set by `scripts/profile.mjs` when the command was given `--budget`; vitest
 * runs tests in a child process, so a flag on the command line cannot reach
 * this file and the environment is what carries it.
 */
const EVERY_YARD = process.env.SOAK_PROFILE_BUDGET === '1';

/** The yard held to its budget on an ordinary run — the fast one. */
const ALWAYS_BUDGETED = 'sample';

/**
 * Lay one yard with a real clock on it. `performance.now` arrives from here,
 * outside the engine — see the purity test in `profile.test.ts`.
 */
function measure(yard: Yard, zones: Hydrozone[]): ReturnType<typeof report> {
	const profiler = makeProfiler(() => performance.now());
	buildPlan(yard, zones, { seed: SEED, profiler });
	return report(profiler.tree());
}

describe('pnpm run profile — where the time went, yard by yard', () => {
	for (const { title, yard, zones } of FIXTURES) {
		it(`lays the ${title} yard and says where its time went`, { timeout: 180_000 }, () => {
			const out = measure(yard, zones);

			// The readout itself. This is the point of the run; the checks below
			// are only there so a report that stopped saying anything fails CI.
			console.log(`\n${formatReport(`The ${title} yard`, out)}`);

			const rows = reportRows(out);
			expect(rows.length, 'the tree has stages in it').toBeGreaterThan(1);
			expect(out.totalMs, 'the run took measurable time').toBeGreaterThan(0);
			expect(rows[0].name).toBe(ROOT_SPAN);

			expect(out.longestPath.length, 'the longest path reaches under the root').toBeGreaterThan(1);
			expect(formatLongestPath(out)).toMatch(/^longest: .+ \d+\.\d ms/);

			// Every stage names itself in plain English, never an empty label.
			for (const row of rows) expect(row.name.trim().length).toBeGreaterThan(0);

			// And what it cost, against what it is allowed to cost. Printed either
			// way; only failed where this run is the gate for this yard.
			const verdict = budgetVerdict(BUDGETS, title, out);
			console.log(verdict.line);
			if (EVERY_YARD || title === ALWAYS_BUDGETED) {
				expect(verdict.ok, verdict.line).toBe(true);
			}
		});
	}

	it('names every stage we expect on the sample yard', { timeout: 180_000 }, () => {
		const out = measure(sampleYard, sampleZones);
		const names = new Set(reportRows(out).map((row) => row.name));
		for (const expected of [
			ROOT_SPAN,
			'lay heads: front lawn',
			'route: fence bed',
			'cut the valves',
			'lay the laterals',
			'the water report'
		]) {
			expect(names, `span ${expected}`).toContain(expected);
		}
	});
});
