import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * What the page owes you before it owes you a plan.
 *
 * Soak's solve takes the better part of a second on a modest yard, and it used
 * to take it before anything reached the screen. These check the other order:
 * the ground and the whole of the chrome paint first, the busy chip says what
 * is happening, and the plan then arrives a layer at a time with the page
 * still answering the pointer the whole way through.
 */

/** The layers, as the plan draws them — each empty until its stage lands. */
const HEADS = '[data-testid="heads-layer"] > *';
const PIPES = '[data-testid="pipes-layer"] > *';
const WATER = '[data-testid="water-layer"]';
const BUSY = '[data-testid="busy-chip"]';

/**
 * Wait for the whole plan to be up: every layer down and the chip gone.
 *
 * The water layer is waited for FIRST, and that is load-bearing since
 * T-018-02. "No busy chip" is true before the page has painted one as well as
 * after it has taken it down, and now that the solving happens in a worker the
 * main thread is free enough to answer a query in that opening gap — so this
 * used to pass by accident, on a thread too busy to reply until the plan had
 * landed. The heatmap only exists once the water stage has, which is a finish
 * line that cannot be crossed early.
 */
async function settled(page: Page): Promise<void> {
	await expect(page.locator(WATER)).toHaveCount(1, { timeout: 60_000 });
	await expect(page.locator(BUSY)).toHaveCount(0, { timeout: 60_000 });
}

/**
 * The page exactly as it first paints, read in ONE turn of its own event loop.
 *
 * Read across a dozen Playwright round-trips instead, and the plan has landed
 * before the last one — which is the whole point of the change, and no way to
 * check it. So this waits in the page for the chip to appear, which is first
 * paint, and then reads everything without letting go of the thread.
 */
async function firstPaint(page: Page) {
	await page.goto('/', { waitUntil: 'commit' });
	return page.evaluate(async () => {
		const q = (selector: string): Element[] => [...document.querySelectorAll(selector)];
		const words = (selector: string): string[] =>
			q(selector).map((node) => node.textContent?.trim() ?? '');
		const giveUp = Date.now() + 30_000;
		while (!document.querySelector('[data-testid="busy-chip"]')) {
			if (Date.now() > giveUp) throw new Error('the page never painted its busy chip');
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
		// From here down, one turn: nothing can land in the middle of it.
		return {
			busy: document.querySelector('[data-testid="busy-chip"]')?.textContent?.trim() ?? '',
			plots: q('[aria-label="Plan of the yard"] .plot').length,
			tools: words('[aria-label="Plan tools"] button'),
			chips: words('[aria-label="What to show on the plan"] button'),
			// The import panel sits at the top of the same column and has a heading
			// of its own; the zone cards are what comes after it.
			zones: words('[aria-label="Zones"] h3').filter((word) => word !== 'Import a plan'),
			newZone: words('[aria-label="Zones"] button').includes('New zone'),
			heads: q('[data-testid="heads-layer"] > *').length,
			pipes: q('[data-testid="pipes-layer"] > *').length,
			water: q('[data-testid="water-layer"]').length
		};
	});
}

test('paints the ground and the chrome before it plans anything', async ({ page }) => {
	const first = await firstPaint(page);

	// The busy chip, in plain words, icon and word both.
	expect(first.busy).toContain('Planning the pipes…');
	expect(first.busy).toContain('⏳');

	// The ground: the yard's own plots are on the plan already.
	expect(first.plots).toBeGreaterThan(0);

	// The whole of the chrome: the tools, the layer chips, the zone list.
	expect(first.tools).toEqual(['Keep out', 'Move the tap']);
	expect(first.chips).toEqual(['Heads', 'Pipes', 'Water', 'Grow', 'Detail']);
	expect(first.zones).toEqual(['Front lawn', 'Back lawn', 'Fence bed', 'Trees']);
	expect(first.newZone).toBe(true);

	// And not one layer of the plan — no head, no pipe, no water.
	expect(first.heads).toBe(0);
	expect(first.pipes).toBe(0);
	expect(first.water).toBe(0);

	await settled(page);
});

test('fills the plan in: heads, then pipes, then the water', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(HEADS).first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator(PIPES).first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator(WATER)).toHaveCount(1, { timeout: 60_000 });
	await settled(page);
});

