import { describe, expect, it } from 'vitest';
import type { Hydrozone, Plot, Ring, SprinklerHead, SprinklerLayout, Vec2, Yard } from './types';
import { MIN_DU_LQ } from './audit';
import { analyze } from './analysis';
import { headModel } from './catalog';
import {
	angleInArc,
	angleOfDeg,
	dist,
	distToRing,
	pointInRing,
	rectRing,
	signedDepth,
	sub
} from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { isDiggable } from './keep-out';
import { lateralStations, routeLaterals } from './laterals';
import { buildStations } from './stations';
import { layoutSprinklerZone } from './heads';

const zoneOf = (id: string, plotIds: string[]): Hydrozone => ({
	id,
	name: id,
	method: 'spray',
	plotIds,
	regimen: { minutes: 15, runsPerWeek: 3 }
});

const plotById = (id: string): Plot => {
	const p = sampleYard.plots.find((p) => p.id === id);
	if (!p) throw new Error(`no plot ${id}`);
	return p;
};

/** The sample yard's sprinkler (lawn) zones. */
const sprayZones = sampleZones.filter((z) => z.method === 'spray');

describe('front-lawn-w rectangle (13.4 x 5.4 m, spray R=4.6)', () => {
	const layout = layoutSprinklerZone(zoneOf('zw', ['front-lawn-w']), sampleYard);
	const ring = plotById('front-lawn-w').ring;

	it('lays a near-square 5-column x 3-row lattice with nozzles dialed to the spacing', () => {
		expect(layout.modelId).toBe('spray-15');
		// 13.4/5.2 -> 3 intervals (4.47 m) vs 5.4 -> 2 (2.7 m) is too stretched
		// (ratio 1.65); the layout densifies to 4 intervals (3.35 m, ratio 1.24).
		//
		// 14, not 15: this lawn's east edge (x = 15.4) is also the front walk's
		// west edge, and `isDiggable` calls that ground paving. Two of the three
		// heads on it slide 5 cm west along the edges they share with the top and
		// bottom runs; the middle one has nowhere on its own edge to go, so it is
		// dropped and named in the notes (T-010-04). The columns and rows are
		// otherwise exactly where they were.
		expect(layout.heads).toHaveLength(14);
		expect(layout.notes).toContain('1 head dropped: keep-out at (15.40, 3.50)');
		const xs = new Set(layout.heads.map((h) => h.at[0].toFixed(4)));
		const ys = new Set(layout.heads.map((h) => h.at[1].toFixed(4)));
		expect(xs.size).toBe(5);
		expect(ys.size).toBe(3);
		// Every head's throw is the lattice spacing (a 3.7 m nozzle dialed down),
		// so streams end at neighbor heads instead of sailing past them.
		for (const h of layout.heads) expect(h.radiusM).toBeCloseTo(13.4 / 4, 6);
	});

	it('aims corners ~quarter, mid-edges ~half, interior full circle', () => {
		let corners = 0;
		let edges = 0;
		let interior = 0;
		for (const h of layout.heads) {
			// 0.1 m, not exact: the two east-corner heads slid 5 cm off their
			// vertices to get off the front walk, and they are still corners.
			const nearVertex = ring.some((v) => dist(v, h.at) < 0.1);
			const onBoundary = distToRing(h.at, ring) < 1e-6;
			if (nearVertex) {
				corners++;
				expect(h.arcDeg).toBeGreaterThanOrEqual(80);
				expect(h.arcDeg).toBeLessThanOrEqual(110);
			} else if (onBoundary) {
				edges++;
				expect(h.arcDeg).toBeGreaterThanOrEqual(170);
				expect(h.arcDeg).toBeLessThanOrEqual(200);
			} else {
				interior++;
				expect(h.arcDeg).toBe(360);
				expect(h.arcStartDeg).toBe(0);
			}
		}
		expect(corners).toBe(4);
		expect(edges).toBe(7);
		expect(interior).toBe(3);
	});
});

it('places every head of every sample lawn zone on or inside its plot', () => {
	let checked = 0;
	for (const zone of sprayZones) {
		const layout = layoutSprinklerZone(zone, sampleYard);
		for (const h of layout.heads) {
			checked++;
			expect(signedDepth(h.at, plotById(h.plotId).ring)).toBeGreaterThanOrEqual(-0.05);
		}
	}
	expect(checked).toBeGreaterThan(0);
});

