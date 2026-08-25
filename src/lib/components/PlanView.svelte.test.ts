import { page, userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { Planner } from '../planner.svelte.ts';
import PlanView from './PlanView.svelte';

/**
 * A planner with the pipe and head layers off. Nothing is being tested about
 * the hardware here, and a lateral drawn down the fence bed would sit between
 * the pointer and the plot the test means to click.
 */
function bareBoard(): Planner {
	const planner = new Planner();
	planner.layers.heads = false;
	planner.layers.drip = false;
	return planner;
}

describe('the keep-out tool on the plan', () => {
	it('marks a plot, hatches it, and says what it cost', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		await page.getByRole('button', { name: 'Fence bed — mark as no digging here' }).click();

		expect(planner.yard.plots.find((p) => p.id === 'fence-bed')?.keepOut).toBe(true);
		await expect.element(page.getByText('no digging here').first()).toBeInTheDocument();
		await expect
			.element(
				page.getByText('The fence bed is marked no digging here — no pipe can be laid in it.')
			)
			.toBeInTheDocument();
	});

	it('lets the same plot go again, and takes the hatch with it', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		await page.getByRole('button', { name: 'Fence bed — mark as no digging here' }).click();
		await page.getByRole('button', { name: 'Fence bed — let this ground be dug again' }).click();

		expect(planner.yard.plots.find((p) => p.id === 'fence-bed')).not.toHaveProperty('keepOut');
		await expect.element(page.getByText('no digging here')).not.toBeInTheDocument();
	});

	it('leaves plots alone while no tool is in hand', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: 'Fence bed — pick this plot' }).click();
		expect(planner.selectedPlotId).toBe('fence-bed');
		expect(planner.yard.plots.find((p) => p.id === 'fence-bed')).not.toHaveProperty('keepOut');
	});

	it('draws a box on open ground with the pointer', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		const ground = page.getByRole('button', { name: /^Open ground/ });
		await userEvent.dragAndDrop(ground, ground, {
			sourcePosition: { x: 24, y: 20 },
			targetPosition: { x: 96, y: 74 }
		});

		expect(planner.yard.keepOuts).toHaveLength(1);
		const [ring] = planner.yard.keepOuts!;
		// Whatever the board's pixel size, the box came out where it was dragged:
		// north-west of the yard, and a real piece of ground rather than a click.
		expect(Math.min(...ring.map((p) => p[0]))).toBeGreaterThan(0);
		expect(Math.max(...ring.map((p) => p[0]))).toBeLessThan(planner.yard.size[0] / 2);
		expect(Math.max(...ring.map((p) => p[1]))).toBeLessThan(planner.yard.size[1] / 2);
	});

	it('draws a box across a plot rather than marking the plot', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		const lawn = page.getByRole('button', { name: /^Back lawn/ });
		await userEvent.dragAndDrop(lawn, lawn, {
			sourcePosition: { x: 6, y: 4 },
			targetPosition: { x: 60, y: 16 }
		});

		expect(planner.yard.keepOuts).toHaveLength(1);
		expect(planner.yard.plots.find((p) => p.id === 'back-lawn')).not.toHaveProperty('keepOut');
	});

	it('drops the tool on Escape', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		expect(planner.tool).toBe('keep-out');
		await userEvent.keyboard('{Escape}');
		expect(planner.tool).toBe('select');
	});

	it('marks open ground from the keyboard, and unmarks it the same way', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Keep out/ }).click();
		// Focused rather than clicked: this is the keyboard path, and the middle
		// of the board is where the gear at the tap is drawn.
		(page.getByRole('button', { name: /^Open ground/ }).element() as SVGElement).focus();
		await userEvent.keyboard('{Enter}');

		expect(planner.yard.keepOuts).toHaveLength(1);
		(
			page
				.getByRole('button', {
					name: 'Marked no digging here — press to let this ground be dug again'
				})
				.element() as SVGElement
		).focus();
		await userEvent.keyboard('{Enter}');
		expect(planner.yard).not.toHaveProperty('keepOuts');
	});
});

