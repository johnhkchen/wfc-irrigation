import { describe, expect, it } from 'vitest';
import { SUPPLY_STUB_NOTE, rectRing } from '#lib';
import { Planner, dripTroubleNote } from './planner.svelte.ts';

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

/** Wait for the queued solve — the rebuild runs a frame, then a tick, later. */
function laid(): Promise<void> {
	return new Promise((resolve) =>
		requestAnimationFrame(() => setTimeout(() => setTimeout(resolve, 0), 0))
	);
}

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
		await laid();
		planner.moveTap([0.6, 0.4]);
		await laid();

		const delta = planner.tapDelta;
		expect(delta).not.toBeNull();
		expect(delta!.movedM).toBeGreaterThan(20);
		expect(delta!.rows.map((r) => r.what)).toContain('wire');
		expect(delta!.sentence).toMatch(/^Moving the tap here /);
		// The far corner is a longer trench: more wire than it was.
		expect(delta!.rows.find((r) => r.what === 'wire')!.delta).toBeGreaterThan(0);

		planner.dismissTapDelta();
		expect(planner.tapDelta).toBeNull();
		expect(planner.tapNote).toBeNull();
	});

	it('keeps a move that cannot be routed, and says so on the zone it hurt', async () => {
		const planner = new Planner();
		await laid();
		// Wall the fence bed off, then move the tap to the far side of the wall.
		planner.addKeepOut(WALL);
		planner.moveTap([26, 10]);
		await laid();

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
		await laid();
		planner.openCard({ kind: 'part', id: 'timer', at: [1, 2] });

		planner.moveTap([0.6, 0.4]);
		await laid();
		expect(planner.card).toEqual({ kind: 'tap-delta' });
		expect(planner.tapDelta).not.toBeNull();

		planner.closeCard();
		expect(planner.card).toBeNull();
		expect(planner.tapBefore).toBeNull();
		expect(planner.tapDelta).toBeNull();
	});

	it('opening another card while the comparison is up puts the comparison away', async () => {
		const planner = new Planner();
		await laid();
		planner.moveTap([6, 3]);
		await laid();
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
