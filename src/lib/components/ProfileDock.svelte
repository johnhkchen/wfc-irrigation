<script lang="ts">
	/**
	 * Where the time went, docked — the dev-only twin of `pnpm run profile`.
	 *
	 * Only ever rendered when the page was asked to time itself (`?profile`).
	 * Without the flag the planner hands `NOOP_PROFILER` to every recompute and
	 * this strip is never in the tree at all, so an ordinary visit pays nothing
	 * for it.
	 *
	 * It reads the LAST recompute, and it is a strip below the headworks dock
	 * rather than a panel over the plan: the same discipline every other dock
	 * keeps since S-012 — nothing covers the yard.
	 *
	 * The longest path is pinned at the top and stays there whether the tree is
	 * open or shut, because it is the only line that decides what to look at
	 * next. The tree underneath is the evidence for it, and the rows on the path
	 * carry an arrow AND the word "longest" — never the mark alone.
	 *
	 * Beside the total is WHERE the work happened (T-018-02): in a worker, or
	 * inline on the page's own thread. Icon and word both, and when a worker was
	 * meant to do it and could not, the reason follows underneath — a fallback
	 * anybody can see is a fallback somebody can fix.
	 */
	import { formatLongestPath, ms, reportRows } from '#lib';
	import { Planner } from '../planner.svelte.ts';

	let { planner }: { planner: Planner } = $props();

	const report = $derived(planner.profile);
	const rows = $derived(report ? reportRows(report) : []);
	const longest = $derived(report ? formatLongestPath(report) : null);

	/** How far in a row sits, in the same rem step the terminal table uses. */
	const indent = (depth: number): string => `padding-left: ${0.4 + depth * 0.9}rem`;
</script>

{#if planner.profiling}
	<section class="dock clay-surface" aria-labelledby="profile-heading">
		<div class="head">
			<h2 class="section-label" id="profile-heading">Where the time went</h2>
			{#if report}
				<span class="clay-chip status" role="status">⏱ {ms(report.totalMs)} in all</span>
				{#if planner.solvedIn}
					<span class="clay-chip status" role="status" data-testid="solved-in">
						{planner.solvedIn === 'worker' ? '⚙ solved in a worker' : '🧵 solved inline'}
					</span>
				{/if}
				<button
					class="clay-button clay-button--soft toggle"
					aria-expanded={planner.profileOpen}
					aria-controls="profile-panel"
					onclick={() => planner.toggleProfile()}
					>{planner.profileOpen ? 'Hide the stages' : 'Show every stage'}</button
				>
			{:else}
				<span class="clay-chip status" role="status">⏳ nothing timed yet</span>
			{/if}
		</div>

		{#if planner.fellBack}
			<p class="hint" data-testid="fell-back">
				The worker was meant to lay this one: {planner.fellBack}. It was laid inline instead.
			</p>
		{/if}

		{#if longest}
			<p class="longest">{longest}</p>
		{:else}
			<p class="hint">The first plan is still being laid — this fills in once it lands.</p>
		{/if}

		{#if report && planner.profileOpen}
			<div class="panel clay-well" id="profile-panel">
				<table>
					<caption class="visually-hidden">
						Every stage of the last plan, with the time inside it and the time it spent on its own
						work. Stages on the longest path are marked.
					</caption>
					<thead>
						<tr>
							<th scope="col">Stage</th>
							<th scope="col" class="num">Total</th>
							<th scope="col" class="num">On its own</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row, i (`${i}-${row.name}`)}
							<tr class:on={row.onLongestPath}>
								<th scope="row" style={indent(row.depth)}>
									{#if row.onLongestPath}
										<span class="mark"><span aria-hidden="true">→</span> longest</span>
									{/if}
									{row.name}
								</th>
								<td class="num">{ms(row.totalMs)}</td>
								<td class="num">{ms(row.selfMs)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
{/if}

<style>
	.dock {
		padding: 0.8rem 0.9rem;
	}

	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.5rem 0.8rem;
	}

	.section-label {
		margin: 0;
		font-size: 1.25rem;
		font-weight: 600;
	}

	.status {
		font-size: 0.82rem;
		font-weight: 700;
	}

	.toggle {
		border: none;
		padding: 0.35em 0.9em;
		font-family: var(--clay-font-body);
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
		cursor: pointer;
		transition: var(--clay-press);
	}
	.toggle[aria-expanded='true'] {
		box-shadow: var(--clay-shadow-pressed);
		background: color-mix(in srgb, var(--clay-primary) 14%, var(--clay-surface-raised));
	}

	/* The answer, pinned above the evidence. */
	.longest {
		margin: 0.6rem 0 0;
		font-size: 0.9rem;
		font-weight: 700;
		line-height: 1.5;
		color: var(--clay-ink);
	}

	.hint {
		margin: 0.6rem 0 0;
		font-size: 0.8rem;
		color: var(--clay-ink-soft);
	}

	.panel {
		margin-top: 0.7rem;
		padding: 0.5rem 0.6rem;
		overflow-x: auto;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.8rem;
	}

	th,
	td {
		padding: 0.15rem 0.4rem;
		text-align: left;
		font-weight: 400;
		color: var(--clay-ink-soft);
		white-space: nowrap;
	}

	thead th {
		font-weight: 700;
		color: var(--clay-ink);
		border-bottom: 1px solid var(--clay-border);
	}

	tbody th {
		width: 100%;
		color: var(--clay-ink);
	}

	.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	tr.on th,
	tr.on td {
		font-weight: 700;
		color: var(--clay-ink);
	}

	/* Icon and word both — the arrow alone would say nothing out loud. */
	.mark {
		margin-right: 0.4em;
		font-size: 0.72rem;
		font-weight: 700;
		color: var(--clay-primary);
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* A dev readout is not part of anybody's plan on paper. */
	@media print {
		.dock {
			display: none;
		}
	}
</style>