test('answers a layer chip while the plan is still going in', async ({ page }) => {
	await page.goto('/');
	// Mid-hydration: the heads are down, the water has not arrived yet.
	await expect(page.locator(HEADS).first()).toBeVisible({ timeout: 60_000 });
	expect(await page.locator(WATER).count()).toBe(0);

	// Click the chip and read the page back without ever letting go of the
	// thread: the plan hands itself on through a MessageChannel message, which
	// is a whole task away, so nothing below can be the next stage having
	// landed in the meantime. Whatever this sees, the chip did on its own.
	const answered = await page.evaluate(async () => {
		const chip = [...document.querySelectorAll('button')].find(
			(button) => button.textContent?.trim() === 'Heads'
		);
		if (!chip) throw new Error('no Heads chip on the page');
		chip.click();
		// Svelte settles its effects on the microtask queue; a task never runs.
		for (let i = 0; i < 8; i++) await Promise.resolve();
		const count = (selector: string): number => document.querySelectorAll(selector).length;
		return {
			pressed: chip.getAttribute('aria-pressed'),
			heads: count('[data-testid="heads-layer"] > *'),
			water: count('[data-testid="water-layer"]'),
			busy: count('[data-testid="busy-chip"]')
		};
	});

	expect(answered.pressed).toBe('false'); // the chip flipped
	expect(answered.heads).toBe(0); // and the plan answered it
	expect(answered.water).toBe(0); // all before the heatmap arrived
	expect(answered.busy).toBe(1); // with the plan still going in

	await page.getByRole('button', { name: 'Heads', exact: true }).click();
	await settled(page);
});

test('puts the chip back up for a re-lay, and keeps answering', async ({ page }) => {
	await page.goto('/');
	await settled(page);

	// A keep-out is a structural change: the pipe is laid again, same staged path.
	await page.getByRole('button', { name: /^Keep out/ }).click();
	await page.getByRole('button', { name: /^Back lawn/ }).click();
	await expect(page.locator(BUSY)).toBeVisible();
	// The plan already on screen stays on screen while the new one is laid.
	expect(await page.locator(PIPES).count()).toBeGreaterThan(0);

	const pipes = page.getByRole('button', { name: 'Pipes', exact: true });
	await pipes.click();
	await expect(pipes).toHaveAttribute('aria-pressed', 'false');
	await pipes.click();
	await settled(page);
});

/**
 * How long the page takes from asking for a plan to having the whole of one,
 * with the busy chip as the start and the end of the measurement.
 */
async function timeToPlan(page: Page, url: string): Promise<number> {
	await page.goto(url);
	await expect(page.locator(BUSY)).toBeVisible({ timeout: 60_000 });
	const started = Date.now();
	await settled(page);
	return Date.now() - started;
}

test('staging costs no perceptible time against laying it in one go', async ({ page }) => {
	// Five loads of a page that plans a whole yard on each one.
	test.setTimeout(180_000);

	// `?plan=one-shot` is the control: the same generator over the same yard
	// with the same seed, run straight through without handing the thread back.
	// Warm the page's code first so the comparison is about the plan and not
	// about the first parse of a JavaScript bundle.
	await timeToPlan(page, '/?plan=one-shot');

	const oneShot = Math.min(
		await timeToPlan(page, '/?plan=one-shot'),
		await timeToPlan(page, '/?plan=one-shot')
	);
	const staged = Math.min(await timeToPlan(page, '/'), await timeToPlan(page, '/'));

	// Written into the run's own report, so the numbers behind the verdict are
	// readable afterwards rather than only on a failure.
	test.info().annotations.push({
		type: 'time to plan',
		description: `staged ${staged} ms, one-shot ${oneShot} ms (${(staged / oneShot).toFixed(2)}x)`
	});

	// Generous by design: what is being ruled out is a REGRESSION anybody would
	// feel, not the handful of milliseconds a couple of dozen yields cost.
	expect(staged, `staged ${staged} ms vs one-shot ${oneShot} ms`).toBeLessThanOrEqual(
		oneShot * 1.15
	);
});
