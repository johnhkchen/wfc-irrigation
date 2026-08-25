/**
 * A collected span tree, said out loud.
 *
 * `profile.ts` collects the tree; this reads it back to a person. Two readers
 * want the same numbers in different shapes — the terminal (`pnpm profile`)
 * wants aligned text, the dev-only strip in the app wants rows it can paint —
 * so the flattening lives here once and both take it from the same place.
 *
 * The longest path comes first everywhere, because it is the only number that
 * decides what to optimize next: shaving a stage that is not on it moves the
 * total by nothing.
 *
 * Pure and framework-free TS. It formats numbers; it does not measure them.
 */
import type { ProfileReport, SpanNode } from './profile';

/** One line of the span tree, ready to lay out. */
export interface SpanRow {
	/** The stage's name, as the code named it. */
	name: string;
	/** How deep it sits — the root is 0, its children 1, and so on. */
	depth: number;
	/** Wall time inside this stage, its children included, milliseconds. */
	totalMs: number;
	/** Wall time this stage spent on its own work, milliseconds. */
	selfMs: number;
	/** Whether this stage is a step of the report's longest path. */
	onLongestPath: boolean;
}

/**
 * The tree as a flat list, in the order the code ran it.
 *
 * `longest` is the chain to mark, given as its names in order: a stage is on
 * the path when its name matches the step at its own depth, which is what
 * makes the marking follow the chain rather than every stage that happens to
 * share a name somewhere else in the tree.
 */
export function flattenSpans(root: SpanNode, longest: readonly string[] = []): SpanRow[] {
	const rows: SpanRow[] = [];
	const walk = (node: SpanNode, depth: number, onPath: boolean): void => {
		const here = onPath && longest[depth] === node.name;
		rows.push({
			name: node.name,
			depth,
			totalMs: node.totalMs,
			selfMs: node.selfMs,
			onLongestPath: here
		});
		for (const child of node.children) walk(child, depth + 1, here);
	};
	walk(root, 0, true);
	return rows;
}

/** The same rows a report's tree makes, with its own longest path marked. */
export function reportRows(report: ProfileReport): SpanRow[] {
	return flattenSpans(
		report.root,
		report.longestPath.map((step) => step.name)
	);
}

/** A time, to the tenth of a millisecond — finer than that is noise. */
export function ms(value: number): string {
	return `${value.toFixed(1)} ms`;
}

/**
 * The longest path as one line: `longest: route: fence bed 212.0 ms → taut 48.0 ms`.
 *
 * The root is left off. It is the whole run by definition, and the table
 * prints it on its own first line anyway; what this line is for is the chain
 * underneath it. A run with nothing under the root says so in words.
 */
export function formatLongestPath(report: ProfileReport): string {
	const steps = report.longestPath.slice(1);
	if (steps.length === 0) return 'longest: nothing under the root yet';
	return `longest: ${steps.map((step) => `${step.name} ${ms(step.totalMs)}`).join(' → ')}`;
}

/**
 * The span tree as an aligned table: name, total ms, self ms.
 *
 * Nesting is drawn with two spaces a level, and a stage on the longest path is
 * marked with a `*` in the left margin — icon and word both, since the header
 * says what the mark means. Nothing here leans on color; it is a terminal.
 */
export function formatSpanTable(rows: readonly SpanRow[]): string {
	const label = (row: SpanRow): string =>
		`${row.onLongestPath ? '*' : ' '} ${'  '.repeat(row.depth)}${row.name}`;
	const nameWidth = Math.max(5, ...rows.map((row) => label(row).length));
	const totals = rows.map((row) => ms(row.totalMs));
	const selves = rows.map((row) => ms(row.selfMs));
	const totalWidth = Math.max(8, ...totals.map((t) => t.length));
	const selfWidth = Math.max(7, ...selves.map((s) => s.length));

	const lines = [
		`${'* stage'.padEnd(nameWidth)}  ${'total'.padStart(totalWidth)}  ${'self'.padStart(selfWidth)}`,
		`${'-'.repeat(nameWidth)}  ${'-'.repeat(totalWidth)}  ${'-'.repeat(selfWidth)}`
	];
	rows.forEach((row, i) => {
		lines.push(
			`${label(row).padEnd(nameWidth)}  ${totals[i].padStart(totalWidth)}  ${selves[i].padStart(selfWidth)}`
		);
	});
	return lines.join('\n');
}

/**
 * One fixture's whole readout: a heading, the longest path, then the table.
 *
 * The longest path is printed above the table as well as marked in it, because
 * the line is the answer and the table is the evidence.
 */
export function formatReport(title: string, report: ProfileReport): string {
	return [
		`${title} — ${ms(report.totalMs)} in all`,
		formatLongestPath(report),
		'',
		formatSpanTable(reportRows(report)),
		''
	].join('\n');
}
