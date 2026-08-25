<script lang="ts">
	import type { Hydrozone, WateringMethod, ZoneVerdict } from '#lib';
	import { Planner, plantable } from '../planner.svelte.ts';

	let { planner, zone }: { planner: Planner; zone: Hydrozone } = $props();

	const stats = $derived(planner.report.zones.find((s) => s.zoneId === zone.id));
	const color = $derived(planner.zoneColor(zone.id));
	const plots = $derived(
		zone.plotIds
			.map((id) => planner.yard.plots.find((p) => p.id === id))
			.filter((p) => p !== undefined)
	);
	const selected = $derived(planner.selectedPlot);

	/**
	 * What this zone cannot do from where the tap is now — ground no trench can
	 * reach, or a drip run longer than one line may be. Empty almost always;
	 * moving the tap is what usually fills it.
	 */
	const troubles = $derived(planner.zoneTroubles(zone.id));
	const canMoveHere = $derived(
		selected !== null && plantable(selected) && !zone.plotIds.includes(selected.id)
	);

	/** Status carried by icon + word, never color alone. */
	const VERDICT: Record<ZoneVerdict, { icon: string; word: string; color: string }> = {
		under: { icon: '▲', word: 'under', color: '#9a6a00' },
		ok: { icon: '●', word: 'ok', color: '#4a7c47' },
		over: { icon: '▼', word: 'over', color: '#a63a2b' }
	};
</script>

