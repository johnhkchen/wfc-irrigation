import { describe, expect, it } from 'vitest';
import { ringArea } from '../geometry';
import type { Plot, Yard } from '../types';
import {
	DEFAULT_SUPPLY_LPM,
	ingestCanonicalPlan,
	type CanonicalIngestResult
} from './canonical-plan';

/** A closed polygon ring the way the scanner writes one: last corner repeats the first. */
function rect(x: number, y: number, w: number, h: number): number[][] {
	return [
		[x, y],
		[x + w, y],
		[x + w, y + h],
		[x, y + h],
		[x, y]
	];
}

/**
 * A hand-written canonical-plan-v0 in CENTIMETERS: a 3000x2000 property line
 * offset from the drawing origin, one 500x120 bed, one 800x750 structure, a
 * water point for the tap, two plantings and a terrain mark.
 */
function planV0(overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({
		schema_version: 'v0',
		plan_id: 'scan-0042',
		coordinate_system: { type: 'LOCAL', units: 'centimeter', origin: { x: 0, y: 0 } },
		geometry: [
			{ id: 'g-boundary', type: 'Polygon', coordinates: [rect(100, 100, 3000, 2000)] },
			{ id: 'g-bed', type: 'Polygon', coordinates: [rect(600, 400, 500, 120)] },
			{ id: 'g-house', type: 'Polygon', coordinates: [rect(1600, 1000, 800, 750)] },
			{ id: 'g-tap', type: 'Point', coordinates: [300, 1900] },
			{ id: 'g-plant-1', type: 'Point', coordinates: [700, 450] },
			{ id: 'g-plant-2', type: 'Point', coordinates: [900, 450] },
			{
				id: 'g-slope',
				type: 'LineString',
				coordinates: [
					[0, 0],
					[3000, 0]
				]
			}
		],
		semantics: [
			{ id: 's-boundary', geometry_ids: ['g-boundary'], kind: 'boundary' },
			{ id: 's-bed', geometry_ids: ['g-bed'], kind: 'bed', label: 'Veg bed' },
			{ id: 's-house', geometry_ids: ['g-house'], kind: 'structure' },
			{ id: 's-tap', geometry_ids: ['g-tap'], kind: 'water', label: 'Spigot' },
			{ id: 's-plant-1', geometry_ids: ['g-plant-1'], kind: 'planting' },
			{ id: 's-plant-2', geometry_ids: ['g-plant-2'], kind: 'planting' },
			{ id: 's-slope', geometry_ids: ['g-slope'], kind: 'terrain', label: 'Slope' }
		],
		relationships: [],
		...overrides
	});
}

/** Unwrap a result we expect to be good, so tests read as yard assertions. */
function yardOf(result: CanonicalIngestResult): Yard {
	if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
	return result.yard;
}

function notesOf(result: CanonicalIngestResult): string[] {
	if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
	return result.notes;
}

function plot(yard: Yard, kind: Plot['kind']): Plot {
	const found = yard.plots.filter((p) => p.kind === kind);
	expect(found).toHaveLength(1);
	return found[0];
}

