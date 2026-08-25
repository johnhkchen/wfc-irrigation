import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { Planner } from '../planner.svelte.ts';
import ProfileDock from './ProfileDock.svelte';

/**
 * Wait for the queued solve — the tree only exists once a plan has been laid.
 *
 * Watches `busy` rather than counting frames: the planner is free to lay the
 * yard in as many stages as it likes, and this waits for the end of it either
 * way.
 */
function laid(planner: Planner): Promise<void> {
	return new Promise((resolve, reject) => {
		const giveUp = Date.now() + 60_000;
		const tick = (): void => {
			if (!planner.busy) resolve();
			else if (Date.now() > giveUp) reject(new Error('the plan never landed'));
			else setTimeout(tick, 0);
		};
		setTimeout(tick, 0);
	});
}

async function docked(profiling: boolean): Promise<Planner> {
	const planner = new Planner({ profiling });
	await laid(planner);
	render(ProfileDock, { planner });
	return planner;
}

describe('where the time went, docked below the headworks', () => {
	it('is not there at all unless the page was asked to time itself', async () => {
		const planner = await docked(false);
		expect(planner.profile).toBe(null);
		await expect
			.element(page.getByRole('heading', { name: 'Where the time went' }))
			.not.toBeInTheDocument();
	});

	it('leads with the longest path and what the run came to', async () => {
		const planner = await docked(true);

		expect(planner.profile, 'the recompute was measured').not.toBe(null);
		await expect
			.element(page.getByRole('heading', { name: 'Where the time went' }))
			.toBeInTheDocument();
		// Icon and word both, never the mark alone.
		await expect.element(page.getByText(/^⏱ .* ms in all$/)).toBeInTheDocument();
		await expect.element(page.getByText(/^longest: .+ ms/)).toBeInTheDocument();
	});

	it('keeps the stages shut until asked, then shows the whole tree', async () => {
		const planner = await docked(true);
		expect(planner.profileOpen).toBe(false);

		const toggle = page.getByRole('button', { name: 'Show every stage' });
		await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
		await expect.element(page.getByRole('table')).not.toBeInTheDocument();

		await toggle.click();
		expect(planner.profileOpen).toBe(true);
		await expect.element(page.getByRole('table')).toBeInTheDocument();
		await expect.element(page.getByRole('rowheader', { name: /everything/ })).toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Hide the stages' }))
			.toHaveAttribute('aria-expanded', 'true');
	});

	it('marks the longest path in the tree with a word, not just an arrow', async () => {
		await docked(true);
		await page.getByRole('button', { name: 'Show every stage' }).click();
		await expect.element(page.getByText('longest').first()).toBeInTheDocument();
	});

	it('reaches the toggle from the keyboard', async () => {
		const planner = await docked(true);
		const toggle = page.getByRole('button', { name: 'Show every stage' });
		const el = (await toggle.element()) as HTMLButtonElement;
		el.focus();
		expect(document.activeElement).toBe(el);
		el.click();
		expect(planner.profileOpen).toBe(true);
	});
});
