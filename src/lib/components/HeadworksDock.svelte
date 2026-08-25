<script lang="ts">
	/**
	 * The headworks, docked.
	 *
	 * The whole assembly — timer, backflow preventer, the valve manifold and the
	 * filter-and-reducer kits — used to float on a panel over the middle of the
	 * yard, hiding the plan it was explaining. It lives here instead: a strip
	 * directly under the plan, shut by default to one line naming what is in it,
	 * open when someone asks for the hardware.
	 *
	 * On the plan itself only the tap, the timer on the wall and the valve boxes
	 * are left. Following one of those (`Planner.showHeadworks`) opens this and
	 * rings the parts it stands for.
	 *
	 * A part's card comes up in the plan's one shared card slot, anchored in the
	 * strip's own units — the same slot the plan uses, so opening a part here
	 * still puts away whatever the plan had open.
	 */
	import { headworksSummary } from '#lib';
	import type { HeadworksPart } from '#lib';
	import { Planner } from '../planner.svelte.ts';
	import CardSlot from './CardSlot.svelte';
	import HeadworksStrip from './HeadworksStrip.svelte';

	let { planner }: { planner: Planner } = $props();

	const works = $derived(planner.headworks);
	const summary = $derived(headworksSummary(works));

	/** The part whose card is open, when the open card is a part's. */
	const picked: HeadworksPart | null = $derived.by(() => {
		const card = planner.card;
		if (card?.kind !== 'part') return null;
		return works.parts.find((part) => part.id === card.id) ?? null;
	});

	/**
	 * What the parts list calls that part — the list itself, looked up, never a
	 * second copy of the words. A part the list does not buy on its own line
	 * (the backflow, before any drip zone exists) says so instead.
	 */
	const pickedLine = $derived.by(() => {
		const item = picked?.bomItem;
		if (item === undefined) return null;
		return planner.bom.find((line) => line.item === item) ?? null;
	});

	/**
	 * Open a part's card, or put it away again if it was the one showing. The
	 * anchor is in strip units and the slot is measured against the strip, so
	 * the card hangs beside its own glyph here the same way it did on the plan.
	 */
	function pickPart(part: HeadworksPart, opener: Element): void {
		planner.toggleCard({ kind: 'part', id: part.id, at: part.at }, opener);
	}

	let panel: HTMLDivElement | undefined = $state.raw();

	/**
	 * Followed a glyph on the plan: bring the strip into view and put focus on
	 * it, so the keyboard lands where the ring is rather than back up the page.
	 */
	$effect(() => {
		if (!planner.headworksOpen || planner.headworksRinged.length === 0) return;
		panel?.scrollIntoView({ block: 'nearest' });
		panel?.focus();
	});
</script>

{#if works.parts.length > 0}
	<section class="dock clay-surface" aria-labelledby="headworks-heading">
		<div class="head">
			<h2 class="section-label" id="headworks-heading">The headworks</h2>
			<button
				class="clay-button clay-button--soft toggle"
				aria-expanded={planner.headworksOpen}
				aria-controls="headworks-panel"
				onclick={() => planner.toggleHeadworks()}
				>{summary} — {planner.headworksOpen ? 'close' : 'open'}</button
			>
		</div>

		{#if planner.headworksOpen}
			<div
				class="panel"
				id="headworks-panel"
				bind:this={panel}
				tabindex="-1"
				role="group"
				aria-label="The headworks, drawn"
			>
				{#if planner.headworksNote}
					<p class="hint" role="status">{planner.headworksNote}</p>
				{/if}
				<div class="strip-wrap clay-well">
					<svg
						class="strip"
						viewBox="0 0 {works.size[0]} {works.size[1]}"
						aria-label="The gear at the tap — pick a part to see what it is"
					>
						<HeadworksStrip
							{works}
							picked={picked?.id ?? null}
							ringed={planner.headworksRinged}
							tooltips={!planner.cardOpen}
							zoneColor={(zoneId) => planner.zoneColor(zoneId).hex}
							onpick={pickPart}
						/>
					</svg>
				</div>

				{#if picked}
					<CardSlot
						label={picked.label}
						at={picked.at}
						size={works.size}
						opener={planner.cardOpener}
						onclose={() => planner.closeCard()}
					>
						<p class="what">
							<span class="glyph-chip" aria-hidden="true">{picked.glyph}</span>{picked.label}
						</p>
						{#if pickedLine}
							<p class="line">
								<strong>{pickedLine.item}</strong> — {pickedLine.spec}. Buy {pickedLine.quantity}{pickedLine.unit ===
								'm'
									? ' m'
									: ''}.
							</p>
						{:else}
							<p class="line">Not a line of its own on the parts list — it comes with the kit.</p>
						{/if}
					</CardSlot>
				{/if}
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

	.toggle {
		border: none;
		padding: 0.35em 0.9em;
		font-family: var(--clay-font-body);
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
		text-align: left;
		cursor: pointer;
		transition: var(--clay-press);
	}
	.toggle[aria-expanded='true'] {
		box-shadow: var(--clay-shadow-pressed);
		background: color-mix(in srgb, var(--clay-primary) 14%, var(--clay-surface-raised));
	}

	/* The card hangs inside the panel, beside the glyph it is about. */
	.panel {
		position: relative;
		margin-top: 0.7rem;
	}
	.panel:focus-visible {
		outline: 2px solid var(--clay-primary);
		outline-offset: 4px;
		border-radius: var(--clay-radius-sm);
	}

	.hint {
		margin: 0 0 0.5rem;
		font-size: 0.8rem;
		color: var(--clay-ink-soft);
	}

	.strip-wrap {
		padding: 0.6rem 0.7rem;
	}

	.strip {
		display: block;
		width: 100%;
		height: auto;
	}

	/* The words in the card. The slot itself owns where it lands. */
	.what {
		margin: 0;
		font-size: 0.92rem;
		font-weight: 700;
		line-height: 1.4;
		color: var(--clay-ink);
	}
	.line {
		margin: 0.25rem 0 0;
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--clay-ink-soft);
	}
	.line strong {
		color: var(--clay-ink);
	}
	.glyph-chip {
		margin-right: 0.4em;
		font-size: 1.05em;
	}

	/*
	 * Printing carries the stations, and every station card already prints the
	 * same strip at the top of its own page. One assembly per page is enough.
	 */
	@media print {
		.dock {
			display: none;
		}
	}
</style>
