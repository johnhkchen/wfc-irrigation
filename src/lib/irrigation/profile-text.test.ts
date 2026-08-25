import { describe, expect, it } from 'vitest';
import { ROOT_SPAN } from './profile';
import type { ProfileReport, SpanNode } from './profile';
import { report } from './profile';
import {
	flattenSpans,
	formatLongestPath,
	formatReport,
	formatSpanTable,
	ms,
	reportRows
} from './profile-text';

const leaf = (name: string, totalMs: number): SpanNode => ({
	name,
	totalMs,
	selfMs: totalMs,
	children: []
});

/** A tree whose dear branch is shallow and whose cheap branch is deep. */
const tree = (): SpanNode => ({
	name: ROOT_SPAN,
	totalMs: 100,
	selfMs: 10,
	children: [
		{
			name: 'cheap',
			totalMs: 20,
			selfMs: 5,
			children: [{ name: 'cheap inner', totalMs: 15, selfMs: 5, children: [leaf('dear leaf', 10)] }]
		},
		{ name: 'dear', totalMs: 70, selfMs: 20, children: [leaf('dear leaf', 50)] }
	]
});

describe('flattenSpans', () => {
	it('lists the tree in the order the code ran it, with its depth', () => {
		const rows = flattenSpans(tree());
		expect(rows.map((r) => [r.name, r.depth])).toEqual([
			[ROOT_SPAN, 0],
			['cheap', 1],
			['cheap inner', 2],
			['dear leaf', 3],
			['dear', 1],
			['dear leaf', 2]
		]);
	});

	it('carries each stage its own two numbers', () => {
		const rows = flattenSpans(tree());
		expect(rows[0]).toMatchObject({ totalMs: 100, selfMs: 10 });
		expect(rows[4]).toMatchObject({ name: 'dear', totalMs: 70, selfMs: 20 });
	});

	it('marks nothing when no path is given', () => {
		expect(flattenSpans(tree()).some((r) => r.onLongestPath)).toBe(false);
	});

	it('follows the chain rather than every stage that shares a name', () => {
		// `dear leaf` appears twice — once under the cheap branch at depth 3, once
		// on the real path at depth 2. Only the one on the chain is marked.
		const rows = reportRows(report(tree()));
		expect(rows.filter((r) => r.onLongestPath).map((r) => [r.name, r.depth])).toEqual([
			[ROOT_SPAN, 0],
			['dear', 1],
			['dear leaf', 2]
		]);
	});
});

describe('ms', () => {
	it('says a time to the tenth of a millisecond', () => {
		expect(ms(212)).toBe('212.0 ms');
		expect(ms(0.04)).toBe('0.0 ms');
	});
});

describe('formatLongestPath', () => {
	it('is one line, arrowed, root left off', () => {
		expect(formatLongestPath(report(tree()))).toBe('longest: dear 70.0 ms → dear leaf 50.0 ms');
	});

	it('says so in words when there is nothing under the root', () => {
		const bare: ProfileReport = report({
			name: ROOT_SPAN,
			totalMs: 3,
			selfMs: 3,
			children: []
		});
		expect(formatLongestPath(bare)).toBe('longest: nothing under the root yet');
	});
});

describe('formatSpanTable', () => {
	const table = (): string[] => formatSpanTable(reportRows(report(tree()))).split('\n');

	it('heads the columns and rules them off', () => {
		const [head, rule] = table();
		expect(head).toMatch(/^\* stage\s+total\s+self$/);
		expect(rule).toMatch(/^-+\s+-+\s+-+$/);
	});

	it('indents by depth and marks the longest path in the margin', () => {
		const rows = table().slice(2);
		expect(rows[0]).toMatch(/^\* everything/);
		expect(rows[1]).toMatch(/^ {4}cheap\b/);
		expect(rows[3]).toMatch(/^ {8}dear leaf/);
		expect(rows[4]).toMatch(/^\* {3}dear\b/);
	});

	it('lines the numbers up in columns', () => {
		const rows = table().slice(2);
		const at = rows.map((row) => row.indexOf(' ms'));
		expect(new Set(at).size, 'every total ends in the same column').toBe(1);
	});
});

describe('formatReport', () => {
	it('leads with the title, the total, then the longest path', () => {
		const lines = formatReport('The sample yard', report(tree())).split('\n');
		expect(lines[0]).toBe('The sample yard — 100.0 ms in all');
		expect(lines[1]).toBe('longest: dear 70.0 ms → dear leaf 50.0 ms');
		expect(lines.slice(3).join('\n')).toContain('* stage');
	});
});
