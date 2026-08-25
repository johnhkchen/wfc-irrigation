import { describe, expect, it } from 'vitest';
import { ringArea } from '../geometry';
import type { Plot, Yard } from '../types';
import {
	DEFAULT_SUPPLY_LPM,
	EARTH_RADIUS_M,
	ingestGeojson,
	type GeojsonIngestResult
} from './geojson';

// A known spot in the Alps: 45°N, 6°E. At that latitude a 10 m step is
// Δφ = 10/R radians north and Δλ = 10/(R·cos 45°) radians east, so every
// square below is 10 m x 10 m by construction — the projection has to give
// that back.
const LAT0 = 45;
const LON0 = 6;
const RAD_TO_DEG = 180 / Math.PI;
const D_LAT = (10 / EARTH_RADIUS_M) * RAD_TO_DEG;
const D_LON = (10 / (EARTH_RADIUS_M * Math.cos(Math.PI / 4))) * RAD_TO_DEG;

/** A closed GeoJSON ring (last vertex repeats the first) for a 10 m square. */
function square(lon: number, lat: number): number[][] {
	return [
		[lon, lat],
		[lon + D_LON, lat],
		[lon + D_LON, lat + D_LAT],
		[lon, lat + D_LAT],
		[lon, lat]
	];
}

function polygon(kind: string, lon: number, lat: number, extra: object = {}): object {
	return {
		type: 'Feature',
		properties: { kind, ...extra },
		geometry: { type: 'Polygon', coordinates: [square(lon, lat)] }
	};
}

function point(kind: string, lon: number, lat: number): object {
	return {
		type: 'Feature',
		properties: { kind },
		geometry: { type: 'Point', coordinates: [lon, lat] }
	};
}

function collection(features: object[], extra: object = {}): string {
	return JSON.stringify({ type: 'FeatureCollection', ...extra, features });
}

/** Unwrap a result we expect to be good, so tests read as yard assertions. */
function yardOf(result: GeojsonIngestResult): Yard {
	if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
	return result.yard;
}

function plot(yard: Yard, kind: Plot['kind'], nth = 0): Plot {
	return yard.plots.filter((p) => p.kind === kind)[nth];
}

describe('ingestGeojson — a walked yard', () => {
	it('projects a 10 m square to 100 m² within 1%', () => {
		const yard = yardOf(ingestGeojson(collection([polygon('lawn', LON0, LAT0)])));

		expect(yard.plots).toHaveLength(1);
		const area = ringArea(plot(yard, 'lawn').ring);
		expect(Math.abs(area - 100) / 100).toBeLessThanOrEqual(0.01);
	});

	it('drops the repeated closing vertex — our rings are open', () => {
		const yard = yardOf(ingestGeojson(collection([polygon('bed', LON0, LAT0)])));
		expect(plot(yard, 'bed').ring).toHaveLength(4);
	});

	it('puts the northernmost feature at the smallest y (y points DOWN)', () => {
		const south = polygon('lawn', LON0, LAT0, { name: 'south' });
		const north = polygon('bed', LON0, LAT0 + 4 * D_LAT, { name: 'north' });
		const yard = yardOf(ingestGeojson(collection([south, north])));

		const yOf = (p: Plot) => Math.min(...p.ring.map((v) => v[1]));
		expect(yOf(plot(yard, 'bed'))).toBeLessThan(yOf(plot(yard, 'lawn')));
		// Two squares, four 10 m steps apart: 50 m of latitude in total.
		expect(yard.size[1]).toBeCloseTo(50 + 2, 6);
	});

	it('frames the bounding box at (1,1) and sizes the yard to bbox + 2 m', () => {
		const yard = yardOf(
			ingestGeojson(
				collection([polygon('lawn', LON0, LAT0), polygon('paving', LON0 + 3 * D_LON, LAT0 + D_LAT)])
			)
		);

		const xs = yard.plots.flatMap((p) => p.ring.map((v) => v[0]));
		const ys = yard.plots.flatMap((p) => p.ring.map((v) => v[1]));
		const minX = Math.min(...xs),
			maxX = Math.max(...xs);
		const minY = Math.min(...ys),
			maxY = Math.max(...ys);

		expect(minX).toBeCloseTo(1, 6);
		expect(minY).toBeCloseTo(1, 6);
		expect(yard.size[0]).toBeCloseTo(maxX - minX + 2, 6);
		expect(yard.size[1]).toBeCloseTo(maxY - minY + 2, 6);
	});

	it('lands a poc Point where it was projected', () => {
		// The square's south-west corner: smallest longitude (min x) and
		// smallest latitude (max y, because y is flipped). Framed, that is
		// (1, 1 + 10).
		const result = ingestGeojson(
			collection([polygon('lawn', LON0, LAT0), point('poc', LON0, LAT0)])
		);
		const yard = yardOf(result);

		expect(yard.poc[0]).toBeCloseTo(1, 4);
		expect(yard.poc[1]).toBeCloseTo(11, 6);
		expect(result.ok && result.notes.some((n) => n.includes('guessed the tap'))).toBe(false);
	});

	it('takes a plain properties.poc flag as the tap too, so a moved tap can be written back', () => {
		const marker = {
			type: 'Feature',
			properties: { poc: true },
			geometry: { type: 'Point', coordinates: [LON0, LAT0] }
		};
		const result = ingestGeojson(collection([polygon('lawn', LON0, LAT0), marker]));
		const yard = yardOf(result);

		expect(yard.poc[0]).toBeCloseTo(1, 4);
		expect(yard.poc[1]).toBeCloseTo(11, 6);
		expect(result.ok && result.notes.some((n) => n.includes('guessed the tap'))).toBe(false);
	});

	it('names the yard after the collection, or calls it imported-geojson', () => {
		const named = yardOf(
			ingestGeojson(collection([polygon('lawn', LON0, LAT0)], { name: 'back-yard' }))
		);
		expect(named.id).toBe('back-yard');
		expect(named.name).toBe('back-yard');

		const anon = yardOf(ingestGeojson(collection([polygon('lawn', LON0, LAT0)])));
		expect(anon.id).toBe('imported-geojson');
	});
});

