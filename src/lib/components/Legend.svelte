<script lang="ts">
	import { DEPTH_STOPS, DIVERGING_STOPS } from '../heatmap.ts';
	import type { HeatmapMode } from '../heatmap.ts';
	import { Planner } from '../planner.svelte.ts';

	let { planner }: { planner: Planner } = $props();

	const depthGradient = `linear-gradient(to right, ${DEPTH_STOPS.join(', ')})`;
	const divergingGradient = `linear-gradient(to right, ${DIVERGING_STOPS.join(', ')})`;

	/** The three water layers, named for what you'd be looking at. */
	const MODES: { key: HeatmapMode; label: string }[] = [
		{ key: 'depth', label: 'What lands' },
		{ key: 'vsTarget', label: 'Next to its goal' },
		{ key: 'moisture', label: 'Soil moisture' }
	];

	const LAYERS = [
		{ key: 'heads', label: 'Heads' },
		{ key: 'drip', label: 'Drip' },
		{ key: 'water', label: 'Water' }
	] as const;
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