describe('ingestCanonicalPlan', () => {
	it('sizes the yard from the property line, in meters', () => {
		const yard = yardOf(ingestCanonicalPlan(planV0()));
		expect(yard.size).toEqual([30, 20]);
		expect(yard.id).toBe('scan-0042');
		expect(yard.name).toBe('scan-0042');
	});

	it('converts centimeters to meters exactly', () => {
		const yard = yardOf(ingestCanonicalPlan(planV0()));
		expect(ringArea(plot(yard, 'bed').ring)).toBeCloseTo(6, 9);
		expect(ringArea(plot(yard, 'structure').ring)).toBeCloseTo(60, 9);
	});

	it('drops the repeated closing corner and moves the yard to the origin', () => {
		const bed = plot(yardOf(ingestCanonicalPlan(planV0())), 'bed');
		expect(bed.ring).toHaveLength(4);
		expect(bed.ring[0]).toEqual([5, 3]);
	});

	it('puts the tap on the water point', () => {
		const yard = yardOf(ingestCanonicalPlan(planV0()));
		expect(yard.poc[0]).toBeCloseTo(2, 9);
		expect(yard.poc[1]).toBeCloseTo(18, 9);
	});

	it('names plots from the label, falling back to the id', () => {
		const yard = yardOf(ingestCanonicalPlan(planV0()));
		expect(plot(yard, 'bed').name).toBe('Veg bed');
		expect(plot(yard, 'structure').name).toBe('s-house');
	});

	it('counts plantings once and names the mark it skipped', () => {
		const notes = notesOf(ingestCanonicalPlan(planV0()));
		expect(notes.filter((n) => n.includes('plantings'))).toEqual([
			'2 plantings noted, not yet used'
		]);
		expect(notes.filter((n) => n.startsWith('skipped terrain'))).toEqual([
			"skipped terrain 'Slope'"
		]);
	});

	it('notes the assumed supply and soil', () => {
		const yard = yardOf(ingestCanonicalPlan(planV0()));
		const notes = notesOf(ingestCanonicalPlan(planV0()));
		expect(yard.supplyLpm).toBe(DEFAULT_SUPPLY_LPM);
		expect(yard.soil).toBe('loam');
		expect(notes.some((n) => n.includes('30 liters/minute'))).toBe(true);
		expect(notes.some((n) => n.includes('loam'))).toBe(true);
	});

	it('maps a path to paving and sizes the yard around the plots when nothing bounds it', () => {
		const json = JSON.parse(planV0()) as {
			semantics: { id: string; kind: string }[];
		};
		const trimmed = {
			...JSON.parse(planV0()),
			semantics: json.semantics
				.filter((s) => s.kind !== 'boundary')
				.map((s) => (s.kind === 'bed' ? { ...s, kind: 'path' } : s))
		};
		const result = ingestCanonicalPlan(JSON.stringify(trimmed));
		const yard = yardOf(result);
		expect(plot(yard, 'paving')).toBeTruthy();
		// bed x spans 6..11 m, house x spans 16..24 m -> 18 m wide plus 1 m each side.
		expect(yard.size[0]).toBeCloseTo(20, 9);
		expect(notesOf(result).some((n) => n.includes('no property line'))).toBe(true);
	});

	it('guesses a tap at the building corner nearest the edge when no water is drawn', () => {
		const plan = JSON.parse(planV0()) as { semantics: { kind: string }[] };
		plan.semantics = plan.semantics.filter((s) => s.kind !== 'water');
		const result = ingestCanonicalPlan(JSON.stringify(plan));
		expect(yardOf(result).poc).toEqual([15, 16.5]);
		expect(notesOf(result).some((n) => n.startsWith('guessed the tap'))).toBe(true);
	});

	it('keeps the first water mark and notes the extras', () => {
		const plan = JSON.parse(planV0()) as {
			geometry: unknown[];
			semantics: unknown[];
		};
		plan.geometry.push({ id: 'g-tap-2', type: 'Point', coordinates: [2000, 1900] });
		plan.semantics.push({ id: 's-tap-2', geometry_ids: ['g-tap-2'], kind: 'water' });
		const result = ingestCanonicalPlan(JSON.stringify(plan));
		expect(yardOf(result).poc[0]).toBeCloseTo(2, 9);
		expect(notesOf(result).some((n) => n.includes('ignored 1 more'))).toBe(true);
	});

	it('rejects a plan from another schema version without throwing', () => {
		const result = ingestCanonicalPlan(planV0({ schema_version: 'v1' }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('not-v0');
		expect(result.error.message).toContain('v0');
	});

	it('rejects garbage without throwing', () => {
		for (const junk of ['', 'not json at all', '{oops']) {
			const result = ingestCanonicalPlan(junk);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error.code).toBe('not-json');
		}
	});

	it('rejects units it cannot convert, and geometry it cannot read', () => {
		const bogusUnits = ingestCanonicalPlan(
			planV0({ coordinate_system: { type: 'LOCAL', units: 'furlong' } })
		);
		expect(bogusUnits.ok).toBe(false);
		if (!bogusUnits.ok) expect(bogusUnits.error.code).toBe('bad-geometry');

		const plan = JSON.parse(planV0()) as { geometry: { id: string; coordinates: unknown }[] };
		const bed = plan.geometry.find((g) => g.id === 'g-bed');
		if (bed)
			bed.coordinates = [
				[
					[0, 0],
					['x', 1],
					[2, 2],
					[0, 0]
				]
			];
		const badCorner = ingestCanonicalPlan(JSON.stringify(plan));
		expect(badCorner.ok).toBe(false);
		if (!badCorner.ok) expect(badCorner.error.code).toBe('bad-geometry');
	});

	it('reports a plan with nothing to water as no-plots', () => {
		const plan = JSON.parse(planV0()) as { semantics: { kind: string }[] };
		plan.semantics = plan.semantics.filter((s) => s.kind !== 'bed' && s.kind !== 'structure');
		const result = ingestCanonicalPlan(JSON.stringify(plan));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('no-plots');
	});

	it('converts every unit exactly', () => {
		const cases: [string, number][] = [
			['millimeter', 0.001],
			['centimeter', 0.01],
			['meter', 1],
			['inch', 0.0254],
			['foot', 0.3048]
		];
		for (const [units, factor] of cases) {
			const yard = yardOf(
				ingestCanonicalPlan(planV0({ coordinate_system: { type: 'LOCAL', units } }))
			);
			expect(yard.size[0]).toBeCloseTo(3000 * factor, 9);
			expect(yard.size[1]).toBeCloseTo(2000 * factor, 9);
		}
	});
});

describe('ingestCanonicalPlan — keep-outs', () => {
	/** The standard plan plus a keep-out area and a flagged path. */
	function planWithKeepOuts(attrs: Record<string, unknown>): string {
		const base = JSON.parse(planV0()) as Record<string, unknown>;
		(base.geometry as unknown[]).push(
			{ id: 'g-deck', type: 'Polygon', coordinates: [rect(200, 1200, 400, 300)] },
			{ id: 'g-septic', type: 'Polygon', coordinates: [rect(2000, 300, 600, 400)] }
		);
		(base.semantics as unknown[]).push(
			{ id: 's-deck', geometry_ids: ['g-deck'], kind: 'path', label: 'Deck', attributes: attrs },
			{ id: 's-septic', geometry_ids: ['g-septic'], kind: 'other', attributes: attrs }
		);
		return JSON.stringify(base);
	}

	it('reads keep_out on a plot semantic and leaves the rest unflagged', () => {
		const yard = yardOf(ingestCanonicalPlan(planWithKeepOuts({ keep_out: true })));
		const byId = new Map(yard.plots.map((p) => [p.id, p]));
		expect(byId.get('s-deck')!.keepOut).toBe(true);
		expect(byId.get('s-bed')!.keepOut).toBeUndefined();
		expect(byId.get('s-house')!.keepOut).toBeUndefined();
	});

	it('reads the camelCase spelling too', () => {
		const yard = yardOf(ingestCanonicalPlan(planWithKeepOuts({ keepOut: 'true' })));
		expect(yard.plots.find((p) => p.id === 's-deck')!.keepOut).toBe(true);
	});

	it('keeps a non-plot semantic marked keep_out as a standalone area', () => {
		const result = ingestCanonicalPlan(planWithKeepOuts({ keep_out: true }));
		const yard = yardOf(result);
		expect(yard.keepOuts).toHaveLength(1);
		// 600 x 400 cm, in meters, placed relative to the property line at (1,1) m.
		expect(ringArea(yard.keepOuts![0])).toBeCloseTo(6 * 4, 6);
		expect(yard.keepOuts![0][0]).toEqual([19, 2]);
		// It was kept rather than noted as skipped.
		expect(notesOf(result).some((n) => n.includes("other 's-septic'"))).toBe(false);
	});

	it('leaves the yard without keepOuts when nothing is marked', () => {
		const plain = yardOf(ingestCanonicalPlan(planWithKeepOuts({})));
		expect(plain.keepOuts).toBeUndefined();
		expect(plain.plots.find((p) => p.id === 's-deck')!.keepOut).toBeUndefined();
		expect(yardOf(ingestCanonicalPlan(planV0())).keepOuts).toBeUndefined();
	});
});
