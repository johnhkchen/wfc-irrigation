<script lang="ts">
	/**
	 * One valve, on one card you can carry into the yard: where it waters, what
	 * it draws, how long it runs, and how much wire it takes to reach it.
	 *
	 * The numbers come from the modules that own them — `program.ts` for the
	 * minutes (a zone's minutes shared out between its stations by flow) and
	 * `electrical.ts` for the valve position and the wire — so a card never
	 * disagrees with the timer or the trench. The one thing worked out here is
	 * the locator phrase, which exists only for reading aloud.
	 */
	import { inSentence } from '#lib';
	import type { Vec2 } from '#lib';
	import type { Station } from '../irrigation/stations.ts';
	import { Planner } from '../planner.svelte.ts';
	import HeadworksStrip from './HeadworksStrip.svelte';
	import StationMiniPlan from './StationMiniPlan.svelte';

	let {
		planner,
		station,
		number
	}: {
		planner: Planner;
		station: Station;
		/** Which slot on the timer this is — station 1 is valve 1. */
		number: number;
	} = $props();

	/**
	 * Where in the yard a station sits, said the way you would say it standing
	 * at the tap. The yard box splits 3×3; y grows down, so north is the top of
	 * the screen.
	 */
	const LOCATOR: readonly (readonly string[])[] = [
		['north-west corner', 'north side', 'north-east corner'],
		['west half', 'middle', 'east half'],
		['south-west corner', 'south side', 'south-east corner']
	] as const;

	const zone = $derived(planner.zones.find((z) => z.id === station.zoneId));
	const color = $derived(planner.zoneColor(station.zoneId));

	/** Every point this valve waters — heads, or the centers of its pipe cells. */
	const points: Vec2[] = $derived.by(() => {
		if (station.headIds) {
			const wanted = new Set(station.headIds);
			return planner.sprinklers
				.filter((l) => l.zoneId === station.zoneId)
				.flatMap((l) => l.heads.filter((h) => wanted.has(h.id)).map((h) => h.at));
		}
		const net = planner.dripNets.find((n) => n.zoneId === station.zoneId);
		if (!net) return [];
		const { origin, cellM } = net.grid;
		return (station.emitterCells ?? []).map((c): Vec2 => [
			origin[0] + (c.col + 0.5) * cellM,
			origin[1] + (c.row + 0.5) * cellM
		]);
	});

	const centroid: Vec2 | null = $derived.by(() => {
		if (points.length === 0) return null;
		let x = 0;
		let y = 0;
		for (const [px, py] of points) {
			x += px;
			y += py;
		}
		return [x / points.length, y / points.length];
	});

	/** How many valves this zone is split across — one valve needs no locator. */
	const siblings = $derived(planner.stations.filter((s) => s.zoneId === station.zoneId).length);

	const locator = $derived.by(() => {
		if (siblings < 2 || !centroid) return '';
		const [w, h] = planner.yard.size;
		const third = (v: number, span: number): number =>
			Math.max(0, Math.min(2, Math.floor((v / span) * 3)));
		return LOCATOR[third(centroid[1], h)][third(centroid[0], w)];
	});

	const where = $derived(
		[zone ? inSentence(zone.name) : 'this zone', locator].filter(Boolean).join(', ')
	);

	/** The cycles the timer gives this valve — several when the ground needs to soak. */
	const cycles = $derived(planner.program.entries.filter((e) => e.stationId === station.id));

	/**
	 * Valve-open minutes. The program has them; if for any reason it does not,
	 * fall back to the same arithmetic it uses — the zone's minutes shared out
	 * by this station's share of the zone's flow, never less than one.
	 */
	const minutes = $derived.by(() => {
		const packed = cycles.reduce((sum, e) => sum + e.minutes, 0);
		if (packed > 0) return packed;
		const zoneFlow = planner.stations
			.filter((s) => s.zoneId === station.zoneId)
			.reduce((sum, s) => sum + s.flowLpm, 0);
		const share = zoneFlow > 0 ? station.flowLpm / zoneFlow : 1 / Math.max(1, siblings);
		return Math.max(1, Math.round((zone?.regimen.minutes ?? 0) * share));
	});

	const wireM = $derived.by(() => {
		const run = planner.electrical.wireRuns.find((r) => r.stationId === station.id);
		if (run) return Math.ceil(run.lengthM);
		if (!centroid) return 0;
		const [px, py] = planner.yard.poc;
		return Math.ceil(Math.hypot(centroid[0] - px, centroid[1] - py) + 2);
	});

	/** Whole liters read fine for a lawn; a drip valve draws less than one. */
	const flow = $derived(
		station.flowLpm >= 10 ? String(Math.round(station.flowLpm)) : station.flowLpm.toFixed(1)
	);

	/**
	 * What is actually on this valve, in things you can count: heads for a
	 * sprinkler station, drippers for a drip one. A drip station carries every
	 * pipe cell it feeds, and only some of those cells host a dripper. A bed is
	 * watered by dripline threaded through it, so say that — "3 drippers on the
	 * pipe" is true of a bed and tells you nothing about what you are looking at.
	 */
	const carries = $derived.by(() => {
		if (station.headIds) {
			const n = station.headIds.length;
			return `${n} ${n === 1 ? 'sprinkler' : 'sprinklers'}`;
		}
		const net = planner.dripNets.find((n) => n.zoneId === station.zoneId);
		const emitters = new Set(
			(net?.cells ?? []).filter((c) => c.emitter).map((c) => `${c.col}:${c.row}`)
		);
		const n = (station.emitterCells ?? []).filter((c) => emitters.has(`${c.col}:${c.row}`)).length;
		const plots = (zone?.plotIds ?? [])
			.map((id) => planner.yard.plots.find((p) => p.id === id))
			.filter((p) => p !== undefined);
		if (n > 0 && plots.length > 0 && plots.every((p) => p.kind === 'bed')) {
			const where = plots.length === 1 ? 'the bed' : 'the beds';
			return `dripline through ${where}, ${n} ${n === 1 ? 'dripper' : 'drippers'}`;
		}
		return `${n} ${n === 1 ? 'dripper' : 'drippers'} on the pipe`;
	});
