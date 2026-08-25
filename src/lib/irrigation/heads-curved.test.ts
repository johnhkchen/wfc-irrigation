/**
 * Heads on a curve.
 *
 * A rectangle is laid out from its bounding box and always will be — those
 * tests live in `heads.test.ts` and none of them move. This file is the other
 * half: the crescent yard's kidney lawn, paced out the way a fitter paces a
 * bed edge, tape ALONG the curve, a head on every corner, and the aim checked
 * at the far end of the stream instead of at your boots.
 */
import { describe, expect, it } from 'vitest';
import type { Hydrozone, Plot, Ring, SprinklerHead, Vec2, Yard } from './types';
import { MAX_OVERSPRAY_FRACTION, MIN_DU_LQ, OVERSPRAY_SAMPLE_M } from './audit';
import { analyze } from './analysis';
import { headModel } from './catalog';
import {
	angleInArc,
	angleOfDeg,
	arcRing,
	dist,
	distToRing,
	normDeg,
	pointInRing,
	polylineLength,
	ribbonRing,
	signedDepth,
	sub
} from './geometry';
import { isDiggable } from './keep-out';
import { CRESCENT_MARKS, crescentYard, crescentZones } from './fixtures/crescent-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { layoutSprinklerZone } from './heads';

const yard = crescentYard();
const zones = crescentZones();
const kidneyZone = zones.find((z) => z.id === 'z-kidney-lawn')!;
const lawn = yard.plots.find((p) => p.id === 'kidney-lawn')!;
const layout = layoutSprinklerZone(kidneyZone, yard);

/** Perimeter of a closed ring, meters. */
const ringLength = (ring: Ring): number => polylineLength([...ring, ring[0]]);

/** Arc length at each vertex of a ring, and the total. */
function arcTable(ring: Ring): { cum: number[]; total: number } {
	const cum = [0];
	for (let i = 0; i < ring.length; i++) {
		cum.push(cum[i] + dist(ring[i], ring[(i + 1) % ring.length]));
	}
	return { cum, total: cum[ring.length] };
}

/** How far a walk turns going a -> b -> c, degrees in [0, 180]. */
function turnDeg(a: Vec2, b: Vec2, c: Vec2): number {
	const t = normDeg(angleOfDeg(sub(c, b)) - angleOfDeg(sub(b, a)));
	return t > 180 ? 360 - t : t;
}

/** A head sits ON the boundary (as opposed to inside the lawn). */
const onBoundary = (h: SprinklerHead): boolean => distToRing(h.at, lawn.ring) < 1e-6;

/**
 * The share of one head's watered arc that lands on ground growing nothing,
 * sampled the way `audit.ts` samples it: an equal-area lattice across the
 * throw circle, at the audit's own step.
 */
function overspray(head: SprinklerHead, hardscape: readonly Plot[]): number {
	const R = head.radiusM;
	const n = Math.max(1, Math.ceil((2 * R) / OVERSPRAY_SAMPLE_M));
	let total = 0;
	let wasted = 0;
	for (let i = 0; i < n; i++) {
		for (let j = 0; j < n; j++) {
			const dx = -R + (i + 0.5) * ((2 * R) / n);
			const dy = -R + (j + 0.5) * ((2 * R) / n);
			if (dx * dx + dy * dy > R * R) continue;
			if (!angleInArc(angleOfDeg([dx, dy]), head.arcStartDeg, head.arcDeg)) continue;
			total++;
			const p: Vec2 = [head.at[0] + dx, head.at[1] + dy];
			if (hardscape.some((pl) => pointInRing(p, pl.ring))) wasted++;
		}
	}
	return total > 0 ? wasted / total : 0;
}

