import { describe, expect, it } from 'vitest';
import { SUPPLY_STUB_NOTE, rectRing } from '#lib';
import { Planner, dripTroubleNote } from './planner.svelte.ts';
import { STAGE_ORDER } from './hydrate.ts';

/**
 * A strip of never-dig ground straight down the yard just east of the fence
 * bed, from the north edge to the south one. The bed is then an island: the
 * yard's own west edge on one side, ground nobody may trench on the other.
 */
const WALL = rectRing(1.8, 0, 0.6, 20);

const bedOf = (planner: Planner) => planner.yard.plots.find((p) => p.id === 'fence-bed')!;

describe('the keep-out tool', () => {
	it('picks the tool up and puts it down again', () => {
		const planner = new Planner();
		expect(planner.tool).toBe('select');
		planner.toggleTool('keep-out');
		expect(planner.tool).toBe('keep-out');
		planner.toggleTool('keep-out');
		expect(planner.tool).toBe('select');
		planner.toggleTool('keep-out');
		planner.exitTool();
		expect(planner.tool).toBe('select');
	});

	it('flags a plot, and takes the flag off again', () => {
		const planner = new Planner();
		const before = planner.yard;
		planner.togglePlotKeepOut('back-lawn');
		expect(planner.yard).not.toBe(before); // the yard is swapped, never edited
		expect(planner.yard.plots.find((p) => p.id === 'back-lawn')!.keepOut).toBe(true);
		expect(before.plots.find((p) => p.id === 'back-lawn')!.keepOut).toBeUndefined();

		planner.togglePlotKeepOut('back-lawn');
		expect(planner.yard.plots.find((p) => p.id === 'back-lawn')).not.toHaveProperty('keepOut');
	});

	it('adds an area on open ground and takes it away again', () => {
		const planner = new Planner();
		planner.addKeepOut(WALL);
		expect(planner.yard.keepOuts).toEqual([WALL]);
		planner.removeKeepOut(0);
		expect(planner.yard).not.toHaveProperty('keepOuts');
	});

	it('ignores an area index that is not there', () => {
		const planner = new Planner();
		planner.addKeepOut(WALL);
		planner.removeKeepOut(3);
		expect(planner.yard.keepOuts).toHaveLength(1);
	});

	it('re-lays the pipe after every edit — the busy chip is the same one', () => {
		const planner = new Planner();
		planner.busy = false;
		planner.addKeepOut(WALL);
		expect(planner.busy).toBe(true);
	});
});

describe('what a keep-out costs', () => {
	it('says nothing while every watered plot can be reached', () => {
		expect(new Planner().blockedNotes).toEqual([]);
	});

	it('says which plot the keep-out cut off, and from where', () => {
		const planner = new Planner();
		planner.addKeepOut(WALL);
		expect(planner.blockedNotes).toEqual([
			"The fence bed can't be reached — the keep-out blocks every path from the tap."
		]);
	});

	it('says it differently when the plot itself is the keep-out', () => {
		const planner = new Planner();
		planner.togglePlotKeepOut('fence-bed');
		expect(planner.blockedNotes).toEqual([
			'The fence bed is marked no digging here — no pipe can be laid in it.'
		]);
	});

	it('takes the note back when the keep-out goes', () => {
		const planner = new Planner();
		planner.addKeepOut(WALL);
		expect(planner.blockedNotes).toHaveLength(1);
		planner.removeKeepOut(0);
		expect(planner.blockedNotes).toEqual([]);
	});

	it('stays quiet about ground no zone waters', () => {
		const planner = new Planner();
		// Nothing waters the fence bed any more, so nothing is owed to it.
		planner.zones = planner.zones.filter((zone) => zone.id !== 'z-bed');
		planner.addKeepOut(WALL);
		expect(planner.blockedNotes).toEqual([]);
		expect(bedOf(planner).id).toBe('fence-bed');
	});
});

/**
 * Wait for the staged solve to finish — every layer down and the chip gone.
 *
 * Since T-018-01 the solve is not one tick but a run of them: the page paints
 * ground first and each stage lands on its own turn of the event loop, so a
 * test that wants the finished plan asks the planner to say when it is done
 * rather than counting frames.
 */
function laid(planner: Planner): Promise<void> {
	return planner.whenSettled();
}

