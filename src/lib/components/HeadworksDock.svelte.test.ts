import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { Planner } from '../planner.svelte.ts';
import HeadworksDock from './HeadworksDock.svelte';

/** Wait for the queued solve — the assembly only exists once there are valves. */
function laid(): Promise<void> {
	return new Promise((resolve) =>
		requestAnimationFrame(() => setTimeout(() => setTimeout(resolve, 0), 0))
	);
}

async function docked(): Promise<Planner> {
	const planner = new Planner();
	await laid();
	render(HeadworksDock, { planner });
	return planner;
}

describe('the headworks, docked below the plan', () => {
	it('is shut to one line naming what is in it', async () => {
		const planner = await docked();
		expect(planner.headworksOpen).toBe(false);
		await expect.element(page.getByRole('heading', { name: 'The headworks' })).toBeInTheDocument();

		const toggle = page.getByRole('button', { name: /^Timer, backflow, .* — open$/ });
		await expect.element(toggle).toBeInTheDocument();
		await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
		// Nothing of the schematic is drawn while it is shut.
		await expect.element(page.getByRole('button', { name: /^Valve 1 —/ })).not.toBeInTheDocument();
	});

	it('opens on the ask and draws the whole strip', async () => {
		const planner = await docked();
		await page.getByRole('button', { name: /— open$/ }).click();

		expect(planner.headworksOpen).toBe(true);
		await expect.element(page.getByRole('button', { name: /^Valve 1 —/ })).toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: /^Backflow preventer —/ }))
			.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: /— close$/ }))
			.toHaveAttribute('aria-expanded', 'true');
	});

	it('says what a part is in the one shared card slot, as the parts list names it', async () => {
		const planner = await docked();
		await page.getByRole('button', { name: /— open$/ }).click();
		await page.getByRole('button', { name: /^Valve 1 —/ }).click();

		expect(planner.card).toMatchObject({ kind: 'part', id: 'valve-1' });
		const card = page.getByRole('dialog');
		await expect.element(card).toBeInTheDocument();
		await expect.element(page.getByText('valve solenoid')).toBeInTheDocument();
	});

	it('rings what a glyph on the plan pointed at, and says why', async () => {
		const planner = await docked();
		planner.showHeadworks(['valve-1'], 'Valve 1, ringed below — the one in that box.');

		await expect
			.element(page.getByText('Valve 1, ringed below — the one in that box.'))
			.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: /^Valve 1 —/ })).toBeInTheDocument();
	});
});
