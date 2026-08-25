import { describe, expect, it } from 'vitest';
import { rectRing } from '#lib';
import { Planner } from './planner.svelte.ts';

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