<article class="clay-surface card">
	<header>
		<span class="swatch" style="background: {color.hex}" aria-hidden="true"
			>{color.recycled ? '✻' : ''}</span
		>
		<h3>{zone.name}</h3>
		{#if stats}
			{@const v = VERDICT[stats.verdict]}
			<span
				class="verdict"
				style="color: {v.color}; background: color-mix(in srgb, {v.color} 12%, transparent)"
				>{v.icon} {v.word}</span
			>
		{/if}
		<button
			class="remove"
			aria-label="Remove {zone.name}"
			onclick={() => planner.removeZone(zone.id)}>×</button
		>
	</header>

	<label class="method">
		<span>Waters with</span>
		<select
			value={zone.method}
			onchange={(event) => planner.setMethod(zone.id, event.currentTarget.value as WateringMethod)}
		>
			<option value="spray">spray</option>
			<option value="rotor">rotor</option>
			<option value="drip">drip</option>
		</select>
	</label>

	<div class="plots">
		{#each plots as plot (plot.id)}
			<span class="clay-chip plot-chip">
				{plot.name}
				<button
					aria-label="Take {plot.name} off this zone"
					onclick={() => planner.removePlot(plot.id)}>×</button
				>
			</span>
		{:else}
			<span class="muted">No plots yet — pick one on the plan.</span>
		{/each}
		{#if canMoveHere && selected}
			<button
				class="clay-button move"
				aria-label="Move here — put {selected.name} on {zone.name}"
				onclick={() => planner.assignPlot(selected.id, zone.id)}
			>
				Move here
			</button>
		{/if}
	</div>

	<div class="regimen">
		<label>
			<span>Minutes per run</span>
			<input
				type="range"
				min="0"
				max="60"
				step="5"
				value={zone.regimen.minutes}
				oninput={(event) => planner.setRegimen(zone.id, { minutes: +event.currentTarget.value })}
			/>
		</label>
		<label>
			<span>Runs per week</span>
			<input
				type="range"
				min="0"
				max="7"
				step="1"
				value={zone.regimen.runsPerWeek}
				oninput={(event) =>
					planner.setRegimen(zone.id, { runsPerWeek: +event.currentTarget.value })}
			/>
		</label>
		<p class="current">{zone.regimen.minutes} min · {zone.regimen.runsPerWeek}×/week</p>
		{#if zone.method === 'drip'}
			<button class="clay-button clay-button--soft shuffle" onclick={() => planner.reshuffle()}>
				Reshuffle
			</button>
		{/if}
	</div>

	{#if stats}
		<div class="stats">
			<div class="tile clay-well">
				<strong>{Math.round(stats.avgMm)}</strong>
				<span>avg mm/wk</span>
				<span class="sub">target {Math.round(stats.targetMmPerWeek)}</span>
			</div>
			<div class="tile clay-well">
				<strong>{Math.round(stats.duLq * 100)}%</strong>
				<span>evenness</span>
			</div>
			<div class="tile clay-well">
				<strong>{Math.round(stats.litersPerWeek).toLocaleString('en-US')}</strong>
				<span>L/week</span>
			</div>
			<div class="tile clay-well">
				<strong>{stats.flowLpm.toFixed(1)}</strong>
				<span>Lpm needed of {planner.yard.supplyLpm}</span>
			</div>
			{#if stats.plantWater}
				<div class="tile clay-well">
					<strong>{stats.plantWater.watered} of {stats.plantWater.total}</strong>
					<span>plants get a full drink</span>
				</div>
			{/if}
		</div>
		{#each stats.notes as note (note)}
			<p class="note">{note}.</p>
		{/each}
	{/if}

	{#if troubles.length > 0}
		<div class="trouble" role="status" aria-live="polite">
			<p class="what"><span aria-hidden="true">▲</span> No pipe can get there</p>
			<ul>
				{#each troubles as trouble (trouble)}
					<li>{trouble}</li>
				{/each}
			</ul>
		</div>
	{/if}
</article>

<style>
	.card {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
		padding: 1rem 1.1rem;
		color: var(--clay-ink);
	}

	header {
		display: flex;
		align-items: center;
		gap: 0.55rem;
	}
	h3 {
		flex: 1;
		margin: 0;
		font-size: 1.1rem;
	}
	.swatch {
		display: grid;
		place-items: center;
		width: 1.1rem;
		height: 1.1rem;
		border-radius: 0.35rem;
		font-size: 0.7rem;
		line-height: 1;
		color: #fff;
		box-shadow: var(--clay-shadow-raised);
	}
	.verdict {
		padding: 0.15em 0.65em;
		border-radius: var(--clay-radius-pill);
		font-size: 0.8rem;
		font-weight: 700;
		white-space: nowrap;
	}
	.remove {
		border: none;
		background: none;
		padding: 0 0.3em;
		font-size: 1.1rem;
		line-height: 1;
		color: var(--clay-ink-soft);
		cursor: pointer;
	}
	.remove:hover {
		color: var(--clay-ink);
	}

	/*
	 * What this zone cannot do from where the tap is. Status by icon and word,
	 * never by the color of the box alone.
	 */
	.trouble {
		border-radius: var(--clay-radius-sm);
		padding: 0.55rem 0.7rem;
		background: color-mix(in srgb, #a63a2b 10%, transparent);
	}
	.trouble .what {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
	}
	.trouble ul {
		margin: 0.25rem 0 0;
		padding-left: 1.1em;
	}
	.trouble li {
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--clay-ink-soft);
	}

	.method {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.9rem;
	}
	.method select {
		flex: 1;
		border: none;
		border-radius: var(--clay-radius-sm);
		background: var(--clay-well);
		box-shadow: var(--clay-shadow-well);
		padding: 0.3em 2em 0.3em 0.7em;
		font-family: var(--clay-font-body);
		font-size: 0.9rem;
		color: var(--clay-ink);
	}

	.plots {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.plot-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.25em;
		padding: 0.25em 0.4em 0.25em 0.7em;
		font-size: 0.82rem;
		font-weight: 500;
	}
	.plot-chip button {
		border: none;
		background: none;
		padding: 0 0.2em;
		font-size: 0.95em;
		color: var(--clay-ink-soft);
		cursor: pointer;
	}
	.plot-chip button:hover {
		color: var(--clay-ink);
	}
	.move {
		padding: 0.35em 1em;
		font-size: 0.85rem;
	}
	.muted {
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}

	.regimen {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.regimen label {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}
	.regimen label span {
		flex: 0 0 7.5rem;
	}
	.regimen input[type='range'] {
		flex: 1;
		accent-color: var(--clay-primary);
	}
	.current {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 700;
	}
	.shuffle {
		align-self: flex-start;
		padding: 0.35em 1em;
		font-size: 0.85rem;
	}

	.stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(5.2rem, 1fr));
		gap: 0.4rem;
	}
	.tile {
		display: flex;
		flex-direction: column;
		padding: 0.45rem 0.55rem;
		border-radius: var(--clay-radius-sm);
	}
	.tile strong {
		font-size: 1.25rem;
		line-height: 1.15;
	}
	.tile span {
		font-size: 0.68rem;
		color: var(--clay-ink-soft);
	}
	.tile .sub {
		font-weight: 700;
	}

	.note {
		margin: 0;
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}
</style>