describe('moving the tap on the plan', () => {
	it('offers the move on the tap itself, and puts the tool in hand', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page
			.getByRole('button', { name: /^Move the tap/ })
			.first()
			.click();
		expect(planner.tool).toBe('move-tap');
		await expect.element(page.getByText('Click where the tap should go.')).toBeInTheDocument();
	});

	it('puts the tap on a wall when a building is picked, and prices the move', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page
			.getByRole('button', { name: /^Move the tap/ })
			.first()
			.click();
		await page.getByRole('button', { name: 'House — put the tap on this wall' }).click();

		expect(planner.tool).toBe('select');
		// The click lands in the middle of the house, so the tap goes onto the
		// nearest wall of it — the north one, at y = 6.5.
		expect(planner.yard.poc[1]).toBeCloseTo(6.5, 6);
		await expect.element(page.getByText(/^Moving the tap here /)).toBeInTheDocument();

		await page.getByRole('button', { name: 'Close' }).click();
		expect(planner.tapDelta).toBeNull();
	});

	it('says what open ground still needs when the tap goes there', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });

		await page
			.getByRole('button', { name: /^Move the tap/ })
			.first()
			.click();
		await page
			.getByRole('button', { name: 'Front lawn (west) — put the tap here, on open ground' })
			.click();

		expect(planner.tapNote).not.toBeNull();
		await expect
			.element(page.getByText('That spot is open ground, not a wall', { exact: false }))
			.toBeInTheDocument();
	});

	it('escape puts the tool down without moving anything', async () => {
		const planner = bareBoard();
		render(PlanView, { planner });
		const wasAt = planner.yard.poc;

		await page
			.getByRole('button', { name: /^Move the tap/ })
			.first()
			.click();
		await userEvent.keyboard('{Escape}');

		expect(planner.tool).toBe('select');
		expect(planner.yard.poc).toBe(wasAt);
	});
});

/** Wait for the queued solve — the gear only exists once there are valves. */
function laid(): Promise<void> {
	return new Promise((resolve) =>
		requestAnimationFrame(() => setTimeout(() => setTimeout(resolve, 0), 0))
	);
}

describe('the gear left standing on the plan', () => {
	it('keeps the timer and the valve boxes, and nothing else of the assembly', async () => {
		const planner = bareBoard();
		await laid();
		render(PlanView, { planner });

		await expect
			.element(page.getByRole('button', { name: /^Timer — on the wall by the tap/ }))
			.toBeInTheDocument();
		await expect.element(page.getByText('Timer').first()).toBeInTheDocument();
		// The schematic itself is in the dock now: no card for a part opens here.
		await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	});

	it('follows the timer down to the dock, ringing the timer there', async () => {
		const planner = bareBoard();
		await laid();
		render(PlanView, { planner });

		await page.getByRole('button', { name: /^Timer — on the wall by the tap/ }).click();
		expect(planner.headworksOpen).toBe(true);
		expect(planner.headworksRinged).toEqual(['timer']);
		expect(planner.headworksNote).not.toBeNull();
	});

	it('follows a valve box down to the valves that live in it', async () => {
		const planner = bareBoard();
		await laid();
		render(PlanView, { planner });

		const box = page.getByRole('button', { name: /valve box|^Valves? /i }).first();
		await box.click();
		expect(planner.headworksOpen).toBe(true);
		expect(planner.headworksRinged.length).toBeGreaterThan(0);
		for (const id of planner.headworksRinged) expect(id).toMatch(/^valve-\d+$/);
	});

	it('opens the gear from the keyboard too', async () => {
		const planner = bareBoard();
		await laid();
		render(PlanView, { planner });

		const timer = page.getByRole('button', { name: /^Timer — on the wall by the tap/ });
		(timer.element() as SVGElement).focus();
		await userEvent.keyboard('{Enter}');
		expect(planner.headworksOpen).toBe(true);
		expect(planner.headworksRinged).toEqual(['timer']);
	});
});
