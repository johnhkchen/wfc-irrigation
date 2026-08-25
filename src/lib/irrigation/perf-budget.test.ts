/**
 * The budget gate itself — read the file, add up the path, say yes or no.
 *
 * The expensive half (actually laying four yards) is `profile-run.test.ts`.
 * This is the cheap half: that the markdown a person maintains parses, that
 * every fixture the profile run measures has a budget on file, and that a yard
 * over its budget is a failure rather than a shrug.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { budgetFor, budgetVerdict, longestPathMs, parseBudgets } from './perf-budget';
import type { ProfileReport } from './profile';

/** The shipped budgets, as `pnpm run profile --budget` reads them. */
const BUDGETS = parseBudgets(
	readFileSync(new URL('../../../docs/knowledge/perf-budgets.md', import.meta.url), 'utf8')
);

/** A report with a longest path of the given step times, root first. */
const reportOf = (steps: number[]): ProfileReport => ({
	root: { name: 'everything', totalMs: steps[0], selfMs: 0, children: [] },
	totalMs: steps[0],
	longestPath: steps.map((totalMs, i) => ({ name: i === 0 ? 'everything' : `stage ${i}`, totalMs }))
});

describe('parseBudgets', () => {
	it('reads a yard and its milliseconds out of a markdown table', () => {
		const budgets = parseBudgets(
			['# heading', '', '| yard | budget (ms) |', '| --- | --- |', '| sample | 2400 |'].join('\n')
		);
		expect(budgets).toEqual([{ yard: 'sample', budgetMs: 2400 }]);
	});

	it('skips the header, the rule, and everything that is not a row', () => {
		const budgets = parseBudgets(
			[
				'prose about budgets',
				'| yard | budget (ms) |',
				'| :--- | ---: |',
				'| hilly | 1,250 ms |'
			].join('\n')
		);
		expect(budgets).toEqual([{ yard: 'hilly', budgetMs: 1250 }]);
	});

	it('finds nothing in a document with no table in it', () => {
		expect(parseBudgets('nothing to see here\n\nnor here\n')).toEqual([]);
	});
});

describe('longestPathMs', () => {
	it('adds up the chain and leaves the root out of it', () => {
		expect(longestPathMs(reportOf([4000, 900, 20, 5]))).toBeCloseTo(925, 9);
	});

	it('is zero when nothing ran under the root', () => {
		expect(longestPathMs(reportOf([12]))).toBe(0);
	});
});

describe('budgetVerdict', () => {
	it('says inside, in words, when the path fits', () => {
		const verdict = budgetVerdict(
			[{ yard: 'sample', budgetMs: 2400 }],
			'sample',
			reportOf([9, 100])
		);
		expect(verdict.ok).toBe(true);
		expect(verdict.line).toContain('✓ inside');
		expect(verdict.line).toContain('100.0 ms');
	});

	it('says over when it does not', () => {
		const verdict = budgetVerdict([{ yard: 'sample', budgetMs: 50 }], 'sample', reportOf([9, 100]));
		expect(verdict.ok).toBe(false);
		expect(verdict.line).toContain('✗ over');
	});

	it('refuses a yard nobody budgeted rather than passing it', () => {
		const verdict = budgetVerdict([], 'crescent', reportOf([9, 100]));
		expect(verdict.ok).toBe(false);
		expect(verdict.line).toContain('no budget on file');
	});
});

describe('the shipped budgets file', () => {
	it('names every yard the profile run measures', () => {
		for (const yard of ['sample', 'hilly', 'madrona', 'crescent']) {
			expect(budgetFor(BUDGETS, yard), `a budget for the ${yard} yard`).not.toBeNull();
		}
	});

	it('gives every one of them a positive number of milliseconds', () => {
		expect(BUDGETS.length).toBeGreaterThan(0);
		for (const budget of BUDGETS) {
			expect(budget.budgetMs, budget.yard).toBeGreaterThan(0);
		}
	});
});
