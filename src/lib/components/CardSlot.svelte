<script lang="ts">
	/**
	 * The plan's one floating card.
	 *
	 * Everything the plan has to say at length — a part at the tap, a patch of
	 * planting, what moving the tap cost — comes through here, one at a time, so
	 * the yard is never buried under a stack of its own annotations. The planner
	 * owns which card that is (`Planner.card`); this owns where it lands and how
	 * it behaves while it is up.
	 *
	 * Where it lands: beside the thing it is about, on the side of it with room.
	 * The anchor is in plan meters, the board is the yard drawn to fit, so a
	 * percentage of the board is a percentage of the yard — no pixel measuring,
	 * and it stays right through a resize. Past the middle of the yard in either
	 * direction the card flips to the other side of its anchor, which is what
	 * keeps a card about the far corner on the paper.
	 *
	 * How it behaves: a dialog. It takes focus when it opens, Escape and a click
	 * outside put it away, Tab stays inside it, and closing hands focus back to
	 * the glyph that opened it.
	 */
	import type { Snippet } from 'svelte';
	import type { Vec2 } from '#lib';

	let {
		label,
		at = null,
		size,
		opener = null,
		onclose,
		children
	}: {
		/** What the card is, for a screen reader — "Ball valve", "What the move did". */
		label: string;
		/** What it is about, in plan meters. Null docks it in the corner. */
		at?: Vec2 | null;
		/** The yard's own size, meters — what the anchor is a fraction of. */
		size: Vec2;
		/** The glyph the card came from: a click on it toggles, never doubles. */
		opener?: Element | null;
		onclose: () => void;
		children: Snippet;
	} = $props();

	let el: HTMLDivElement | undefined = $state.raw();

	/** How far the card sits off the thing it points at, both axes. */
	const GAP = '0.7rem';

	const place = $derived.by(() => {
		if (!at) return null;
		const [w, h] = size;
		const x = (at[0] / w) * 100;
		const y = (at[1] / h) * 100;
		// Past the middle, the room is on the other side.
		const dx = at[0] > w / 2 ? `calc(-100% - ${GAP})` : GAP;
		const dy = at[1] > h / 2 ? `calc(-100% - ${GAP})` : GAP;
		return `left: ${x.toFixed(2)}%; top: ${y.toFixed(2)}%; transform: translate(${dx}, ${dy});`;
	});

	/** A card opens with focus in it — it is the thing that just happened. */
	$effect(() => {
		el?.focus();
	});

	/** Everything inside the card you could tab to, in tab order. */
	function focusables(): HTMLElement[] {
		if (!el) return [];
		const found = el.querySelectorAll<HTMLElement>(
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
		);
		return [...found];
	}

	/**
	 * Escape closes. Tab wraps rather than walking out into the plan behind —
	 * `aria-modal` says the rest of the page is not there, so it must not be
	 * reachable while the card is up.
	 */
	function onKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			onclose();
			return;
		}
		if (event.key !== 'Tab' || !el) return;
		const items = focusables();
		if (items.length === 0) {
			event.preventDefault();
			el.focus();
			return;
		}
		const first = items[0];
		const last = items[items.length - 1];
		const active = document.activeElement;
		if (event.shiftKey && (active === first || active === el)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && active === last) {
			event.preventDefault();
			first.focus();
		}
	}

	/**
	 * A press anywhere else puts the card away. The glyph that opened it is
	 * exempt: it is a toggle, and closing here first would only let its own
	 * click open the same card straight back up.
	 */
	function onOutside(event: PointerEvent): void {
		const target = event.target as Node | null;
		if (!el || !target) return;
		if (el.contains(target) || opener?.contains(target)) return;
		onclose();
	}
</script>

<svelte:window onpointerdown={onOutside} />

<div
	bind:this={el}
	class="slot clay-surface"
	class:docked={!place}
	style={place}
	role="dialog"
	aria-modal="true"
	aria-label={label}
	tabindex="-1"
	onkeydown={onKeydown}
>
	<div class="body">{@render children()}</div>
	<button class="clay-button clay-button--soft close" onclick={onclose}>Close</button>
</div>

<style>
	.slot {
		position: absolute;
		z-index: 2;
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		/*
		 * Width from the words, not from where the anchor happens to be. An
		 * absolutely positioned box shrinks to the room left of the container's
		 * far edge, so a card anchored at the right — which is exactly the card
		 * that flips back to the left — would otherwise be squeezed to a column
		 * of one word.
		 */
		width: max-content;
		max-width: min(24rem, calc(100% - 1.2rem));
		padding: 0.7rem 0.9rem;
	}

	/* Nothing on the plan to point at: the corner furthest from the toolbar. */
	.docked {
		right: 0.6rem;
		bottom: 0.6rem;
	}

	.slot:focus-visible {
		outline: 2px solid var(--clay-primary);
		outline-offset: 2px;
	}

	.body {
		min-width: 0;
	}

	.close {
		flex: none;
		margin-left: auto;
		padding: 0.3em 0.8em;
		font-size: 0.8rem;
	}
</style>