it('holds head-to-head spacing within each plot', () => {
	for (const zone of sprayZones) {
		const layout = layoutSprinklerZone(zone, sampleYard);
		const model = headModel(layout.modelId);
		const maxNozzleM = Math.max(...model.nozzleRadiiM);
		expect(layout.spacingM).toBeGreaterThan(0);
		expect(layout.spacingM).toBeLessThanOrEqual(maxNozzleM + 1e-9);

		const byPlot = new Map<string, SprinklerHead[]>();
		for (const h of layout.heads) {
			const list = byPlot.get(h.plotId) ?? [];
			list.push(h);
			byPlot.set(h.plotId, list);
		}
		for (const heads of byPlot.values()) {
			expect(heads.length).toBeGreaterThan(1);
			for (const h of heads) {
				const nearest = Math.min(...heads.filter((o) => o !== h).map((o) => dist(o.at, h.at)));
				// Head-to-head both ways: the throw reaches the nearest neighbor,
				// and never exceeds the lattice spacing (so it ends at a head,
				// not past one — the old bug threw 4.6 m across a 2.7 m gap).
				expect(nearest).toBeLessThanOrEqual(h.radiusM + 1e-6);
				expect(h.radiusM).toBeLessThanOrEqual(layout.spacingM + 1e-9);
				expect(h.radiusM).toBeLessThanOrEqual(maxNozzleM + 1e-9);
				expect(nearest).toBeGreaterThanOrEqual(0.5 * layout.spacingM);
			}
		}
	}
});

it('matches precipitation: flow scales with arc', () => {
	for (const zone of sprayZones) {
		const layout = layoutSprinklerZone(zone, sampleYard);
		const model = headModel(layout.modelId);
		expect(layout.heads.length).toBeGreaterThan(0);
		for (const h of layout.heads) {
			expect(h.arcDeg).toBeGreaterThanOrEqual(45);
			expect(h.arcDeg).toBeLessThanOrEqual(360);
			expect(h.arcDeg % 5).toBe(0);
			expect(h.flowLpm).toBeCloseTo(
				(model.fullCircleFlowLpm * (h.radiusM / model.radiusM) ** 2 * h.arcDeg) / 360,
				6
			);
		}
	}
});

it('covers >= 97% of the U-shaped back lawn head-to-head', () => {
	const zBack = sprayZones.find((z) => z.id === 'z-back');
	if (!zBack) throw new Error('missing z-back');
	const layout = layoutSprinklerZone(zBack, sampleYard);
	const ring = plotById('back-lawn').ring;

	const [yardW, yardH] = sampleYard.size;
	let total = 0;
	let misses = 0;
	for (let xi = 0; xi * 0.5 <= yardW; xi++) {
		for (let yi = 0; yi * 0.5 <= yardH; yi++) {
			const p: Vec2 = [xi * 0.5, yi * 0.5];
			if (signedDepth(p, ring) <= 0.15) continue;
			total++;
			const covered = layout.heads.some(
				(h) =>
					dist(p, h.at) <= h.radiusM &&
					angleInArc(angleOfDeg(sub(p, h.at)), h.arcStartDeg, h.arcDeg)
			);
			if (!covered) misses++;
		}
	}
	expect(total).toBeGreaterThan(300);
	// Pin the exact miss count (currently full coverage) so any regression surfaces immediately.
	expect(misses).toBe(0);
	expect(misses / total).toBeLessThanOrEqual(0.03);
});

it('lays a sane small layout on the east front lawn (5.7 x 5.4 m)', () => {
	const layout = layoutSprinklerZone(zoneOf('ze', ['front-lawn-e']), sampleYard);
	expect(layout.heads.length).toBeGreaterThanOrEqual(4);
	expect(layout.heads.length).toBeLessThanOrEqual(9);
	layout.heads.forEach((h, i) => {
		expect(h.id).toBe(`ze-h${i + 1}`);
		expect(Number.isFinite(h.at[0])).toBe(true);
		expect(Number.isFinite(h.at[1])).toBe(true);
		expect(Number.isFinite(h.flowLpm)).toBe(true);
	});
});

it('notes and skips non-lawn plots', () => {
	const layout = layoutSprinklerZone(zoneOf('zmix', ['patio', 'front-lawn-e', 'nope']), sampleYard);
	expect(layout.heads.length).toBeGreaterThan(0);
	expect(layout.heads.every((h) => h.plotId === 'front-lawn-e')).toBe(true);
	expect(layout.notes.filter((n) => n.startsWith('skipped'))).toHaveLength(2);
});

it('is fully deterministic across calls', () => {
	for (const zone of sprayZones) {
		const a = layoutSprinklerZone(zone, sampleYard);
		const b = layoutSprinklerZone(zone, sampleYard);
		expect(b).toEqual(a);
	}
});

// ---------------------------------------------------------------------------
// Keep-outs: a head is a riser, so it may only stand where a hole may be dug
// ---------------------------------------------------------------------------

const FIXTURES = [
	{ name: 'sample', yard: sampleYard, zones: sampleZones },
	{ name: 'hilly', yard: hillyYard, zones: hillyZones },
	{ name: 'madrona', yard: madronaYard, zones: madronaZones }
] as const;

