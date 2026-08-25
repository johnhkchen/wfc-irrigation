<script lang="ts">
	/**
	 * The door onto the three readers in `../irrigation/ingest/`. Paste or drop
	 * a plan, we work out for ourselves which kind it is, and show what we got
	 * before anything is committed — the planner's yard only changes when the
	 * visitor presses "Use this yard".
	 */
	import type { Yard } from '#lib';
	import { ingestCanonicalPlan } from '../irrigation/ingest/canonical-plan.ts';
	import { ingestGeojson } from '../irrigation/ingest/geojson.ts';
	import { ingestSvg } from '../irrigation/ingest/svg.ts';
	import { Planner } from '../planner.svelte.ts';
	import PlanView from './PlanView.svelte';

	let { planner }: { planner: Planner } = $props();

	let text = $state('');
	let dragging = $state(false);

	type Reading =
		{ ok: true; yard: Yard; notes: string[]; provenance: string } | { ok: false; trouble: string };

	/** What we say when nothing about the text tells us what it is. */
	const CANT_TELL =
		"Couldn't read that — it doesn't look like a drawing, GPS shapes, or a Plantastic plan.";

	/**
	 * Every typed error code the three readers can raise, in plain words. Their
	 * own messages are written for us, not for the visitor, so they never reach
	 * the screen.
	 */
	const TROUBLE: Record<string, string> = {
		'not-svg': CANT_TELL,
		'not-json': CANT_TELL,
		'not-feature-collection': CANT_TELL,
		'not-v0': CANT_TELL,
		'no-viewbox': "Couldn't read that drawing — it doesn't say how big the yard is.",
		'bad-shape': "Couldn't read that — one of the shapes isn't a shape we can follow.",
		'bad-geometry': "Couldn't read that — one of the shapes isn't a shape we can follow.",
		'no-plots': 'Read that fine, but there is no ground in it to water.'
	};

	const plots = (n: number): string => `${n} ${n === 1 ? 'plot' : 'plots'}`;

	/** Work out which kind of plan this is, then read it. */
	function read(raw: string): Reading | null {
		const body = raw.trim();
		if (body === '') return null;

		if (body.startsWith('<')) {
			const result = ingestSvg(body);
			return result.ok
				? {
						ok: true,
						yard: result.yard,
						notes: result.notes,
						provenance: `Read from an SVG drawing — ${plots(result.yard.plots.length)}.`
					}
				: { ok: false, trouble: TROUBLE[result.error.code] ?? CANT_TELL };
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			return { ok: false, trouble: CANT_TELL };
		}
		const shape = parsed as { schema_version?: unknown; type?: unknown } | null;

		if (shape !== null && typeof shape === 'object' && shape.schema_version === 'v0') {
			const result = ingestCanonicalPlan(body);
			return result.ok
				? {
						ok: true,
						yard: result.yard,
						notes: result.notes,
						provenance: `Read from a Plantastic drawing — ${plots(result.yard.plots.length)}.`
					}
				: { ok: false, trouble: TROUBLE[result.error.code] ?? CANT_TELL };
		}

		if (shape !== null && typeof shape === 'object' && shape.type === 'FeatureCollection') {
			const result = ingestGeojson(body);
			return result.ok
				? {
						ok: true,
						yard: result.yard,
						notes: result.notes,
						provenance: `Read from GPS shapes — ${plots(result.yard.plots.length)}.`
					}
				: { ok: false, trouble: TROUBLE[result.error.code] ?? CANT_TELL };
		}

		return { ok: false, trouble: CANT_TELL };
	}

	const reading = $derived(read(text));

	async function onDrop(event: DragEvent): Promise<void> {
		event.preventDefault();
		dragging = false;
		const file = event.dataTransfer?.files?.[0];
		if (file) text = await file.text();
		else {
			const dropped = event.dataTransfer?.getData('text/plain');
			if (dropped) text = dropped;
		}
	}

	function use(): void {
		if (reading?.ok) planner.setYard(reading.yard, reading.provenance);
	}
</script>

<section class="clay-surface panel" aria-label="Import a plan">
	<h3>Import a plan</h3>
	<p class="hint">
		Paste a drawing, GPS shapes, or a Plantastic plan below — or drop the file on the box. We work
		out which is which.
	</p>

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="drop"
		class:over={dragging}
		ondragover={(event) => {
			event.preventDefault();
			dragging = true;
		}}
		ondragleave={() => (dragging = false)}
		ondrop={onDrop}
	>
		<label class="sr-only" for="import-text">The plan to read</label>
		<textarea
			id="import-text"
			class="clay-well"
			rows="6"
			spellcheck="false"
			placeholder="Paste or drop a plan here…"
			bind:value={text}></textarea>
	</div>

	{#if reading}
		{#if reading.ok}
			<p class="chip clay-chip good" role="status">✔ read</p>
			<p class="provenance">{reading.provenance}</p>
			{#if reading.notes.length > 0}
				<ul class="notes">
					{#each reading.notes as note (note)}
						<li>{note}</li>
					{/each}
				</ul>
			{/if}

			<div class="preview">
				<PlanView {planner} yard={reading.yard} />
			</div>

			<button class="clay-button" onclick={use}>Use this yard</button>
		{:else}
			<p class="chip clay-chip bad" role="status">✕ can’t read</p>
			<p class="trouble">{reading.trouble}</p>
		{/if}
	{/if}

	{#if planner.provenance}
		<p class="in-use">Now planning: {planner.provenance}</p>
	{/if}
</section>

<style>
	.panel {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		padding: 1rem;
	}
	h3 {
		margin: 0;
		font-size: 1.05rem;
		font-weight: 600;
	}
	.hint {
		margin: 0;
		font-size: 0.85rem;
		color: var(--clay-ink-soft);
	}
	.drop {
		border-radius: var(--clay-radius-sm);
	}
	.drop.over {
		outline: 3px solid color-mix(in srgb, var(--clay-primary) 45%, transparent);
		outline-offset: 2px;
	}
	textarea {
		display: block;
		width: 100%;
		padding: 0.6rem 0.7rem;
		border: none;
		border-radius: var(--clay-radius-sm);
		font-family: var(--clay-font-body);
		font-size: 0.82rem;
		color: var(--clay-ink);
		resize: vertical;
	}
	textarea:focus-visible {
		outline: 3px solid color-mix(in srgb, var(--clay-primary) 45%, transparent);
		outline-offset: 2px;
	}
	.chip {
		align-self: flex-start;
		margin: 0;
		padding: 0.3em 0.75em;
		font-size: 0.8rem;
		font-weight: 700;
	}
	.good {
		color: #4a7c47;
	}
	.bad {
		color: #a63a2b;
	}
	.provenance {
		margin: 0;
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--clay-ink);
	}
	.trouble {
		margin: 0;
		font-size: 0.88rem;
		color: var(--clay-ink);
	}
	.notes {
		margin: 0;
		padding-left: 1.1rem;
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}
	.in-use {
		margin: 0;
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}
	.preview {
		margin: 0.1rem 0;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	button {
		align-self: flex-start;
	}
</style>
