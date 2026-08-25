import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Vec2 } from '#lib';
import CardSlot from './CardSlot.svelte';

/** A yard 30 m by 20 m — big enough that the two halves are far apart. */
const SIZE: Vec2 = [30, 20];

const words = createRawSnippet(() => ({
	render: () => '<p>What this is about. <button>Read more</button></p>'
}));

function open(props: { at?: Vec2 | null; opener?: Element | null } = {}) {
	const onclose = vi.fn();
	render(CardSlot, {
		label: 'A part of the assembly',
		size: SIZE,
		onclose,
		children: words,
		...props
	});
	const slot = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].pop()!;
	return { slot, onclose };
}

describe('the plan’s one floating card', () => {
	it('is a dialog that takes focus when it opens', async () => {
		const { slot } = open({ at: [3, 4] });
		expect(slot.getAttribute('aria-modal')).toBe('true');
		expect(slot.getAttribute('aria-label')).toBe('A part of the assembly');
		await vi.waitFor(() => expect(document.activeElement).toBe(slot));
	});

	it('hangs beside its subject, down and to the right in the near corner', () => {
		const { slot } = open({ at: [3, 4] });
		const style = slot.getAttribute('style') ?? '';
		expect(style).toContain('left: 10%');
		expect(style).toContain('top: 20%');
		// Room on both sides of it: the card sits below-right of the glyph.
		expect(style).toContain('translate(0.7rem, 0.7rem)');
	});

	it('flips to the other side of its subject in the far corner', () => {
		const { slot } = open({ at: [27, 18] });
		const style = slot.getAttribute('style') ?? '';
		expect(style).toContain('translate(calc(-100% - 0.7rem), calc(-100% - 0.7rem))');
	});

	it('docks in the corner when there is nothing on the plan to point at', () => {
		const { slot } = open({ at: null });
		expect(slot.getAttribute('style')).toBeNull();
		expect(slot.className).toContain('docked');
	});

	it('closes on Escape', () => {
		const { slot, onclose } = open({ at: [3, 4] });
		slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(onclose).toHaveBeenCalledOnce();
	});

	it('closes on a press outside it, and stays put on a press inside', () => {
		const { slot, onclose } = open({ at: [3, 4] });
		slot.querySelector('button')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(onclose).not.toHaveBeenCalled();

		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(onclose).toHaveBeenCalledOnce();
	});

	/**
	 * The glyph is a toggle. If a press on it counted as "outside", the card
	 * would close here and the glyph's own click would open it straight back
	 * up — a card that can never be put away by the thing that opened it.
	 */
	it('leaves the press that lands on its own opener alone', () => {
		const opener = document.createElement('button');
		document.body.append(opener);
		const { onclose } = open({ at: [3, 4], opener });
		opener.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(onclose).not.toHaveBeenCalled();
		opener.remove();
	});

	it('keeps Tab inside itself', async () => {
		const { slot } = open({ at: [3, 4] });
		const read = slot.querySelector<HTMLElement>('button')!;
		const close = [...slot.querySelectorAll<HTMLElement>('button')].pop()!;

		close.focus();
		slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		await vi.waitFor(() => expect(document.activeElement).toBe(read));

		read.focus();
		slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
		await vi.waitFor(() => expect(document.activeElement).toBe(close));
	});
});
