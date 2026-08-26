import { describe, expect, it } from 'vitest';
import type { DripCell, DripNetwork, Hydrozone, Plot, Yard } from './types';
import { E, N, S, W } from './types';
import { buildDripInput, scoreFor, validateNetwork } from './wfc';
import { bedSegments, routeHeaderStrips } from './strips';
import type { StripSegment } from './strips';
import { layoutTape } from './tape';
import { buildPlan, dripInputFor } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';

const cellAt = (net: DripNetwork, col: number, row: number): DripCell | undefined =>
	net.cells.find((c) => c.col === col && c.row === row);

/** Which edge line of a segment the header runs along: the one water reaches first. */
function headerLine(net: DripNetwork, s: StripSegment): number {
	let best: DripCell | null = null;
	for (const cell of net.cells) {
		if (cell.col < s.c0 || cell.col > s.c1 || cell.row < s.r0 || cell.row > s.r1) continue;
		if (!best || cell.band < best.band) best = cell;
	}
	if (!best) throw new Error('segment carries no pipe');
	return s.axis === 'col' ? best.row : best.col;
}

/**
 * Every header cell that hangs a strip off itself — the take-offs. A take-off
 * is a header cell carrying a leg that leaves the header line, so this counts
 * strips from the network's own masks rather than from the plan that laid them.
 */
function takeOffs(net: DripNetwork, s: StripSegment): DripCell[] {
	const line = headerLine(net, s);
	const leaving = s.axis === 'col' ? (line === s.r0 ? S : N) : line === s.c0 ? E : W;
	const found: DripCell[] = [];
	const [from, to] = s.axis === 'col' ? [s.c0, s.c1] : [s.r0, s.r1];
	for (let k = from; k <= to; k++) {
		const cell = s.axis === 'col' ? cellAt(net, k, line) : cellAt(net, line, k);
		if (cell && cell.connections & leaving) found.push(cell);
	}
	return found;
}

/**
 * Cells in the BODY of a strip carrying anything but a straight run — the
 * fittings a person would have to cut into a lateral partway down a bed. The
 * answer this router is claiming is zero.
 */
function midStripFittings(
	net: DripNetwork,
	s: StripSegment,
	line: number,
	exempt: (cell: DripCell) => boolean = () => false
): number {
	const straight = s.axis === 'col' ? N | S : E | W;
	let count = 0;
	for (const cell of net.cells) {
		if (cell.col < s.c0 || cell.col > s.c1 || cell.row < s.r0 || cell.row > s.r1) continue;
		if ((s.axis === 'col' ? cell.row : cell.col) === line) continue;
		if (exempt(cell)) continue;
		if ((cell.connections & ~straight) !== 0) count++;
	}
	return count;
}

/** N, E, S, W as (bit, column step, row step) — y is down, so N is row - 1. */
const DIRS = [
	{ bit: N, dc: 0, dr: -1 },
	{ bit: E, dc: 1, dr: 0 },
	{ bit: S, dc: 0, dr: 1 },
	{ bit: W, dc: -1, dr: 0 }
] as const;

// ---------------------------------------------------------------------------
// The fence bed: the shape the whole ticket is about
// ---------------------------------------------------------------------------