describe('paint before planning', () => {
	it('mounts with nothing solved — no head, no pipe, no plan at all', () => {
		// The whole of the first render happens off this state, so what is true
		// here is what the browser paints: the ground and the chrome, and the
		// busy chip over them. Nothing below has been through a solver.
		const planner = new Planner();
		expect(planner.stage).toBe('ground');
		expect(planner.busy).toBe(true);
		expect(planner.sprinklers).toEqual([]);
		expect(planner.dripNets).toEqual([]);
		expect(planner.laterals).toEqual([]);
		expect(planner.manifold.runs).toEqual([]);
		expect(planner.planStations).toEqual([]);
		// The ground itself IS there — this is a yard waiting to be plumbed,
		// not an empty page.
		expect(planner.yard.plots.length).toBeGreaterThan(0);
		expect(planner.zones.length).toBeGreaterThan(0);
	});

	it('fills the plan in stages, one layer at a time', async () => {
		const planner = new Planner();
		const seen: string[] = [];
		// Watch the stage march forward. Reading it on a timer rather than in an
		// effect keeps this about the planner and not about Svelte's scheduler,
		// and a gentle timer keeps the watcher from starving the thing it watches.
		const watch = setInterval(() => {
			if (seen[seen.length - 1] !== planner.stage) seen.push(planner.stage);
		}, 4);
		await laid(planner);
		clearInterval(watch);
		if (seen[seen.length - 1] !== planner.stage) seen.push(planner.stage);

		expect(seen[0]).toBe('ground');
		expect(seen[seen.length - 1]).toBe('settled');
		// Nothing arrives out of order, and nothing goes backwards.
		const order = seen.map((stage) => STAGE_ORDER.indexOf(stage as never));
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(seen).toContain('heads');
		expect(seen).toContain('pipes');
	});

	it('has the whole plan on it once it settles', async () => {
		const planner = new Planner();
		await laid(planner);
		expect(planner.sprinklers.length).toBeGreaterThan(0);
		expect(planner.dripNets.length).toBeGreaterThan(0);
		expect(planner.laterals.length).toBeGreaterThan(0);
		expect(planner.planStations.length).toBeGreaterThan(0);
		expect(planner.busy).toBe(false);
	});

	it('answers a layer chip while the pipe is still going in', async () => {
		const planner = new Planner();
		// Mid-hydration: the chip flips, and it flips now — no waiting on a solve.
		expect(planner.busy).toBe(true);
		planner.toggleLayer('heads');
		expect(planner.layers.heads).toBe(false);
		planner.toggleLayer('heads');
		expect(planner.layers.heads).toBe(true);
		planner.selectPlot('back-lawn');
		expect(planner.selectedPlotId).toBe('back-lawn');
		await laid(planner);
	});

	it('re-lays through the same staged path, with the chip back up', async () => {
		const planner = new Planner();
		await laid(planner);
		planner.reshuffle();
		expect(planner.busy).toBe(true);
		expect(planner.stage).toBe('settled'); // the old plan is still on screen
		await laid(planner);
		expect(planner.stage).toBe('settled');
		expect(planner.busy).toBe(false);
	});

	it('a change part-way through overtakes the run under way', async () => {
		const planner = new Planner();
		planner.reshuffle();
		planner.reshuffle();
		planner.reshuffle();
		await laid(planner);
		// One plan settles, and it is the one for the seed in hand.
		expect(planner.seed).toBe(4);
		expect(planner.busy).toBe(false);
		expect(planner.sprinklers.length).toBeGreaterThan(0);
	});
});

