<script lang="ts">
	/**
	 * The headworks, drawn: timer, backflow preventer, the valve manifold, and
	 * the filter-and-reducer kit hanging off each drip zone's first valve.
	 *
	 * Everything here is laid out in strip units by `headworks.ts` — one unit is
	 * one glyph box — and this draws a bare `<g>` in those units. The caller
	 * decides where that lands: the dock below the plan gives it an svg the
	 * width of the page, a station card gives it a small one of its own. One
	 * assembly, drawn once, so the screen and the printed card can never
	 * disagree.
	 *
	 * Every mark carries its word (`headworksWordLines`), never the icon alone.
	 */
	import { headworksWordLines } from '#lib';
	import type { HeadworksPart } from '#lib';
	import type { Headworks } from '#lib';

	let {
		works,
		picked = null,
		highlightStation,
		ringed: ringedIds = [],
		tooltips = true,
		zoneColor,
		onpick
	}: {
		works: Headworks;
		/** The part whose card is open, by id. */
		picked?: string | null;
		/** Ring the valve of this timer slot — what a station card points at. */
		highlightStation?: number;
		/**
		 * Ring these parts by id — what a glyph on the plan points at when it
		 * sends you down here. Same ring the station cards use: it reads on a
		 * black-and-white printer and never leans on color.
		 */
		ringed?: readonly string[];
		/**
		 * Whether a glyph may show its own hover tooltip. Off while a card is
		 * open: the card already says more than the tooltip would, and two
		 * things talking at once is the thing the card slot exists to stop.
		 */
		tooltips?: boolean;
		/** The zone palette, when the caller has one; ink otherwise. */
		zoneColor?: (zoneId: string) => string;
		/**
		 * Click or Enter on a glyph, with the glyph itself so the caller can hand
		 * focus back to it. Absent means the strip is a picture, not a control.
		 */
		onpick?: (part: HeadworksPart, opener: Element) => void;
	} = $props();

	/** Side of a glyph box, strip units — one box is one unit by definition. */
	const BOX = 1;
	/** How much of the box the mark itself fills. */
	const GLYPH = 0.52;
	/** Type size of the word under a box, strip units. */
	const WORD = 0.26;

	const f = (n: number): number => Number(n.toFixed(3));

	const valves = $derived(works.parts.filter((p) => p.kind === 'valve'));
	const timer = $derived(works.parts.find((p) => p.kind === 'timer'));
	const backflow = $derived(works.parts.find((p) => p.kind === 'backflow'));

	/** The valves out in a box of their own, over a tee in the mainline. */
	const remote = $derived(works.parts.filter((p) => p.kind === 'valve' && p.remote));

	/**
	 * The manifold: the header the valves at the tap all sit on, from the
	 * backflow to the last of them. It is one pipe, so it is one line — and it
	 * stops at the last valve BOLTED TO IT, because a valve out in the yard is
	 * not on this header however far along the timer its slot is.
	 */
	const spine = $derived.by(() => {
		if (!backflow) return null;
		const onIt = valves.filter((v) => !v.remote);
		if (onIt.length === 0) return null;
		return { x1: backflow.at[0], x2: onIt[onIt.length - 1].at[0], y: backflow.at[1] };
	});

	const accent = (part: HeadworksPart): string =>
		part.zoneId && zoneColor ? zoneColor(part.zoneId) : 'var(--clay-ink)';

	function onKeydown(event: KeyboardEvent, part: HeadworksPart): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			onpick?.(part, event.currentTarget as Element);
		}
	}
</script>

<g
	class="headworks"
	role="group"
	aria-label="The gear at the tap — timer, backflow preventer and valves"
