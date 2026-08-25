/**
 * Read a yard out of a walked GPS track.
 *
 * Walking a property with a phone is the other cheap way to describe it, and
 * what comes back is WGS84 GeoJSON — longitude/latitude in degrees, north up.
 * This module projects that into the canonical `Yard` (meters, x right,
 * y DOWN; see ../types.ts). It is pure, framework-free TS: no DOM, no
 * dependency, and it never throws — every failure comes back as `ok: false`.
 *
 * What it accepts
 * - A `FeatureCollection`. A bare `Feature`, a naked geometry, or anything
 *   else is `not-feature-collection`.
 * - `Polygon` features become plots: the EXTERIOR ring only (holes are
 *   ignored), with GeoJSON's repeated closing vertex dropped — our `Ring` is
 *   not closed.
 * - `Point` features are markers; a Point carrying `properties.kind === 'poc'`
 *   or `properties.poc` places the tap. Either spelling works, so a yard whose
 *   tap has been moved can be written back with a plain flag on the feature
 *   that was already there and read again with the tap where it was left.
 * - Any other geometry type (`MultiPolygon`, `LineString`, …) is
 *   `bad-geometry`, as is a ring that is too short or carries a coordinate
 *   that is not a finite number.
 * - `properties.kind` maps straight to `PlotKind`
 *   (`lawn|bed|tree-well|structure|paving`). A feature whose kind is missing
 *   or unrecognized is skipped with a note. No polygons at all → `no-plots`.
 * - `properties.keepOut` says never trench here. On a polygon with a kind it
 *   sets `Plot.keepOut`, whatever the kind; on a polygon with no kind the
 *   ring is kept as a bare `Yard.keepOuts` area instead of being skipped.
 *   `true`, `"true"`, `"yes"` and `1` all mean yes; anything else means no.
 *
 * Projection — equirectangular about the collection centroid
 *   With `φ0, λ0` the mean latitude/longitude (radians) over every coordinate
 *   this module keeps, and `R = 6371000` m:
 *
 *     x =  R·(λ − λ0)·cos(φ0)
 *     y = −R·(φ − φ0)
 *
 *   The y is NEGATED because plan-space y points DOWN and latitude points up.
 *   Over one property the distortion is far below the accuracy of the phone
 *   that drew it, so no fancier projection earns its keep here.
 *
 * Framing
 *   After projecting, everything is translated so the feature bounding box's
 *   min corner sits at `(1, 1)`, and `yard.size` is the bbox plus 2 m — a 1 m
 *   margin all the way around.
 *
 * A GPS trace cannot know the tap's flow or the dirt, so `supplyLpm: 30` and
 * `soil: 'loam'` are assumed, each with its own note. Nothing is silent.
 */
import type { Plot, PlotKind, Ring, Vec2, Yard } from '../types';

export type GeojsonIngestErrorCode =
	'not-json' | 'not-feature-collection' | 'bad-geometry' | 'no-plots';

export interface GeojsonIngestError {
	code: GeojsonIngestErrorCode;
	message: string;
}

export type GeojsonIngestResult =
	{ ok: true; yard: Yard; notes: string[] } | { ok: false; error: GeojsonIngestError };

/** Earth radius used by the projection, meters. */
export const EARTH_RADIUS_M = 6371000;

/** Default flow at the tap, Lpm — a GPS trace can't tell us, so we assume and note it. */
export const DEFAULT_SUPPLY_LPM = 30;

/** Margin left around the walked features on every side, meters. */
export const MARGIN_M = 1;

const KINDS: readonly PlotKind[] = ['lawn', 'bed', 'tree-well', 'structure', 'paving'];

const KIND_LABEL: Readonly<Record<PlotKind, string>> = {
	lawn: 'Lawn',
	bed: 'Bed',
	'tree-well': 'Tree well',
	structure: 'Structure',
	paving: 'Paving'
};

const fail = (code: GeojsonIngestErrorCode, message: string): GeojsonIngestResult => ({
	ok: false,
	error: { code, message }
});

/**
 * Parse a WGS84 GeoJSON FeatureCollection into a `Yard`.
 *
 * Returns `{ ok: false, error }` for anything it cannot read — it never throws.
 */
export function ingestGeojson(json: string): GeojsonIngestResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch (e) {
		return fail('not-json', `this is not valid JSON: ${(e as Error)?.message ?? e}`);
	}
	try {
		return read(parsed);
	} catch (e) {
		// A reader bug must still look like bad input to the caller.
		return fail('bad-geometry', `could not read this map: ${(e as Error)?.message ?? e}`);
	}
}

// ---------------------------------------------------------------------------
// Poking at untyped JSON
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** A `[lon, lat]` pair, degrees, straight out of the file. */
type LonLat = readonly [number, number];