describe('moving the tap', () => {
	it('picks the tool up and puts it down again', () => {
		const planner = new Planner();
		planner.toggleTool('move-tap');
		expect(planner.tool).toBe('move-tap');
		planner.exitTool();
		expect(planner.tool).toBe('select');
	});

	it('pulls a spot near the house onto its wall, and puts the tool down', () => {
		const planner = new Planner();
		planner.toggleTool('move-tap');
		planner.moveTap([22.7, 9]);

		expect(planner.tool).toBe('select');
		expect(planner.yard.poc[0]).toBeCloseTo(22, 6);
		expect(planner.yard.poc[1]).toBeCloseTo(9, 6);
		expect(planner.tapNote).toBeNull();
	});

	it('takes open ground, and says what that spot still needs', () => {
		const planner = new Planner();
		planner.moveTap([6, 3]);
		expect(planner.yard.poc).toEqual([6, 3]);
		expect(planner.tapNote).toBe(SUPPLY_STUB_NOTE);
	});

	it('swaps the yard rather than editing it, and re-lays the pipe', () => {
		const planner = new Planner();
		const before = planner.yard;
		planner.busy = false;
		planner.moveTap([6, 3]);
		expect(planner.yard).not.toBe(before);
		expect(before.poc).toEqual([22.4, 6.8]);
		expect(planner.busy).toBe(true);
	});

	it('does nothing at all when the spot is where the tap already is', () => {
		const planner = new Planner();
		planner.moveTap([22.7, 9]); // onto the wall
		planner.dismissTapDelta();

		planner.toggleTool('move-tap');
		planner.moveTap([22.2, 9]); // the same point of the same wall
		expect(planner.tool).toBe('select');
		expect(planner.tapBefore).toBeNull();
	});

	it('says what the move cost once the pipe is laid, and puts the card away again', async () => {
		const planner = new Planner();
		await laid(planner);
		planner.moveTap([0.6, 0.4]);
		await laid(planner);

		const delta = planner.tapDelta;
		expect(delta).not.toBeNull();
		expect(delta!.movedM).toBeGreaterThan(20);
		expect(delta!.rows.map((r) => r.what)).toContain('wire');
		expect(delta!.sentence).toMatch(/^Moving the tap here /);
		// The north-west corner is where the fence bed is, so the bed stops
		// needing a box of its own out on the mainline (T-022-02) and the wire
		// that fed it comes back off the spool. The card says so either way; what
		// this pins is that it says a real number about the wire.
		expect(delta!.rows.find((r) => r.what === 'wire')!.delta).toBeLessThan(0);

		planner.dismissTapDelta();
		expect(planner.tapDelta).toBeNull();
		expect(planner.tapNote).toBeNull();
	});

	it('keeps a move that cannot be routed, and says so on the zone it hurt', async () => {
		const planner = new Planner();
		await laid(planner);
		// Wall the fence bed off, then move the tap to the far side of the wall.
		planner.addKeepOut(WALL);
		planner.moveTap([26, 10]);
		await laid(planner);

		expect(planner.yard.poc).toEqual([26, 10]); // the move stands
		expect(planner.zoneTroubles('z-bed')).toEqual([
			"The fence bed can't be reached — the keep-out blocks every path from the tap."
		]);
		expect(planner.zoneTroubles('z-front')).toEqual([]);
	});

	it('has nothing to say about a zone with no plots on it', () => {
		const planner = new Planner();
		planner.addZone();
		expect(planner.zoneTroubles(planner.zones[planner.zones.length - 1].id)).toEqual([]);
		expect(planner.zoneTroubles('no-such-zone')).toEqual([]);
	});
});

describe('why a drip zone came back empty', () => {
	it('measures the run when the far end is past what one line holds', () => {
		expect(dripTroubleNote('Fence bed', { kind: 'too-far', farthestM: 68.2, budgetM: 60 })).toBe(
			'The far end of the fence bed is about 68 m of pipe from the tap — further than the 60 m one drip run can hold. Move the tap back this way, or split the zone.'
		);
	});

	it('says the other two the same plain way', () => {
		expect(dripTroubleNote('Fence bed', { kind: 'unreachable' })).toBe(
			'No trench can get from the tap to the fence bed.'
		);
		expect(dripTroubleNote('Fence bed', { kind: 'source-blocked' })).toContain(
			'the ground right by the tap is marked no digging here'
		);
	});

	it('has nothing to say about a zone that asked for no water', () => {
		expect(dripTroubleNote('Fence bed', { kind: 'nothing-to-water' })).toBeNull();
	});

	it('points at Reshuffle when the zone should have solved and did not', () => {
		expect(dripTroubleNote('Fence bed', null)).toContain('try Reshuffle, or move the tap');
	});
});