/** Every position, throw, aim and flow of a layout, in one comparable string. */
const headDigest = (layout: SprinklerLayout): string => {
	const s = layout.heads
		.map(
			(h) =>
				`${h.at[0].toFixed(4)},${h.at[1].toFixed(4)},${h.radiusM.toFixed(4)},` +
				`${h.arcStartDeg},${h.arcDeg},${h.flowLpm.toFixed(4)}`
		)
		.join('|');
	let hash = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		hash ^= s.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
};

/** The keep-out ring for the teeth test: a 0.6 m square over the pinned head at (8.7, 3.5). */
const RING_OVER_A_HEAD: Ring = rectRing(8.4, 3.2, 0.6, 0.6);
const withKeepOuts = (rings: Ring[]): Yard => ({ ...sampleYard, keepOuts: rings });

it('never stands a head on ground that may not be dug', () => {
	let checked = 0;
	for (const { name, yard, zones } of FIXTURES) {
		for (const zone of zones) {
			if (zone.method !== 'spray') continue;
			for (const h of layoutSprinklerZone(zone, yard).heads) {
				checked++;
				expect(isDiggable(h.at, yard), `${name}/${h.id} at ${h.at}`).toBe(true);
			}
		}
	}
	expect(checked).toBeGreaterThan(50);
});

it('holds the invariant with a keep-out ring dropped on top', () => {
	const yard = withKeepOuts([RING_OVER_A_HEAD]);
	for (const zone of sprayZones) {
		for (const h of layoutSprinklerZone(zone, yard).heads) {
			expect(isDiggable(h.at, yard), `${h.id} at ${h.at}`).toBe(true);
		}
	}
});

it('leaves lawns no keep-out touches byte-for-byte where they were', () => {
	// The regression gate: these two yards have no keep-out over any lawn, so
	// the plain lattice runs and every head lands exactly where it did before
	// placement learned about digging at all.
	const pinned: Record<string, { n: number; digest: string }> = {
		'hilly/z-upper-lawn': { n: 12, digest: 'ea2cd437' },
		'madrona/z-front-lawn': { n: 26, digest: '70dfc233' },
		'madrona/z-courtyard': { n: 10, digest: 'fb310451' },
		'madrona/z-back-lawn': { n: 16, digest: '589a5a74' }
	};
	let checked = 0;
	for (const { name, yard, zones } of FIXTURES) {
		if (name === 'sample') continue;
		for (const zone of zones) {
			if (zone.method !== 'spray') continue;
			const layout = layoutSprinklerZone(zone, yard);
			const key = `${name}/${zone.id}`;
			expect(pinned[key], `unpinned zone ${key}`).toBeTruthy();
			expect({ key, n: layout.heads.length, digest: headDigest(layout) }).toEqual({
				key,
				...pinned[key]
			});
			// The plain-lattice note, which only the un-cut path writes.
			expect(layout.notes.some((note) => note.includes('nozzles dialed to'))).toBe(true);
			checked++;
		}
	}
	expect(checked).toBe(Object.keys(pinned).length);
});

describe('a keep-out ring dropped over a pinned head', () => {
	const yard = withKeepOuts([RING_OVER_A_HEAD]);
	const before = layoutSprinklerZone(zoneOf('zw', ['front-lawn-w']), sampleYard);
	const after = layoutSprinklerZone(zoneOf('zw', ['front-lawn-w']), yard);

	it('takes the head out of the ring without losing the lattice', () => {
		expect(before.heads.some((h) => pointInRing(h.at, RING_OVER_A_HEAD))).toBe(true);
		expect(after.heads.some((h) => pointInRing(h.at, RING_OVER_A_HEAD))).toBe(false);
		expect(Math.abs(after.heads.length - before.heads.length)).toBeLessThanOrEqual(1);
		// It moved rather than vanished: same row, slid down its own column.
		const moved = after.heads.find((h) => Math.abs(h.at[0] - 8.7) < 1e-6 && h.at[1] !== 3.5);
		expect(moved).toBeTruthy();
	});

	it('keeps every head within a throw of a neighbor', () => {
		for (const h of after.heads) {
			const nearest = Math.min(...after.heads.filter((o) => o !== h).map((o) => dist(o.at, h.at)));
			expect(nearest).toBeLessThanOrEqual(h.radiusM + 1e-6);
			expect(h.radiusM).toBeLessThanOrEqual(after.spacingM + 1e-9);
		}
	});

	it('still waters the ground under the ring, to the same audit bar', () => {
		// A no-dig ring says "don't dig here", not "don't water here": the grass
		// inside it stays in demand and has to be reached from outside.
		const ring = plotById('front-lawn-w').ring;
		let inRing = 0;
		let dry = 0;
		for (let xi = 0; xi <= 200; xi++) {
			for (let yi = 0; yi <= 100; yi++) {
				const p: Vec2 = [xi * 0.1, yi * 0.1];
				if (!pointInRing(p, RING_OVER_A_HEAD) || signedDepth(p, ring) <= 0) continue;
				inRing++;
				const wet = after.heads.some(
					(h) =>
						dist(p, h.at) <= h.radiusM &&
						angleInArc(angleOfDeg(sub(p, h.at)), h.arcStartDeg, h.arcDeg)
				);
				if (!wet) dry++;
			}
		}
		expect(inRing).toBeGreaterThan(20);
		expect(dry).toBe(0);

		// And the zone as a whole still passes the evenness floor the audit uses.
		const layouts = sprayZones.map((z) => layoutSprinklerZone(z, yard));
		const stats = analyze(yard, [...sampleZones], layouts, []).zones.find(
			(z) => z.zoneId === 'z-front'
		)!;
		const base = analyze(
			sampleYard,
			[...sampleZones],
			sprayZones.map((z) => layoutSprinklerZone(z, sampleYard)),
			[]
		).zones.find((z) => z.zoneId === 'z-front')!;
		expect(stats.duLq).toBeGreaterThanOrEqual(MIN_DU_LQ);
		expect(stats.duLq).toBeGreaterThanOrEqual(base.duLq - 0.01);
	});
});