>
	<!-- the manifold the valves sit on, and the wire that runs back to the timer -->
	{#if spine}
		<line
			class="spine"
			x1={f(spine.x1)}
			y1={f(spine.y)}
			x2={f(spine.x2)}
			y2={f(spine.y)}
			stroke="var(--clay-ink)"
			stroke-width="0.09"
			stroke-linecap="round"
		/>
	{/if}
	{#if timer && spine}
		<line
			class="wire"
			x1={f(timer.at[0])}
			y1={f(timer.at[1] + BOX / 2)}
			x2={f(spine.x1)}
			y2={f(spine.y + BOX / 2)}
			stroke="var(--clay-ink-soft)"
			stroke-width="0.05"
			stroke-dasharray="0.14 0.12"
		/>
	{/if}

	<!--
		A valve out in its own box hangs off the mainline rather than the header,
		so it is drawn reaching down to its own line from where the header ends:
		the run of buried main that goes out to it.
	-->
	{#if spine}
		{#each remote as valve (valve.id)}
			<path
				class="carried"
				d="M {f(spine.x2)} {f(spine.y)} V {f(valve.at[1])} H {f(valve.at[0])}"
				fill="none"
				stroke="var(--clay-ink-soft)"
				stroke-width="0.06"
				stroke-dasharray="0.22 0.14"
				stroke-linecap="round"
			/>
		{/each}
	{/if}

	<!-- each kit drops off the valve where its zone leaves the manifold -->
	{#each works.parts.filter((p) => p.kind === 'control-zone') as kit (kit.id)}
		<line
			class="drop"
			x1={f(kit.at[0])}
			y1={f(kit.at[1] - 1)}
			x2={f(kit.at[0])}
			y2={f(kit.at[1])}
			stroke={accent(kit)}
			stroke-width="0.07"
			stroke-linecap="round"
		/>
	{/each}

	{#snippet box(part: HeadworksPart, on: boolean, ringed: boolean)}
		{@const [cx, cy] = part.at}
		{#if ringed}
			<!--
				"This card's valve": a ring round the mark AND its word, so it reads
				on a black-and-white printer without leaning on color, and never
				crosses the word it is pointing at.
			-->
			<rect
				class="ring"
				x={f(cx - BOX / 2 - 0.16)}
				y={f(cy - BOX / 2 - 0.16)}
				width={f(BOX + 0.32)}
				height={f(BOX + 0.16 + 0.46)}
				rx="0.3"
				fill="none"
				stroke="var(--clay-ink)"
				stroke-width="0.06"
				stroke-dasharray="0.16 0.12"
			/>
		{/if}
		<rect
			class="box"
			x={f(cx - BOX / 2)}
			y={f(cy - BOX / 2)}
			width={BOX}
			height={BOX}
			rx="0.2"
			fill="var(--clay-surface-raised)"
			stroke={accent(part)}
			stroke-width={on || ringed ? 0.1 : 0.055}
		/>
		<text class="mark" x={f(cx)} y={f(cy)} text-anchor="middle" font-size={GLYPH}>
			{part.glyph}
		</text>
		{#each headworksWordLines(part.word) as line, i (i)}
			<text
				class="word"
				x={f(cx)}
				y={f(cy + BOX / 2 + WORD * (i + 1) + 0.03)}
				text-anchor="middle"
				font-size={WORD}>{line}</text
			>
		{/each}
	{/snippet}

	{#each works.parts as part (part.id)}
		{@const on = picked === part.id}
		{@const ringed =
			(part.kind === 'valve' && part.station === highlightStation) || ringedIds.includes(part.id)}
		{#if onpick}
			<!--
				A glyph opens its card on a real ask — a click, or Enter. Hover and
				focus only show the part's name, because a card that opens itself
				under the pointer steals the surface from the card already up.
			-->
			<g
				class="part live"
				class:on
				class:ringed
				role="button"
				tabindex="0"
				aria-label={part.label}
				aria-pressed={on}
				onclick={(event) => onpick(part, event.currentTarget as Element)}
				onkeydown={(event) => onKeydown(event, part)}
			>
				{#if tooltips}<title>{part.label}</title>{/if}
				{@render box(part, on, ringed)}
			</g>
		{:else}
			<g class="part" class:ringed>
				{@render box(part, on, ringed)}
			</g>
		{/if}
	{/each}
</g>

<style>
	.mark {
		font-family: var(--clay-font-body);
		fill: var(--clay-ink);
		dominant-baseline: central;
	}

	.word {
		font-family: var(--clay-font-body);
		font-weight: 700;
		fill: var(--clay-ink);
	}

	.live {
		cursor: pointer;
	}

	/*
	 * The browser's own focus ring is measured in user units inside a scaled
	 * SVG, so on this strip it paints a dinner plate over the yard. Turn it off
	 * for every focus, and draw the indicator on the box instead.
	 */
	.part:focus,
	.part:focus-visible {
		outline: none;
	}
	.part:focus-visible .box {
		stroke: var(--clay-primary);
		stroke-width: 0.18px;
	}

	/* Ink on white: the box outlines and the words are the whole drawing. */
	@media print {
		.box {
			fill: #fff !important;
			stroke: #000 !important;
		}
		.mark,
		.word {
			fill: #000;
		}
		.spine,
		.drop,
		.ring {
			stroke: #000;
		}
		.wire {
			stroke: #666;
		}
	}
</style>