function readPosition(v: unknown): LonLat | null {
	if (!Array.isArray(v) || v.length < 2) return null;
	const lon = v[0];
	const lat = v[1];
	if (typeof lon !== 'number' || typeof lat !== 'number') return null;
	if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
	return [lon, lat];
}

/** Our `Ring` convention: the first vertex is NOT repeated at the end. */
function dropClosingVertex(ring: LonLat[]): LonLat[] {
	const out = ring.slice();
	while (out.length > 3) {
		const first = out[0];
		const last = out[out.length - 1];
		if (first[0] === last[0] && first[1] === last[1]) out.pop();
		else break;
	}
	return out;
}

function textOf(v: unknown): string | null {
	if (typeof v === 'string' && v.trim()) return v.trim();
	if (typeof v === 'number' && Number.isFinite(v)) return String(v);
	return null;
}

function kindOf(props: Json): PlotKind | null {
	const raw = props.kind;
	if (typeof raw !== 'string') return null;
	const k = raw.trim().toLowerCase();
	return (KINDS as readonly string[]).includes(k) ? (k as PlotKind) : null;
}

/** A JSON boolean flag, tolerant of the string and number spellings of yes. */
function flagOf(v: unknown): boolean {
	if (typeof v === 'boolean') return v;
	if (typeof v === 'number') return v === 1;
	if (typeof v === 'string') return ['true', 'yes', '1'].includes(v.trim().toLowerCase());
	return false;
}

// ---------------------------------------------------------------------------
// The read itself
// ---------------------------------------------------------------------------

/** One feature we decided to keep, still in lon/lat degrees. */
interface Kept {
	kind: PlotKind | null;
	isPoc: boolean;
	/** A kind-less polygon kept only because it is marked off limits. */
	keepOutOnly: boolean;
	keepOut: boolean;
	ring: LonLat[];
	id: string | null;
	name: string | null;
}