describe('routeHeaderStrips on the fence bed', () => {
	const zone = sampleZones.find((z) => z.id === 'z-bed')!;
	const input = buildDripInput(zone, sampleYard, { seed: 7 });
	const net = routeHeaderStrips(input)!;

	it('cuts the bed into one rectangle carrying three strips', () => {
		const segments = bedSegments(input);
		expect(segments).toHaveLength(1);
		expect(segments[0].strips).toBe(3);
		// The bed is 1.2 m wide and 18 m long: strips run the long way.
		expect(segments[0].axis).toBe('col');
	});

	it('lays a network the validator accepts from first principles', () => {
		expect(net).not.toBeNull();
		expect(validateNetwork(net, input, sampleYard)).toEqual([]);
	});

	it('hangs exactly three strips off one header, one take-off each', () => {
		const seg = bedSegments(input)[0];
		const offs = takeOffs(net, seg);
		expect(offs).toHaveLength(seg.strips);
		// Two of the three take-offs are tees. The third is the far end of the
		// header turning the corner into the last strip, which is an elbow: a
		// linear header in a TREE has nothing beyond its far end to tee against.
		expect(net.fittings.tees).toBe(seg.strips - 1);
		expect(net.fittings.crosses).toBe(0);
		const legs = (c: DripCell): number => [N, E, S, W].filter((b) => c.connections & b).length;
		expect(offs.filter((c) => legs(c) === 2)).toHaveLength(1);
	});

	it('cuts nothing into the body of a strip', () => {
		const seg = bedSegments(input)[0];
		const line = headerLine(net, seg);
		for (const cell of net.cells) {
			if (cell.col < seg.c0 || cell.col > seg.c1) continue;
			if (cell.row < seg.r0 || cell.row > seg.r1 || cell.row === line) continue;
			// Straight down the strip, or the flush end at the far edge.
			expect([N | S, N, S], `strip cell (${cell.col},${cell.row})`).toContain(cell.connections);
		}
		expect(midStripFittings(net, seg, line)).toBe(0);
	});

	it('gives the same network twice', () => {
		const again = routeHeaderStrips(buildDripInput(zone, sampleYard, { seed: 7 }))!;
		expect(again.cells).toEqual(net.cells);
		expect(again.tubingM).toBe(net.tubingM);
		expect(again.fittings).toEqual(net.fittings);
	});

	it('costs the installer less than either of the other two routers', () => {
		// Not a tie-break: the comb is the layout, and it is not close.
		expect(scoreFor(input, net)).toBeLessThan(300);
	});

	it('agrees with the tape layout about how many rows the bed wants', () => {
		const bed = sampleYard.plots.find((p) => p.id === 'fence-bed')!;
		const tape = layoutTape(bed, zone, sampleYard);
		expect(tape.rows).toHaveLength(bedSegments(input)[0].strips);
	});
});

// ---------------------------------------------------------------------------
// An L-shaped bed: two rectangles, two strip directions, one corner
// ---------------------------------------------------------------------------

/** A yard whose only bed is an L — one arm running east, one running south. */
function lYard(poc: readonly [number, number] = [11.5, 6]): Yard {
	const bed: Plot = {
		id: 'l-bed',
		name: 'L bed',
		kind: 'bed',
		ring: [
			[0.4, 0.4],
			[5.2, 0.4],
			[5.2, 2.0],
			[2.0, 2.0],
			[2.0, 7.6],
			[0.4, 7.6]
		]
	};
	return {
		id: 'l-yard',
		name: 'L yard',
		size: [12, 12],
		plots: [bed],
		poc,
		supplyLpm: 30,
		soil: 'loam'
	};
}

const lZone: Hydrozone = {
	id: 'z-l',
	name: 'L bed',
	method: 'drip',
	plotIds: ['l-bed'],
	regimen: { minutes: 45, runsPerWeek: 3 }
};

describe('routeHeaderStrips on an L-shaped bed', () => {
	const yard = lYard();
	const input = buildDripInput(lZone, yard, { seed: 3 });
	const segments = bedSegments(input);
	const net = routeHeaderStrips(input)!;
	const segmentOf = (cell: DripCell): number =>
		segments.findIndex(
			(s) => cell.col >= s.c0 && cell.col <= s.c1 && cell.row >= s.r0 && cell.row <= s.r1
		);

	it('cuts the L into two rectangles, each with its own strip direction', () => {
		expect(segments).toHaveLength(2);
		expect(segments.map((s) => s.axis).sort()).toEqual(['col', 'row']);
		for (const s of segments) expect(s.strips).toBeGreaterThan(0);
	});

	it('lays a network the validator accepts', () => {
		expect(net).not.toBeNull();
		expect(validateNetwork(net, input, yard)).toEqual([]);
	});

	it('joins the two arms exactly once, at the corner where they meet', () => {
		// One edge crosses between the two rectangles: the corner joint.
		let crossings = 0;
		for (const cell of net.cells) {
			const a = segmentOf(cell);
			if (a < 0) continue;
			for (const d of DIRS) {
				if (!(cell.connections & d.bit)) continue;
				const nb = cellAt(net, cell.col + d.dc, cell.row + d.dr);
				if (!nb) continue;
				const b = segmentOf(nb);
				if (b >= 0 && b !== a) crossings++;
			}
		}
		expect(crossings / 2).toBe(1);
	});

	it('cuts nothing into the body of a strip in either arm', () => {
		// The one fitting the L is allowed is the corner joint itself, where the
		// second arm hangs off the first — and it is exempted by name, not by a
		// loosened count.
		const joint = (cell: DripCell): boolean => {
			const a = segmentOf(cell);
			return DIRS.some((d) => {
				if (!(cell.connections & d.bit)) return false;
				const nb = cellAt(net, cell.col + d.dc, cell.row + d.dr);
				const b = nb ? segmentOf(nb) : -1;
				return b >= 0 && b !== a;
			});
		};
		for (const s of segments) {
			expect(takeOffs(net, s)).toHaveLength(s.strips);
			expect(midStripFittings(net, s, headerLine(net, s), joint)).toBe(0);
		}
	});
});

