<script lang="ts">
	import ImportPanel from '../lib/components/ImportPanel.svelte';
	import Legend from '../lib/components/Legend.svelte';
	import PlanView from '../lib/components/PlanView.svelte';
	import ZoneCard from '../lib/components/ZoneCard.svelte';
	import { Planner } from '../lib/planner.svelte.ts';

	const planner = new Planner();
</script>

<svelte:head>
	<title>Soak</title>
	<meta
		name="description"
		content="Plans the watering — sprinklers for the lawns, drip for the rest."
	/>
</svelte:head>

<div class="b28-clay page min-h-screen">
	<div class="mx-auto max-w-6xl px-5 py-8">
		<header class="mb-6">
			<h1 class="masthead">Soak</h1>
			<p class="tag">Plans the watering — sprinklers for the lawns, drip for the rest.</p>
		</header>

		<main class="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
			<section aria-label="The yard" class="flex flex-col gap-4">
				<h2 class="section-label">The yard</h2>
				<PlanView {planner} />
				<h2 class="section-label">What lands where</h2>
				<Legend {planner} />
			</section>

			<aside aria-label="Zones" class="flex flex-col gap-4">
				<ImportPanel {planner} />

				<h2 class="section-label">Zones</h2>
				{#if planner.selectedPlot}
					<p class="hint">
						Picked <strong>{planner.selectedPlot.name}</strong> — press “Move here” on a zone, or click
						it again to let go.
					</p>
				{:else}
					<p class="hint">Pick a plot on the plan, then choose its zone.</p>
				{/if}

				{#each planner.zones as zone (zone.id)}
					<ZoneCard {planner} {zone} />
				{/each}

				<footer class="flex flex-col gap-3">
					<button class="clay-button self-start" onclick={() => planner.addZone()}>New zone</button>
					{#if planner.unassigned.length > 0}
						<p class="hint">
							Not on a zone yet: {planner.unassigned.map((p) => p.name).join(', ')}.
						</p>
					{/if}
				</footer>
			</aside>
		</main>
	</div>
</div>

<style>
	.masthead {
		margin: 0;
		font-size: 2.6rem;
		font-weight: 600;
		line-height: 1.1;
	}
	.tag {
		margin: 0.25rem 0 0;
		font-size: 1.05rem;
		color: var(--clay-ink-soft);
	}
	.section-label {
		margin: 0;
		font-size: 1.25rem;
		font-weight: 600;
	}
	.hint {
		margin: 0;
		font-size: 0.88rem;
		color: var(--clay-ink-soft);
	}
	.hint strong {
		color: var(--clay-ink);
	}
</style>