</script>

<article class="clay-surface card">
	{#if planner.headworks.parts.length > 0}
		<div class="strip-wrap clay-well">
			<svg
				class="strip"
				viewBox="0 0 {planner.headworks.size[0]} {planner.headworks.size[1]}"
				role="img"
				aria-label="The gear at the tap — this card’s valve is the ringed one"
			>
				<HeadworksStrip
					works={planner.headworks}
					highlightStation={number}
					zoneColor={(zoneId) => planner.zoneColor(zoneId).hex}
				/>
			</svg>
		</div>
	{/if}

	<div class="mini-wrap clay-well">
		<StationMiniPlan {planner} {station} />
	</div>

	<div class="words">
		<h3>
			<span class="swatch" style="background: {color.hex}" aria-hidden="true"
				>{color.recycled ? '✻' : ''}</span
			>
			Station {number} — {where}
		</h3>

		<p class="summary">Draws {flow} Lpm for {minutes} {minutes === 1 ? 'minute' : 'minutes'}.</p>

		{#if cycles.length > 1}
			<p class="note">
				Waters in {cycles.length} short goes with a rest between, so it soaks in instead of running off.
			</p>
		{/if}

		<ul class="callouts">
			<li class="clay-chip">
				<span aria-hidden="true">⏻</span> Valve {number} · about {wireM} m of wire from the tap
			</li>
			<li class="clay-chip">
				<span aria-hidden="true">◈</span>
				{carries}
			</li>
		</ul>
	</div>
</article>

<style>
	.card {
		display: grid;
		grid-template-columns: minmax(9rem, 15rem) minmax(0, 1fr);
		gap: 1rem;
		padding: 1rem 1.1rem;
		color: var(--clay-ink);
	}

	.mini-wrap {
		padding: 0.45rem;
		border-radius: var(--clay-radius-sm);
	}

	/*
	 * The same assembly the plan draws, across the top of every page — an
	 * installer standing at the manifold with one card in hand can see which
	 * valve is theirs. Full card width, because the words under the glyphs have
	 * to survive a printer.
	 */
	.strip-wrap {
		grid-column: 1 / -1;
		padding: 0.5rem 0.6rem;
		border-radius: var(--clay-radius-sm);
	}

	.strip {
		display: block;
		width: 100%;
		height: auto;
		/* Tall enough for the words to survive a printer, short enough that the
		   card is still about this one valve. */
		max-height: 10rem;
	}

	.words {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	h3 {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0;
		font-size: 1.1rem;
	}

	.swatch {
		display: grid;
		place-items: center;
		width: 1.1rem;
		height: 1.1rem;
		flex: 0 0 auto;
		border-radius: 0.35rem;
		font-size: 0.7rem;
		line-height: 1;
		color: #fff;
		box-shadow: var(--clay-shadow-raised);
	}

	.summary {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 700;
	}

	.note {
		margin: 0;
		font-size: 0.85rem;
		color: var(--clay-ink-soft);
	}

	.callouts {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin: 0.1rem 0 0;
		padding: 0;
		list-style: none;
	}

	.callouts li {
		display: inline-flex;
		align-items: center;
		gap: 0.35em;
		padding: 0.3em 0.75em;
		font-size: 0.82rem;
	}

	@media (max-width: 40rem) {
		.card {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	/*
	 * On paper: one card per page, ink on white, no clay. Everything a screen
	 * uses to say "this is a raised object" — the shadow, the warm tint, the
	 * round corner — is noise once it is printed.
	 */
	@media print {
		.card {
			break-after: page;
			page-break-after: always;
			break-inside: avoid;
			grid-template-columns: minmax(0, 1fr);
			gap: 0.8rem;
			border: 1px solid #000;
			border-radius: 0;
			background: #fff;
			box-shadow: none;
			color: #000;
			padding: 1rem;
		}
		.mini-wrap,
		.strip-wrap {
			padding: 0;
			border-radius: 0;
			background: #fff;
			box-shadow: none;
		}
		.swatch {
			border: 1px solid #000;
			border-radius: 0;
			background: #fff !important;
			color: #000;
			box-shadow: none;
		}
		.note,
		.summary,
		h3 {
			color: #000;
		}
		.callouts li {
			border: 1px solid #000;
			border-radius: 0;
			background: #fff;
			box-shadow: none;
			color: #000;
		}
	}
</style>