describe('one card at a time', () => {
	/** A stand-in for the glyph that opened a card: something focus can land on. */
	function glyph(): HTMLButtonElement {
		const button = document.createElement('button');
		document.body.append(button);
		return button;
	}

	it('shows one card, and the next one puts the last away', () => {
		const planner = new Planner();
		expect(planner.card).toBeNull();
		expect(planner.cardOpen).toBe(false);

		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });
		expect(planner.card).toEqual({ kind: 'part', id: 'timer', at: [1, 2] });

		planner.openCard({ kind: 'patch', id: 7, at: [3, 4] });
		expect(planner.card).toEqual({ kind: 'patch', id: 7, at: [3, 4] });
		expect(planner.cardOpen).toBe(true);
	});

	it('clicking the same glyph again puts its card away', () => {
		const planner = new Planner();
		planner.toggleCard({ kind: 'part', id: 'timer', at: [1, 2] });
		planner.toggleCard({ kind: 'part', id: 'timer', at: [1, 2] });
		expect(planner.card).toBeNull();

		planner.toggleCard({ kind: 'part', id: 'timer', at: [1, 2] });
		planner.toggleCard({ kind: 'part', id: 'backflow', at: [2, 2] });
		expect(planner.card).toEqual({ kind: 'part', id: 'backflow', at: [2, 2] });
	});

	it('hands focus back to whatever opened the card', () => {
		const planner = new Planner();
		const opener = glyph();
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] }, opener);
		expect(planner.cardOpener).toBe(opener);

		opener.blur();
		planner.closeCard();
		expect(document.activeElement).toBe(opener);
		expect(planner.cardOpener).toBeNull();
		opener.remove();
	});

	it('does not go looking for an opener that has left the page', () => {
		const planner = new Planner();
		const opener = glyph();
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] }, opener);
		opener.remove();
		planner.closeCard(); // the glyph is gone; closing is still just closing
		expect(planner.card).toBeNull();
	});

	it('picks a patch through the same slot, and puts it away with the layer', () => {
		const planner = new Planner();
		planner.pickPatch({ id: 7, class: 'meadow', cells: 40, center: [3, 4] } as never);
		expect(planner.pickedPatchId).toBe(7);
		expect(planner.card).toEqual({ kind: 'patch', id: 7, at: [3, 4] });

		planner.toggleLayer('plants'); // on
		planner.toggleLayer('plants'); // and off again
		expect(planner.card).toBeNull();
		expect(planner.pickedPatchId).toBeNull();
	});

	it('closeCardOf leaves a card of another kind alone', () => {
		const planner = new Planner();
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });
		planner.closeCardOf('patch');
		expect(planner.card).toEqual({ kind: 'part', id: 'timer', at: [1, 2] });
	});

	it('a tap move takes the slot, and closing it is dismissing the comparison', async () => {
		const planner = new Planner();
		await laid(planner);
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });

		planner.moveTap([0.6, 0.4]);
		await laid(planner);
		expect(planner.card).toEqual({ kind: 'tap-delta' });
		expect(planner.tapDelta).not.toBeNull();

		planner.closeCard();
		expect(planner.card).toBeNull();
		expect(planner.tapBefore).toBeNull();
		expect(planner.tapDelta).toBeNull();
	});

	it('opening another card while the comparison is up puts the comparison away', async () => {
		const planner = new Planner();
		await laid(planner);
		planner.moveTap([6, 3]);
		await laid(planner);
		expect(planner.tapNote).toBe(SUPPLY_STUB_NOTE);

		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });
		expect(planner.tapDelta).toBeNull();
		expect(planner.tapNote).toBeNull();
	});
});

describe('the headworks dock', () => {
	it('starts shut, opens on the ask, and shuts again', () => {
		const planner = new Planner();
		expect(planner.headworksOpen).toBe(false);
		planner.toggleHeadworks();
		expect(planner.headworksOpen).toBe(true);
		planner.toggleHeadworks();
		expect(planner.headworksOpen).toBe(false);
	});

	it('opens on a glyph from the plan, and rings what that glyph stands for', () => {
		const planner = new Planner();
		planner.showHeadworks(['valve-1', 'valve-2'], 'Valves 1–2, ringed below.');
		expect(planner.headworksOpen).toBe(true);
		expect(planner.headworksRinged).toEqual(['valve-1', 'valve-2']);
		expect(planner.headworksNote).toBe('Valves 1–2, ringed below.');
	});

	it('takes the open card with it — the dock is the thing talking now', () => {
		const planner = new Planner();
		planner.openCard({ kind: 'patch', id: 7, at: [3, 4] });
		planner.showHeadworks(['timer'], 'The timer, ringed below.');
		expect(planner.card).toBeNull();
	});

	it('puts the part card and the ring away when it shuts', () => {
		const planner = new Planner();
		planner.showHeadworks(['timer'], 'The timer, ringed below.');
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });
		planner.toggleHeadworks();
		expect(planner.headworksOpen).toBe(false);
		expect(planner.card).toBeNull();
		expect(planner.headworksRinged).toEqual([]);
		expect(planner.headworksNote).toBeNull();
	});

	it('leaves a card of another kind alone when it shuts', () => {
		const planner = new Planner();
		planner.toggleHeadworks();
		planner.openCard({ kind: 'patch', id: 7, at: [3, 4] });
		planner.toggleHeadworks();
		expect(planner.card).toEqual({ kind: 'patch', id: 7, at: [3, 4] });
	});

	it('shuts when a different yard comes in', () => {
		const planner = new Planner();
		planner.showHeadworks(['valve-1'], 'Valve 1, ringed below.');
		planner.useDemoYard('madrona-yard');
		expect(planner.headworksOpen).toBe(false);
		expect(planner.headworksRinged).toEqual([]);
	});
});