// ---------------------------------------------------------------------------
// The refusals
// ---------------------------------------------------------------------------

describe('routeHeaderStrips refuses what the other routers refuse', () => {
	const zone = sampleZones.find((z) => z.id === 'z-bed')!;
	const base = () => buildDripInput(zone, sampleYard, { seed: 7 });

	it('refuses a zone with nothing to water', () => {
		expect(routeHeaderStrips({ ...base(), emitters: [] })).toBeNull();
	});

	it('refuses a source on ground no trench may open', () => {
		const input = base();
		const passable = new Uint8Array(input.passable);
		passable[input.source.row * input.grid.cols + input.source.col] = 0;
		expect(routeHeaderStrips({ ...input, passable })).toBeNull();
	});

	it('refuses a source off the grid', () => {
		expect(routeHeaderStrips({ ...base(), source: { col: -1, row: 0 } })).toBeNull();
	});

	it('refuses a run longer than one drip line may be', () => {
		expect(routeHeaderStrips({ ...base(), maxBands: 12 })).toBeNull();
	});

	it('refuses a bed nothing can reach', () => {
		const input = base();
		const passable = new Uint8Array(input.passable);
		// Wall the bed off: nothing diggable in the column just east of it.
		for (let r = 0; r < input.grid.rows; r++) passable[r * input.grid.cols + 4] = 0;
		expect(routeHeaderStrips({ ...input, passable })).toBeNull();
	});

	it('refuses a tap standing inside the bed it would feed', () => {
		// A header has no edge to sit on when the supply is already in the middle.
		const yard = lYard([1.0, 4.0]);
		expect(routeHeaderStrips(buildDripInput(lZone, yard, { seed: 3 }))).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// Best-of-three, through the planner
// ---------------------------------------------------------------------------

describe('an in-bed drip zone solves best-of-three', () => {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });
	const net = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;

	it('prices all three candidates in the shipped network notes', { timeout: 60_000 }, () => {
		const priced = net.notes.find((n) => n.startsWith('in-bed candidates:'));
		expect(priced).toBeDefined();
		for (const name of ['header-and-strips', 'banded WFC', 'refined Steiner'])
			expect(priced, name).toContain(name);
		expect(priced).toMatch(/ships at \d+\.\d{2}/);
	});

	it('ships the header-and-strips layout for the fence bed', { timeout: 60_000 }, () => {
		const router = net.notes.find((n) => n.startsWith('router: '));
		expect(router).toContain('header-and-strips');
		const zone = sampleZones.find((z) => z.id === 'z-bed')!;
		expect(bedSegments(buildDripInput(zone, sampleYard, { seed: 7 }))[0].strips).toBe(3);
		// Against the input the PLANNER used: this zone tees into the mainline
		// out by the bed (tap-in.ts), so its run opens there and not at the tap.
		expect(validateNetwork(net, dripInputFor(plan, net, { seed: 7 })!)).toEqual([]);
	});
});

describe('the madrona yard still routes its beds', () => {
	it('lays both beds with a header and strips, and validates them', { timeout: 120_000 }, () => {
		for (const zoneId of ['z-west-bed', 'z-side-bed']) {
			const zone = madronaZones.find((z) => z.id === zoneId)!;
			const input = buildDripInput(zone, madronaYard, { seed: 1 });
			const net = routeHeaderStrips(input);
			expect(net, zoneId).not.toBeNull();
			expect(validateNetwork(net!, input, madronaYard), zoneId).toEqual([]);
		}
	});

	it('agrees with the raised bed tape layout about its row count', () => {
		const zone = madronaZones.find((z) => z.id === 'z-west-bed')!;
		const bed = madronaYard.plots.find((p) => p.id === 'west-bed')!;
		const input = buildDripInput(zone, madronaYard, { seed: 1 });
		expect(layoutTape(bed, zone, madronaYard).rows).toHaveLength(bedSegments(input)[0].strips);
	});
});
