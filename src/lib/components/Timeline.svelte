<script lang="ts">
	import { dayTicks } from '../heatmap.ts';
	import { Planner } from '../planner.svelte.ts';

	let { planner }: { planner: Planner } = $props();

	/** Top of the sparkline scale — room above a full bucket for a fresh soak. */
	const TOP_PCT = 120;

	const ticks = $derived(dayTicks(planner.frameCount, planner.series.stepHours));
	const lastFrame = $derived(Math.max(0, planner.frameCount - 1));

	/** Where a moment sits across the width of the scrubber, 0–100%. */
	const at = (frame: number): number => (lastFrame === 0 ? 0 : (frame / lastFrame) * 100);

	/** A moisture reading as a y in the sparkline box; 100 is the floor. */
	const y = (pct: number): number => 100 - (Math.max(0, Math.min(TOP_PCT, pct)) / TOP_PCT) * 100;

	const refillY = $derived(y(planner.refillPct));

	function points(curve: number[]): string {
		return curve
			.map((pct, i) => (Number.isFinite(pct) ? `${i},${y(pct).toFixed(2)}` : null))
			.filter((p) => p !== null)
			.join(' ');
	}

	let playing = $state(false);

	/** Six simulated hours every fifth of a second — a fortnight in ~11 s. */
	const STEP_MS = 200;

	$effect(() => {
		if (!playing) return;
		const timer = setInterval(() => planner.stepFrame(1), STEP_MS);
		return () => clearInterval(timer);
	});
</script>

<section class="clay-surface timeline" aria-label="The fortnight, morning by morning">
	<header>
		<button
			class="clay-button play"
			aria-pressed={playing}
			onclick={() => (playing = !playing)}
			disabled={planner.frameCount === 0}
		>
			{playing ? '❚❚ Pause' : '▶ Play'}
		</button>
		<button
			class="clay-button clay-button--soft step"
			aria-label="Back six hours"
			onclick={() => {
				playing = false;
				planner.stepFrame(-1);
			}}>◀</button
		>
		<button
			class="clay-button clay-button--soft step"
			aria-label="On six hours"
			onclick={() => {
				playing = false;
				planner.stepFrame(1);
			}}>▶</button
		>
		<p class="moment">{planner.moment}</p>
		{#if planner.heatmapMode !== 'moisture'}
			<button
				class="clay-button clay-button--soft show"
				onclick={() => (planner.heatmapMode = 'moisture')}
			>
				Watch it on the yard
			</button>
		{/if}
	</header>

	<div class="scrub">
		<input
			type="range"
			min="0"
			max={lastFrame}
			step="1"
			value={planner.frame}
			aria-label="Move through the fortnight"
			aria-valuetext={planner.moment}
			oninput={(event) => {
				playing = false;
				planner.setFrame(+event.currentTarget.value);
			}}
		/>
		<div class="ticks" aria-hidden="true">
			{#each ticks as tick (tick.frame)}
				<span class="tick" style="left: {at(tick.frame)}%">{tick.label}</span>
			{/each}
		</div>
	</div>

	<div class="chips" role="group" aria-label="What the lines mean">
		<span class="clay-chip key"><span aria-hidden="true">┄</span> time to water</span>
		<span class="clay-chip key"><span aria-hidden="true">▮</span> where you are</span>
	</div>

	{#each planner.zones as zone (zone.id)}
		{@const curve = planner.zoneCurves[zone.id] ?? []}
		{@const color = planner.zoneColor(zone.id)}
		<div class="zone">
			<span class="swatch" style="background: {color.hex}" aria-hidden="true"
				>{color.recycled ? '✻' : ''}</span
			>
			<span class="name">{zone.name}</span>
			{#if curve.length > 1}
				{@const now = curve[planner.frame]}
				<svg
					class="spark clay-well"
					viewBox="0 0 {curve.length - 1} 100"
					preserveAspectRatio="none"
					role="img"
					aria-label="{zone.name}: soil moisture over the fortnight, {Number.isFinite(now)
						? `${Math.round(now)}% of a full bucket ${planner.moment}`
						: 'nothing planted yet'}"
				>
					<line
						class="refill"
						x1="0"
						y1={refillY}
						x2={curve.length - 1}
						y2={refillY}
						vector-effect="non-scaling-stroke"
					/>
					<polyline
						points={points(curve)}
						fill="none"
						stroke={color.hex}
						stroke-width="2"
						stroke-linejoin="round"
						vector-effect="non-scaling-stroke"
					/>
					<line
						class="cursor"
						x1={planner.frame}
						y1="0"
						x2={planner.frame}
						y2="100"
						vector-effect="non-scaling-stroke"
					/>
				</svg>
				<span class="reading">
					{Number.isFinite(now) ? `${Math.round(now)}% full` : '—'}
				</span>
			{:else}
				<span class="muted">No plots yet — pick one on the plan.</span>
			{/if}
		</div>
	{/each}
</section>

<style>
	.timeline {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.9rem 1.1rem 1.1rem;
		color: var(--clay-ink);
	}

	header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.45rem;
	}
	.play {
		padding: 0.35em 1em;
		font-size: 0.85rem;
		min-width: 6rem;
	}
	.step {
		padding: 0.35em 0.8em;
		font-size: 0.85rem;
	}
	.show {
		padding: 0.35em 0.9em;
		font-size: 0.8rem;
	}
	.moment {
		flex: 1;
		margin: 0;
		font-family: var(--clay-font-display);
		font-size: 1.05rem;
		font-weight: 600;
	}

	.scrub {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
	}
	.scrub input[type='range'] {
		width: 100%;
		accent-color: var(--clay-primary);
	}
	.ticks {
		position: relative;
		height: 1rem;
	}
	.tick {
		position: absolute;
		transform: translateX(-50%);
		font-size: 0.65rem;
		font-weight: 500;
		color: var(--clay-ink-soft);
		white-space: nowrap;
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.key {
		display: inline-flex;
		align-items: center;
		gap: 0.35em;
		padding: 0.2em 0.7em;
		font-size: 0.75rem;
		font-weight: 500;
		color: var(--clay-ink-soft);
	}

	.zone {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.swatch {
		display: grid;
		place-items: center;
		width: 0.9rem;
		height: 0.9rem;
		border-radius: 0.3rem;
		font-size: 0.6rem;
		line-height: 1;
		color: #fff;
		box-shadow: var(--clay-shadow-raised);
	}
	.name {
		flex: 0 0 6.5rem;
		font-size: 0.82rem;
		font-weight: 700;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.spark {
		flex: 1;
		height: 2.4rem;
		min-width: 6rem;
		border-radius: var(--clay-radius-sm);
		padding: 0.15rem;
	}
	.refill {
		stroke: var(--clay-ink-soft);
		stroke-width: 1;
		stroke-dasharray: 4 4;
		opacity: 0.7;
	}
	.cursor {
		stroke: var(--clay-ink);
		stroke-width: 2;
		opacity: 0.55;
	}
	.reading {
		flex: 0 0 4.2rem;
		font-size: 0.78rem;
		font-weight: 700;
		text-align: right;
		color: var(--clay-ink-soft);
	}
	.muted {
		font-size: 0.8rem;
		color: var(--clay-ink-soft);
	}
</style>