it('re-fits the lattice per piece when a keep-out cuts a lawn in two', () => {
	// A 1.6 m no-dig band straight down the middle of front-lawn-w.
	const yard = withKeepOuts([rectRing(7.6, 0, 1.6, 8)]);
	const layout = layoutSprinklerZone(zoneOf('zw', ['front-lawn-w']), yard);
	expect(layout.notes.some((n) => n.includes('2 diggable pieces'))).toBe(true);
	// Each side got its own interval fitting, so the two halves carry different
	// nozzles — the point of re-planning rather than sliding the old lattice.
	const radii = new Set(layout.heads.map((h) => h.radiusM.toFixed(3)));
	expect(radii.size).toBe(2);
	for (const h of layout.heads) expect(isDiggable(h.at, yard)).toBe(true);

	// The band itself is still grass, and is still watered from either side.
	const ring = plotById('front-lawn-w').ring;
	let inBand = 0;
	let dry = 0;
	for (let xi = 76; xi <= 92; xi++) {
		for (let yi = 0; yi <= 70; yi++) {
			const p: Vec2 = [xi * 0.1, yi * 0.1];
			if (signedDepth(p, ring) <= 0.05) continue;
			inBand++;
			const wet = layout.heads.some(
				(h) =>
					dist(p, h.at) <= h.radiusM &&
					angleInArc(angleOfDeg(sub(p, h.at)), h.arcStartDeg, h.arcDeg)
			);
			if (!wet) dry++;
		}
	}
	expect(inBand).toBeGreaterThan(50);
	expect(dry).toBe(0);
});

it('refuses a lawn that is all keep-out, and says why', () => {
	const yard = withKeepOuts([rectRing(0, 0, 20, 10)]);
	const layout = layoutSprinklerZone(zoneOf('zw', ['front-lawn-w']), yard);
	expect(layout.heads).toHaveLength(0);
	expect(layout.notes.some((n) => n.includes('front-lawn-w: none of it may be dug'))).toBe(true);
	expect(layout.notes.some((n) => n.includes('No sprinkler in "zw"'))).toBe(true);
});

it('is still deterministic with keep-outs in play', () => {
	const yard = withKeepOuts([RING_OVER_A_HEAD, rectRing(7.6, 0, 1.6, 8)]);
	for (const zone of sprayZones) {
		expect(layoutSprinklerZone(zone, yard)).toEqual(layoutSprinklerZone(zone, yard));
	}
});

it('pipes every head it places, or says which one it could not', () => {
	const yard = withKeepOuts([RING_OVER_A_HEAD]);
	const sprinklers = sprayZones.map((z) => layoutSprinklerZone(z, yard));
	const stations = buildStations(sprinklers, [], yard.supplyLpm);
	const laterals = routeLaterals(lateralStations(stations, sprinklers), yard);

	const feedOf = new Map<string, (typeof laterals)[number]>();
	for (const lateral of laterals) for (const f of lateral.heads) feedOf.set(f.headId, lateral);

	let checked = 0;
	for (const layout of sprinklers) {
		for (const h of layout.heads) {
			const lateral = feedOf.get(h.id);
			expect(lateral, `${h.id} reaches no lateral`).toBeTruthy();
			const feed = lateral!.heads.find((f) => f.headId === h.id)!;
			// Either the run reached it, or the run says out loud that it did not.
			if (lateral!.net === null || feed.snapped) {
				expect(lateral!.notes.length).toBeGreaterThan(0);
			}
			checked++;
		}
	}
	expect(checked).toBeGreaterThan(20);
});
