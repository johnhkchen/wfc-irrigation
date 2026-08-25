<script lang="ts">
	import ImportPanel from '../lib/components/ImportPanel.svelte';
	import Legend from '../lib/components/Legend.svelte';
	import HeadworksDock from '../lib/components/HeadworksDock.svelte';
	import PlanView from '../lib/components/PlanView.svelte';
	import ProfileDock from '../lib/components/ProfileDock.svelte';
	import Timeline from '../lib/components/Timeline.svelte';
	import ZoneCard from '../lib/components/ZoneCard.svelte';
	import BomTable from '../lib/components/BomTable.svelte';
	import StationsView from '../lib/components/StationsView.svelte';
	import { DEMO_YARDS, Planner } from '../lib/planner.svelte.ts';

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
		<header class="screen-only mb-6">
			<h1 class="masthead">Soak</h1>
			<p class="tag">Plans the watering — sprinklers for the lawns, drip for the rest.</p>
			<nav class="yards" aria-label="The yard">
				<span class="yards-label">The yard:</span>
				{#each DEMO_YARDS as demo, i (demo.id)}
					{#if i > 0}<span class="dot" aria-hidden="true">·</span>{/if}
					<button
						class="clay-chip yard-chip"
						aria-pressed={planner.yard.id === demo.id}
						onclick={() => planner.useDemoYard(demo.id)}>{demo.label}</button
					>
				{/each}
			</nav>
		</header>

		<main class="screen-only grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
			<section aria-label="The yard" class="flex flex-col gap-4">
				<h2 class="section-label">The yard</h2>
				<PlanView {planner} />
				<HeadworksDock {planner} />
				<ProfileDock {planner} />
				<h2 class="section-label">What lands where</h2>
				<Legend {planner} />
				<h2 class="section-label">Across the fortnight</h2>
				<p class="hint">
					Play it through: the yard wets on watering mornings and dries down in between.
				</p>
				<Timeline {planner} />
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

		<section aria-label="Stations" class="stations mt-8 flex flex-col gap-4">
			<h2 class="section-label screen-only">Stations</h2>
			<p class="hint screen-only">
				One card per valve — what it waters, how long it runs, and how much wire it takes to reach
				it. Print this and each card comes out on its own page.
			</p>
			<StationsView {planner} />
			<BomTable lines={planner.bom} />
		</section>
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
	.yards {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
		margin-top: 0.85rem;
	}
	.yards-label {
		font-size: 0.88rem;
		color: var(--clay-ink-soft);
	}
	.dot {
		color: var(--clay-ink-soft);
	}
	.yard-chip {
		border: none;
		padding: 0.35em 0.9em;
		font-family: var(--clay-font-body);
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
		cursor: pointer;
		transition: var(--clay-press);
	}
	/* The yard you are looking at sits pressed in, the way clay does. */
	.yard-chip[aria-pressed='true'] {
		box-shadow: var(--clay-shadow-pressed);
		background: color-mix(in srgb, var(--clay-primary) 14%, var(--clay-surface-raised));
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

	/*
	 * Printing this page means carrying the stations into the yard: the plan,
	 * the zone controls and the masthead are all screen furniture, and a card
	 * only starts a clean page if nothing else shares it.
	 */
	@media print {
		.screen-only {
			display: none;
		}
		.stations {
			margin: 0;
			gap: 0;
		}
		.page {
			background: #fff;
		}
	}
</style>
