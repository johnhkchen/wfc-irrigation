<script lang="ts">
	/**
	 * Every valve in the yard, one card each, gathered under the zone it
	 * belongs to and in the zone order the board already uses.
	 *
	 * Numbering is the timer's, not the zone's: station 1 is the first valve on
	 * the controller, and the cards keep that number wherever they are grouped,
	 * so "Station 5" on paper is slot 5 on the box in the garage.
	 */
	import { Planner } from '../planner.svelte.ts';
	import StationCard from './StationCard.svelte';

	let { planner }: { planner: Planner } = $props();

	/** Zones in board order, each with its own valves and their timer numbers. */
	const groups = $derived(
		planner.zones
			.map((zone) => ({
				zone,
				stations: planner.stations
					.map((station, i) => ({ station, number: i + 1 }))
					.filter(({ station }) => station.zoneId === zone.id)
			}))
			.filter((group) => group.stations.length > 0)
	);
</script>

{#if planner.stations.length === 0}
	<p class="empty">No valves yet — put some plots on a zone and the stations will appear here.</p>
{:else}
	<div class="groups">
		{#each groups as group (group.zone.id)}
			<section class="group" aria-label={group.zone.name}>
				<h3 class="group-name">
					{group.zone.name} · {group.stations.length}
					{group.stations.length === 1 ? 'valve' : 'valves'}
				</h3>
				{#each group.stations as { station, number } (station.id)}
					<StationCard {planner} {station} {number} />
				{/each}
			</section>
		{/each}
	</div>
{/if}

<style>
	.groups {
		display: flex;
		flex-direction: column;
		gap: 1.4rem;
	}

	.group {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}

	.group-name {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 700;
		color: var(--clay-ink-soft);
	}

	.empty {
		margin: 0;
		font-size: 0.88rem;
		color: var(--clay-ink-soft);
	}

	/*
	 * On paper the zone headings would each cost a page of their own, since
	 * every card below them starts a new one. The cards carry the zone name in
	 * their own titles, so the headings step aside.
	 */
	@media print {
		.groups,
		.group {
			display: block;
		}
		.group-name {
			display: none;
		}
	}
</style>