describe('the kidney lawn, paced out instead of latticed', () => {
	it('walks the boundary at equal steps along the curve, none longer than the throw', () => {
		const perimeter = layout.heads.filter(onBoundary);
		const { cum, total } = arcTable(lawn.ring);
		expect(total).toBeCloseTo(ringLength(lawn.ring), 9);

		// Head-to-head measured ALONG the curve: the theoretical count is the
		// perimeter over the spacing, and the walk lands within one head of it.
		const theoretical = total / layout.spacingM;
		expect(Math.abs(perimeter.length - theoretical)).toBeLessThanOrEqual(1);

		// Where each perimeter head sits along the walk (every one of them is a
		// point of the ring or a point on one of its edges).
		const at = perimeter
			.map((h) => {
				let best = 0;
				let bestD = Infinity;
				for (let i = 0; i < lawn.ring.length; i++) {
					const d = dist(h.at, lawn.ring[i]);
					if (d < bestD) {
						bestD = d;
						best = cum[i];
					}
				}
				return best;
			})
			.sort((a, b) => a - b);
		expect(at.length).toBeGreaterThan(6);
		const throwM = layout.heads[0].radiusM;
		for (let i = 0; i < at.length; i++) {
			const gap = i === 0 ? at[0] + total - at[at.length - 1] : at[i] - at[i - 1];
			// Consecutive spacing <= the snapped nozzle throw, measured on the curve.
			expect(gap).toBeLessThanOrEqual(throwM + 1e-6);
			expect(gap).toBeGreaterThan(0.5 * throwM);
		}
	});

	it('puts a head on the apex of each corner the bean turns', () => {
		// The bean tapers to a point at both ends. Those two points are where a
		// lattice leaves a dry triangle, so the walk is measured FROM them.
		const { cum, total } = arcTable(lawn.ring);
		const pointAt = (s: number): Vec2 => {
			const u = ((s % total) + total) % total;
			let i = 0;
			while (i + 1 < lawn.ring.length && cum[i + 1] <= u) i++;
			const seg = cum[i + 1] - cum[i];
			const t = seg > 1e-12 ? (u - cum[i]) / seg : 0;
			const a = lawn.ring[i];
			const b = lawn.ring[(i + 1) % lawn.ring.length];
			return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
		};
		const turns = lawn.ring
			.map((v, i) => ({ v, turn: turnDeg(pointAt(cum[i] - 0.5), v, pointAt(cum[i] + 0.5)) }))
			.sort((a, b) => b.turn - a.turn);
		const tips = [turns[0]];
		for (const t of turns) {
			if (tips.length === 2) break;
			if (dist(t.v, tips[0].v) > 1) tips.push(t);
		}
		expect(tips).toHaveLength(2);
		for (const tip of tips) {
			expect(tip.turn).toBeGreaterThan(35);
			const nearest = Math.min(...layout.heads.map((h) => dist(h.at, tip.v)));
			expect(nearest, `no head on the apex at ${tip.v}`).toBeLessThan(1e-6);
		}
	});

	it('stands every head on the lawn, on ground that may be dug', () => {
		expect(layout.heads.length).toBeGreaterThan(8);
		for (const h of layout.heads) {
			// On the ring or inside it — never off the edge of its own zone.
			expect(signedDepth(h.at, lawn.ring), `${h.id} outside the lawn`).toBeGreaterThan(-1e-6);
			expect(isDiggable(h.at, yard), `${h.id} on no-dig ground`).toBe(true);
			// And nothing standing in the ground kept clear round the firepit.
			expect(dist(h.at, CRESCENT_MARKS.firepit), `${h.id} in the build-around`).toBeGreaterThan(
				CRESCENT_MARKS.firepitClearR
			);
		}
	});

	it('keeps the water off the paving to the audit’s overspray tolerance', () => {
		// What the audit counts as thrown away: water landing on ground that
		// grows nothing — the house, the flagstone walk, the firepit itself.
		const hardscape = yard.plots.filter((p) => p.kind === 'structure' || p.kind === 'paving');
		expect(hardscape.length).toBeGreaterThan(2);
		for (const h of layout.heads) {
			expect(overspray(h, hardscape), `${h.id} waters the hardscape`).toBeLessThanOrEqual(
				MAX_OVERSPRAY_FRACTION
			);
		}
	});

	it('aims in free degrees, with no arc rounded to a quarter, half or three-quarter circle', () => {
		const partial = layout.heads.filter((h) => h.arcDeg < 360);
		expect(partial.length).toBeGreaterThan(6);
		// Free degrees means free: some of these arcs are widths and bearings no
		// quarter-circle nozzle could be dialled to.
		expect(partial.some((h) => h.arcDeg % 90 !== 0)).toBe(true);
		expect(partial.some((h) => h.arcStartDeg % 90 !== 0)).toBe(true);
		for (const h of layout.heads) {
			expect(h.arcDeg).toBeGreaterThanOrEqual(45);
			expect(h.arcDeg).toBeLessThanOrEqual(360);
		}
	});

	it('matches precipitation the same way a rectangle does', () => {
		const model = headModel(layout.modelId);
		for (const h of layout.heads) {
			expect(h.flowLpm).toBeCloseTo(
				(model.fullCircleFlowLpm * (h.radiusM / model.radiusM) ** 2 * h.arcDeg) / 360,
				6
			);
		}
	});

	it('waters the bean as evenly as the audit asks of a rectangle', () => {
		const stats = analyze(yard, [...zones], [layout], []).zones.find(
			(z) => z.zoneId === 'z-kidney-lawn'
		)!;
		expect(stats.avgMm).toBeGreaterThan(0);
		expect(stats.duLq).toBeGreaterThanOrEqual(MIN_DU_LQ);
	});

	it('gives the same lawn the same heads, byte for byte', () => {
		const again = layoutSprinklerZone(kidneyZone, yard);
		expect(JSON.stringify(again)).toEqual(JSON.stringify(layout));
	});
});