describe('ingestGeojson — what it had to assume', () => {
	it('notes the flow and soil it could not know', () => {
		const result = ingestGeojson(collection([polygon('lawn', LON0, LAT0)]));
		if (!result.ok) throw new Error(result.error.message);

		expect(result.yard.supplyLpm).toBe(DEFAULT_SUPPLY_LPM);
		expect(result.yard.soil).toBe('loam');
		expect(result.notes.some((n) => n.includes('liters/minute'))).toBe(true);
		expect(result.notes.some((n) => n.includes('loam'))).toBe(true);
	});

	it('guesses the tap from a building corner and says so', () => {
		const result = ingestGeojson(
			collection([polygon('lawn', LON0, LAT0), polygon('structure', LON0 + 2 * D_LON, LAT0)])
		);
		const yard = yardOf(result);

		expect(result.ok && result.notes.some((n) => n.includes('corner of a building'))).toBe(true);
		expect(yard.plots.some((p) => p.kind === 'structure')).toBe(true);
		// A structure ring vertex, not the middle of the yard.
		expect(
			plot(yard, 'structure').ring.some(
				(v) => Math.abs(v[0] - yard.poc[0]) < 1e-9 && Math.abs(v[1] - yard.poc[1]) < 1e-9
			)
		).toBe(true);
	});

	it('falls back to the yard center when nothing is a building', () => {
		const result = ingestGeojson(collection([polygon('lawn', LON0, LAT0)]));
		const yard = yardOf(result);

		expect(yard.poc[0]).toBeCloseTo(yard.size[0] / 2, 6);
		expect(yard.poc[1]).toBeCloseTo(yard.size[1] / 2, 6);
		expect(result.ok && result.notes.some((n) => n.includes('middle of the yard'))).toBe(true);
	});

	it('skips features with an unknown or missing kind, with a note', () => {
		const mystery = {
			type: 'Feature',
			properties: { kind: 'swimming-pool' },
			geometry: { type: 'Polygon', coordinates: [square(LON0 + 3 * D_LON, LAT0)] }
		};
		const nameless = {
			type: 'Feature',
			properties: {},
			geometry: { type: 'Polygon', coordinates: [square(LON0 + 6 * D_LON, LAT0)] }
		};
		const result = ingestGeojson(collection([polygon('lawn', LON0, LAT0), mystery, nameless]));
		const yard = yardOf(result);

		expect(yard.plots).toHaveLength(1);
		expect(result.ok && result.notes.some((n) => n.includes('skipped 2 shapes'))).toBe(true);
		// The skipped squares are gone, so they do not stretch the yard either.
		expect(yard.size[0]).toBeCloseTo(12, 4);
	});
});