function read(root: unknown): GeojsonIngestResult {
	if (!isObject(root) || root.type !== 'FeatureCollection' || !Array.isArray(root.features)) {
		const saw = isObject(root) ? textOf(root.type) : null;
		return fail(
			'not-feature-collection',
			`this needs to be a GeoJSON FeatureCollection${saw ? `, not a ${saw}` : ''}`
		);
	}

	const notes: string[] = [];
	const kept: Kept[] = [];
	let skipped = 0;

	for (const [i, raw] of root.features.entries()) {
		if (!isObject(raw) || raw.type !== 'Feature') {
			return fail('bad-geometry', `feature ${i} is not a GeoJSON Feature`);
		}
		const geometry = raw.geometry;
		if (!isObject(geometry)) {
			return fail('bad-geometry', `feature ${i} has no geometry`);
		}
		const props = isObject(raw.properties) ? raw.properties : {};
		const kind = kindOf(props);
		const isPoc =
			(typeof props.kind === 'string' && props.kind.trim().toLowerCase() === 'poc') ||
			flagOf(props.poc);
		const keepOut = flagOf(props.keepOut);
		const id = textOf(raw.id) ?? textOf(props.id);
		const name = textOf(props.name);

		if (geometry.type === 'Polygon') {
			const rings = geometry.coordinates;
			if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0])) {
				return fail('bad-geometry', `feature ${i} is a Polygon with no exterior ring`);
			}
			const ring: LonLat[] = [];
			for (const p of rings[0] as unknown[]) {
				const pos = readPosition(p);
				if (!pos) {
					return fail(
						'bad-geometry',
						`feature ${i} has a ring vertex that is not a [longitude, latitude] pair of numbers`
					);
				}
				ring.push(pos);
			}
			const open = dropClosingVertex(ring);
			if (open.length < 3) {
				return fail('bad-geometry', `feature ${i} traced fewer than 3 corners`);
			}
			if (!kind && !keepOut) {
				skipped++;
				continue;
			}
			// A kind-less polygon marked off limits is ground that belongs to no
			// plot: we keep the ring and nothing else about it.
			kept.push({
				kind,
				isPoc: false,
				keepOutOnly: kind === null,
				keepOut,
				ring: open,
				id,
				name
			});
			continue;
		}

		if (geometry.type === 'Point') {
			const pos = readPosition(geometry.coordinates);
			if (!pos) {
				return fail(
					'bad-geometry',
					`feature ${i} is a Point whose coordinates are not a [longitude, latitude] pair of numbers`
				);
			}
			if (!isPoc) {
				skipped++;
				continue;
			}
			kept.push({
				kind: null,
				isPoc: true,
				keepOutOnly: false,
				keepOut: false,
				ring: [pos],
				id,
				name
			});
			continue;
		}

		return fail(
			'bad-geometry',
			`feature ${i} is a ${textOf(geometry.type) ?? 'nameless geometry'} — only Polygon and Point are read`
		);
	}

	if (skipped > 0) {
		notes.push(
			skipped === 1
				? 'skipped a shape with no kind on it'
				: `skipped ${skipped} shapes with no kind on them`
		);
	}
	if (!kept.some((k) => k.kind !== null)) {
		return fail(
			'no-plots',
			'found no polygons with a kind of lawn, bed, tree-well, structure or paving'
		);
	}

	// Projection centre: the mean of every coordinate we kept.
	let sumLon = 0,
		sumLat = 0,
		count = 0;
	for (const k of kept) {
		for (const [lon, lat] of k.ring) {
			sumLon += lon;
			sumLat += lat;
			count++;
		}
	}
	const lambda0 = (sumLon / count) * (Math.PI / 180);
	const phi0 = (sumLat / count) * (Math.PI / 180);
	const cosPhi0 = Math.cos(phi0);
	const project = ([lon, lat]: LonLat): Vec2 => [
		EARTH_RADIUS_M * (lon * (Math.PI / 180) - lambda0) * cosPhi0,
		// y NEGATED: plan-space y points down, latitude points up.
		-EARTH_RADIUS_M * (lat * (Math.PI / 180) - phi0)
	];

	const projected = kept.map((k) => ({ ...k, ring: k.ring.map(project) }));

	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	for (const p of projected) {
		for (const [x, y] of p.ring) {
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
	}
	const shift = ([x, y]: Vec2): Vec2 => [x - minX + MARGIN_M, y - minY + MARGIN_M];
	const size: Vec2 = [maxX - minX + 2 * MARGIN_M, maxY - minY + 2 * MARGIN_M];

	const plots: Plot[] = [];
	const keepOuts: Ring[] = [];
	let poc: Vec2 | null = null;
	const counts: Record<string, number> = {};
	for (const p of projected) {
		const ring: Ring = p.ring.map(shift);
		if (p.isPoc) {
			if (poc === null) poc = ring[0];
			continue;
		}
		if (p.keepOutOnly) {
			keepOuts.push(ring);
			continue;
		}
		const kind = p.kind as PlotKind;
		counts[kind] = (counts[kind] ?? 0) + 1;
		const label = `${KIND_LABEL[kind]} ${counts[kind]}`;
		const plot: Plot = {
			id: p.id ?? `${kind}-${counts[kind]}`,
			name: p.name ?? p.id ?? label,
			kind,
			ring
		};
		if (p.keepOut) plot.keepOut = true;
		plots.push(plot);
	}

	if (poc === null) {
		poc = guessPoc(plots, size);
		notes.push(
			plots.some((p) => p.kind === 'structure')
				? 'guessed the tap: the corner of a building nearest the property edge — drop a point with kind "poc" to place it exactly'
				: 'guessed the tap: the middle of the yard, since nothing here is a building — drop a point with kind "poc" to place it exactly'
		);
	}

	notes.push(`assumed ${DEFAULT_SUPPLY_LPM} liters/minute at the tap — measure yours and set it`);
	notes.push('assumed loam soil — set it if you know the dirt');

	const id = textOf(root.name) ?? 'imported-geojson';
	const yard: Yard = {
		id,
		name: id,
		size,
		plots,
		poc,
		supplyLpm: DEFAULT_SUPPLY_LPM,
		soil: 'loam'
	};
	if (keepOuts.length > 0) yard.keepOuts = keepOuts;
	return { ok: true, yard, notes };
}

/**
 * Where the tap probably is: the structure vertex closest to the walked
 * bounding box's edge — a spigot hangs off the house wall facing the street.
 * Ties break to the lowest x, then the lowest y, so one file always reads the
 * same way.
 */
function guessPoc(plots: Plot[], size: Vec2): Vec2 {
	// The features sit inset by MARGIN_M on every side; that inset rectangle is
	// the walked bounding box.
	const lo = MARGIN_M;
	const hiX = size[0] - MARGIN_M;
	const hiY = size[1] - MARGIN_M;
	const EPS = 1e-9;
	let best: Vec2 | null = null;
	let bestD = Infinity;
	for (const plot of plots) {
		if (plot.kind !== 'structure') continue;
		for (const v of plot.ring) {
			const d = Math.min(v[0] - lo, v[1] - lo, hiX - v[0], hiY - v[1]);
			const closer = d < bestD - EPS;
			const tied = best !== null && Math.abs(d - bestD) <= EPS;
			const betterCorner =
				tied &&
				best !== null &&
				(v[0] < best[0] - EPS || (Math.abs(v[0] - best[0]) <= EPS && v[1] < best[1] - EPS));
			if (closer || betterCorner) {
				best = [v[0], v[1]];
				bestD = Math.min(bestD, d);
			}
		}
	}
	return best ?? [size[0] / 2, size[1] / 2];
}
