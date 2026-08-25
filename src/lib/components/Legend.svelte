<script lang="ts">
	import { PIPE_LEGEND_ROWS, PLANTING_CLASSES } from '#lib';
	import { DEPTH_STOPS, DIVERGING_STOPS } from '../heatmap.ts';
	import type { HeatmapMode } from '../heatmap.ts';
	import { Planner } from '../planner.svelte.ts';
	import { PLANTING_COLORS, PLANTING_GLYPHS, PLANTING_LABELS } from '../planting.ts';
	import PipeRun from './PipeRun.svelte';

	let { planner }: { planner: Planner } = $props();

	const depthGradient = `linear-gradient(to right, ${DEPTH_STOPS.join(', ')})`;
	const divergingGradient = `linear-gradient(to right, ${DIVERGING_STOPS.join(', ')})`;

	/** The three water layers, named for what you'd be looking at. */
	const MODES: { key: HeatmapMode; label: string }[] = [
		{ key: 'depth', label: 'What lands' },
		{ key: 'vsTarget', label: 'Next to its goal' },
		{ key: 'moisture', label: 'Soil moisture' }
	];

	/**
	 * What the plan can show. "Pipes" is the supply side — the buried mainline
	 * out to the valves and the laterals from each valve to its sprinklers —
	 * and it comes on and off as one thing, because they are one trench.
	 */
	const LAYERS = [
		{ key: 'heads', label: 'Heads' },
		{ key: 'pipes', label: 'Pipes' },
		{ key: 'drip', label: 'Drip' },
		{ key: 'water', label: 'Water' },
		{ key: 'plants', label: 'What could grow here' }
	] as const;

	/**
	 * The line samples are drawn by the same component the plan draws with, at
	 * the same scale — so a sample is the line, not a picture of it. The sample
	 * box is 3 m wide and 0.5 m tall in plan meters.
	 */
	const SAMPLE_M = { w: 3, h: 0.5 };
</script>

<div class="legend">
	<div class="row" role="group" aria-label="What the colors mean">
		{#each MODES as mode (mode.key)}
			<button
				class="clay-chip mode"
				aria-pressed={planner.heatmapMode === mode.key}
				onclick={() => (planner.heatmapMode = mode.key)}
			>
				{mode.label}
			</button>
		{/each}

		{#if planner.heatmapMode === 'depth'}
			<div class="scale">
				<span class="end">0</span>
				<div class="ramp" style="background: {depthGradient}"></div>
				<span class="end">{Math.round(planner.heatmap.maxMm)} mm/wk</span>
			</div>
		{:else if planner.heatmapMode === 'moisture'}
			<div class="scale">
				<span class="end">dry</span>
				<div class="ramp" style="background: {depthGradient}"></div>
				<span class="end">full</span>
			</div>
		{:else}
			<div class="scale stacked">
				<div class="ramp" style="background: {divergingGradient}"></div>
				<div class="ends">
					<span class="end">drier</span>
					<span class="end">on target</span>
					<span class="end">wetter</span>
				</div>
			</div>
		{/if}
	</div>

	{#if planner.layers.drip || planner.layers.pipes}
		<div class="row" role="group" aria-label="What the lines are">
			{#each PIPE_LEGEND_ROWS as line (line.cls)}
				<span class="clay-chip line-chip">
					<svg
						class="sample"
						viewBox="0 0 {SAMPLE_M.w} {SAMPLE_M.h}"
						style="width: {SAMPLE_M.w * 1.1}rem"
						aria-hidden="true"
					>
						<PipeRun
							cls={line.cls}
							from={[0.05, SAMPLE_M.h / 2]}
							to={[SAMPLE_M.w - 0.05, SAMPLE_M.h / 2]}
						/>
					</svg>
					{line.words}
				</span>
			{/each}
		</div>
	{/if}

	<div class="row" role="group" aria-label="What to show on the plan">
		<span class="label">Show:</span>
		{#each LAYERS as layer (layer.key)}
			<button
				class="clay-chip mode"
				aria-pressed={planner.layers[layer.key]}
				onclick={() => planner.toggleLayer(layer.key)}
			>
				{layer.label}
			</button>
		{/each}
	</div>

	{#if planner.layers.plants}
		<div class="row" role="group" aria-label="What could grow here">
			{#each PLANTING_CLASSES as cls (cls)}
				{@const count = planner.plantingCounts?.[cls] ?? 0}
				<span class="clay-chip class-chip" class:absent={count === 0}>
					<span class="swatch" style="background: {PLANTING_COLORS[cls]}" aria-hidden="true"
						>{PLANTING_GLYPHS[cls]}</span
					>
					{PLANTING_LABELS[cls]}{count === 0 ? ' — none here' : ''}
				</span>
			{/each}
			<button
				class="clay-button clay-button--soft shuffle"
				onclick={() => planner.reshufflePlanting()}>Reshuffle planting</button
			>
		</div>
		<p class="label note">
			One arrangement out of many — click a patch to read it, or reshuffle for another.
		</p>
	{/if}
</div>

<style>
	.legend {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		color: var(--clay-ink);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}

	.mode {
		border: none;
		padding: 0.35em 0.9em;
		font-family: var(--clay-font-body);
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
		cursor: pointer;
		transition: var(--clay-press);
	}
	.mode[aria-pressed='true'] {
		box-shadow: var(--clay-shadow-pressed);
		background: color-mix(in srgb, var(--clay-primary) 14%, var(--clay-surface-raised));
	}

	.line-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.5em;
		padding: 0.3em 0.8em;
		font-size: 0.82rem;
		font-weight: 500;
	}
	.sample {
		display: block;
		height: auto;
		overflow: visible;
	}

	.class-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4em;
		padding: 0.3em 0.8em 0.3em 0.35em;
		font-size: 0.82rem;
		font-weight: 500;
	}
	.class-chip.absent {
		opacity: 0.5;
	}
	.swatch {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.5em;
		height: 1.5em;
		border-radius: var(--clay-radius-pill);
		font-size: 0.85em;
		line-height: 1;
		color: #fff;
	}

	.shuffle {
		padding: 0.35em 0.9em;
		font-size: 0.85rem;
	}

	.note {
		margin: 0;
	}

	.scale {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.5rem;
		min-width: 12rem;
	}
	.ramp {
		flex: 1;
		height: 0.7rem;
		border-radius: var(--clay-radius-pill);
		box-shadow: var(--clay-shadow-well);
	}
	.scale.stacked {
		flex-direction: column;
		align-items: stretch;
		gap: 0.15rem;
	}
	.ends {
		display: flex;
		justify-content: space-between;
	}
	.end,
	.label {
		font-size: 0.8rem;
		font-weight: 500;
		color: var(--clay-ink-soft);
		white-space: nowrap;
	}
</style>