describe('ingestGeojson — malformed input never throws', () => {
	it('reports invalid JSON as not-json', () => {
		const result = ingestGeojson('{ this is not json');
		expect(result.ok).toBe(false);
		expect(!result.ok && result.error.code).toBe('not-json');
		expect(!result.ok && result.error.message.length > 0).toBe(true);
	});

	it('reports a bare Feature as not-feature-collection', () => {
		const result = ingestGeojson(JSON.stringify(polygon('lawn', LON0, LAT0)));
		expect(!result.ok && result.error.code).toBe('not-feature-collection');
	});

	it('reports a MultiPolygon as bad-geometry', () => {
		const multi = {
			type: 'Feature',
			properties: { kind: 'lawn' },
			geometry: { type: 'MultiPolygon', coordinates: [[square(LON0, LAT0)]] }
		};
		const result = ingestGeojson(collection([multi]));
		expect(!result.ok && result.error.code).toBe('bad-geometry');
		expect(!result.ok && result.error.message.includes('MultiPolygon')).toBe(true);
	});

	it('reports a ring with non-numeric coordinates as bad-geometry', () => {
		const bad = {
			type: 'Feature',
			properties: { kind: 'lawn' },
			geometry: {
				type: 'Polygon',
				coordinates: [
					[
						[LON0, LAT0],
						['x', LAT0],
						[LON0, LAT0 + D_LAT]
					]
				]
			}
		};
		expect(!ingestGeojson(collection([bad])).ok).toBe(true);
		const result = ingestGeojson(collection([bad]));
		expect(!result.ok && result.error.code).toBe('bad-geometry');
	});

	it('reports a collection with no usable polygons as no-plots', () => {
		const result = ingestGeojson(collection([point('poc', LON0, LAT0)]));
		expect(!result.ok && result.error.code).toBe('no-plots');
	});

	it('survives an empty feature list and non-object input', () => {
		expect(!ingestGeojson(collection([])).ok).toBe(true);
		expect(!ingestGeojson('null').ok).toBe(true);
		expect(!ingestGeojson('[]').ok).toBe(true);
		expect(!ingestGeojson('"hello"').ok).toBe(true);
	});
});

describe('ingestGeojson — keep-outs', () => {
	it('flags a plot of any kind that says keepOut', () => {
		const yard = yardOf(
			ingestGeojson(
				collection([
					polygon('lawn', LON0, LAT0, { id: 'future-pool', keepOut: true }),
					polygon('lawn', LON0 + D_LON * 2, LAT0, { id: 'plain' })
				])
			)
		);
		const byId = new Map(yard.plots.map((p) => [p.id, p]));
		expect(byId.get('future-pool')!.keepOut).toBe(true);
		expect(byId.get('plain')!.keepOut).toBeUndefined();
		expect(yard.keepOuts).toBeUndefined();
	});

	it('reads the string and number spellings of yes', () => {
		const yard = yardOf(
			ingestGeojson(
				collection([
					polygon('lawn', LON0, LAT0, { id: 'a', keepOut: 'yes' }),
					polygon('lawn', LON0 + D_LON * 2, LAT0, { id: 'b', keepOut: 1 }),
					polygon('lawn', LON0 + D_LON * 4, LAT0, { id: 'c', keepOut: 'no' })
				])
			)
		);
		const byId = new Map(yard.plots.map((p) => [p.id, p]));
		expect(byId.get('a')!.keepOut).toBe(true);
		expect(byId.get('b')!.keepOut).toBe(true);
		expect(byId.get('c')!.keepOut).toBeUndefined();
	});

	it('keeps a kind-less polygon marked keepOut as a standalone area', () => {
		const result = ingestGeojson(
			collection([
				polygon('lawn', LON0, LAT0, { id: 'lawn' }),
				polygon('septic-field', LON0 + D_LON * 2, LAT0, { keepOut: true })
			])
		);
		const yard = yardOf(result);
		expect(yard.plots.map((p) => p.id)).toEqual(['lawn']);
		expect(yard.keepOuts).toHaveLength(1);
		expect(ringArea(yard.keepOuts![0])).toBeCloseTo(100, 1);
		// Kept, not skipped for having no kind.
		if (!result.ok) throw new Error(result.error.message);
		expect(result.notes.some((n) => n.includes('no kind'))).toBe(false);
	});

	it('still refuses a file whose only polygons are keep-outs', () => {
		const result = ingestGeojson(collection([polygon('nothing', LON0, LAT0, { keepOut: true })]));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('no-plots');
	});
});