// ---------------------------------------------------------------------------
// Narrow ground refuses spray
// ---------------------------------------------------------------------------

/** A curved lawn 1.4 m wide — a mown ribbon following a bend. */
function ribbonYard(widthM: number): Yard {
	const spine = arcRing([10, 10], 6, 200, 100, 60);
	const ring: Ring = ribbonRing(spine, widthM);
	const plot: Plot = { id: 'ribbon-lawn', name: 'Ribbon lawn', kind: 'lawn', ring };
	return {
		id: 'ribbon',
		name: 'The ribbon',
		size: [20, 20],
		plots: [plot],
		poc: [0.5, 0.5],
		supplyLpm: 30,
		soil: 'loam'
	};
}

const ribbonZone: Hydrozone = {
	id: 'z-ribbon',
	name: 'Ribbon',
	method: 'spray',
	plotIds: ['ribbon-lawn'],
	regimen: { minutes: 15, runsPerWeek: 3 }
};

describe('ground too narrow to spray', () => {
	it('refuses a strip thinner than two throws, and says what to do instead', () => {
		const widthM = 1.4;
		const narrow = layoutSprinklerZone(ribbonZone, ribbonYard(widthM));
		const smallestNozzleM = Math.min(...headModel(narrow.modelId).nozzleRadiiM);
		expect(widthM).toBeLessThan(2 * smallestNozzleM);
		expect(narrow.tooNarrowForSpray).toBe(true);
		expect(narrow.heads).toHaveLength(0);
		expect(narrow.notes.some((n) => n.includes('ribbon-lawn: only'))).toBe(true);
		expect(narrow.notes.some((n) => n.includes('drip'))).toBe(true);
	});

	it('sprays the same ribbon once it is wide enough to hold the water', () => {
		const wide = layoutSprinklerZone(ribbonZone, ribbonYard(6));
		expect(wide.tooNarrowForSpray).toBe(false);
		expect(wide.heads.length).toBeGreaterThan(4);
	});

	it('never flags a lawn with square corners — those keep the lattice they had', () => {
		// The flag is a curve's question. Madrona's front lawn is a 2.3 m strip,
		// narrower than two throws and rectangular, and it is laid out exactly
		// as it always was — 26 heads, the digest pinned in `heads.test.ts`.
		expect(layout.tooNarrowForSpray).toBe(false);
		for (const zone of madronaZones.filter((z) => z.method === 'spray')) {
			const rect = layoutSprinklerZone(zone, madronaYard);
			expect(rect.tooNarrowForSpray, zone.id).toBe(false);
			expect(rect.heads.length, zone.id).toBeGreaterThan(0);
		}
	});
});
