/**
 * What a yard is allowed to cost, and whether it stayed inside that.
 *
 * `profile.ts` measures, `profile-text.ts` says it out loud, and this decides
 * whether the number is acceptable. The budgets themselves are not in here:
 * they live in `docs/knowledge/perf-budgets.md`, where a person can read them
 * and see when they were set, and the caller hands the text of that file to
 * {@link parseBudgets}. This module never opens a file and never reads a
 * clock — it is the same pure TS as the rest of the directory.
 *
 * The number under budget is the LONGEST PATH, not the total. The total says
 * how long the whole yard took; the longest path says how long its slowest
 * chain of stages took, which is the number a regression actually shows up in
 * and the only one worth optimizing against (see `profile-text.ts`).
 */
import type { ProfileReport } from './profile';

/** One yard's ceiling, in milliseconds, as the budgets file records it. */
export interface Budget {
	/** The fixture's title, exactly as `pnpm run profile` prints it. */
	yard: string;
	/** What the longest path may cost before the command fails, ms. */
	budgetMs: number;
}

/** How one yard measured against its budget. */
export interface BudgetVerdict extends Budget {
	/** What the longest path actually cost this run, ms. */
	longestMs: number;
	/** Whether it stayed inside the budget. */
	ok: boolean;
	/** The verdict in one line, for a terminal — icon and word both. */
	line: string;
}

/**
 * What this run's longest path came to: every step on the chain added up, the
 * root left off.
 *
 * The root is the whole run by definition — counting it would make every
 * budget a budget on the total and hide exactly the regression this is for.
 * What is left is the chain the report already prints as `longest:`.
 */
export function longestPathMs(report: ProfileReport): number {
	let sum = 0;
	for (const step of report.longestPath.slice(1)) sum += step.totalMs;
	return sum;
}

/**
 * The budgets out of `docs/knowledge/perf-budgets.md`.
 *
 * The file is markdown a person maintains, so the parsing is deliberately
 * forgiving: any table row `| name | 1234 |` counts, the header and its rule
 * are skipped, and anything else in the document is prose we do not read.
 */
export function parseBudgets(markdown: string): Budget[] {
	const budgets: Budget[] = [];
	for (const line of markdown.split('\n')) {
		const row = line.trim();
		if (!row.startsWith('|')) continue;
		const cells = row
			.split('|')
			.slice(1, -1)
			.map((cell) => cell.trim());
		if (cells.length < 2) continue;
		const [yard, budget] = cells;
		const budgetMs = Number(budget.replace(/[\s,]|ms$/g, ''));
		if (!yard || !Number.isFinite(budgetMs)) continue;
		budgets.push({ yard, budgetMs });
	}
	return budgets;
}

/** The budget for one yard, or null when the file does not name it. */
export function budgetFor(budgets: readonly Budget[], yard: string): Budget | null {
	return budgets.find((budget) => budget.yard === yard) ?? null;
}

/**
 * Hold one measured yard to its budget.
 *
 * A yard with no budget on file is a failure, not a pass: a fixture nobody
 * budgeted is a fixture that could double in cost without anybody hearing.
 */
export function budgetVerdict(
	budgets: readonly Budget[],
	yard: string,
	report: ProfileReport
): BudgetVerdict {
	const longestMs = longestPathMs(report);
	const budget = budgetFor(budgets, yard);
	if (!budget) {
		return {
			yard,
			budgetMs: NaN,
			longestMs,
			ok: false,
			line: `✗ over — ${yard}: longest path ${longestMs.toFixed(1)} ms, and no budget on file (add one to docs/knowledge/perf-budgets.md)`
		};
	}
	const ok = longestMs <= budget.budgetMs;
	return {
		...budget,
		longestMs,
		ok,
		line:
			`${ok ? '✓ inside' : '✗ over'} — ${yard}: longest path ${longestMs.toFixed(1)} ms ` +
			`against a budget of ${budget.budgetMs.toFixed(0)} ms`
	};
}
