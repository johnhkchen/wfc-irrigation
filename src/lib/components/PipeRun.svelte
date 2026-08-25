<script lang="ts">
	/**
	 * One run of pipe, drawn as the material it is.
	 *
	 * Every line on every plan goes through here — the big plan, the station
	 * cards, the legend samples — so a class looks the same everywhere and there
	 * is one place to change how a material reads. What it draws comes from
	 * `linework.ts`: width from nominal OD, ink casing where the pipe is white,
	 * dashes where it is buried, ticks where it is tape.
	 *
	 * Zone color never comes near this component. Pipes wear the material;
	 * emitters, head wedges and run tags wear the zone.
	 */
	import { pipeCoreWidthM, pipeLinework, tapeTicks } from '#lib';
	import type { PipeClass, Vec2 } from '#lib';

	let {
		cls,
		d,
		from,
		to,
		label,
		muted = false,
		opacity
	}: {
		/** Which pipe this is — it decides everything about how it draws. */
		cls: PipeClass;
		/** Path data for the run. Given `from`/`to` instead, a straight segment. */
		d?: string;
		from?: Vec2;
		to?: Vec2;
		/** What the run is, as the parts list prints it — the hover readout. */
		label?: string;
		/** Draw it as somebody else's run: same linework, stepped back. */
		muted?: boolean;
		opacity?: number;
	} = $props();

	const line = $derived(pipeLinework(cls));

	const path = $derived(
		d ?? (from && to ? `M ${from[0]} ${from[1]} L ${to[0]} ${to[1]}` : undefined)
	);

	/** Tape shows its outlets; a tape run drawn as a bare path would not. */
	const ticks = $derived(
		line.tickSpacingM !== undefined && from && to ? tapeTicks(from, to, line.tickSpacingM) : []
	);
</script>

{#if path}
	<g
		class="run"
		class:muted
		class:pvc={line.material === 'pvc'}
		opacity={opacity ?? (muted ? 0.22 : 1)}
	>
		{#if label}<title>{label}</title>{/if}
		{#if line.casingStroke}
			<!-- white pipe: the ink casing first, the core inside it -->
			<path
				class="casing"
				d={path}
				fill="none"
				stroke={line.casingStroke}
				stroke-width={line.widthM}
				stroke-linecap={line.cap}
				stroke-linejoin="round"
				stroke-dasharray={line.dashArray}
			/>
			<path
				class="core"
				d={path}
				fill="none"
				stroke={line.stroke}
				stroke-width={pipeCoreWidthM(cls)}
				stroke-linecap={line.cap}
				stroke-linejoin="round"
				stroke-dasharray={line.dashArray}
			/>
		{:else}
			<path
				class="core"
				d={path}
				fill="none"
				stroke={line.stroke}
				stroke-width={line.widthM}
				stroke-linecap={line.cap}
				stroke-linejoin="round"
				stroke-dasharray={line.dashArray}
			/>
		{/if}
		{#each ticks as tick, i (i)}
			<line
				class="tick"
				x1={tick[0][0]}
				y1={tick[0][1]}
				x2={tick[1][0]}
				y2={tick[1][1]}
				stroke={line.stroke}
				stroke-width="0.022"
				stroke-linecap="butt"
			/>
		{/each}
	</g>
{/if}

<style>
	/*
	 * Ink on white. On paper the material has to survive without the screen's
	 * warm tints: the casing and the tape band go black, the white core stays
	 * white, and somebody else's run reads as gray rather than as faint black.
	 */
	@media print {
		.casing,
		.core,
		.tick {
			stroke: #000;
		}
		.pvc .core {
			stroke: #fff;
		}
		.muted {
			opacity: 1;
		}
		.muted .casing,
		.muted .core,
		.muted .tick {
			stroke: #999;
		}
	}
</style>
