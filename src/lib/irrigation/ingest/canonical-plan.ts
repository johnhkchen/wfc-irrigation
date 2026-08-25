/**
 * Read a yard out of a scanned drawing (canonical-plan-v0).
 *
 * Plantastic's scanner traces a sketch and hands back canonical-plan-v0: a bag
 * of geometry, a bag of semantics saying what each piece of geometry *means*,
 * and the units the drawing was measured in. This module turns one into the
 * canonical `Yard` (meters, y-down — see ../types.ts). It is pure,
 * framework-free TS with no dependency on the scanner's own types: the shapes
 * below are a minimal structural transcription of what we actually read.
 *
 * The drawing frame is treated as y-down, same as ours, so nothing is flipped.
 *
 * What each semantic becomes
 * - `bed` → a bed plot, `structure` → a structure plot, `path` → a paving plot.
 *   A semantic's outline is the exterior ring of its first Polygon geometry.
 * - `boundary` → not a plot: it is the property line, so its bounding box sets
 *   `yard.size` and everything is translated so the yard starts at [0, 0].
 *   With no boundary drawn, the yard is the bounding box of every plot plus a
 *   1 m margin on each side, and a note says so.
 * - `water` → where the tap is. A Point geometry is the spot itself; a Polygon
 *   contributes its centroid. The first one wins and any extras are noted.
 *   With no water drawn, the tap is guessed the way a spigot usually hangs:
 *   the building corner nearest the property edge, or the middle of the yard.
 * - `planting` → counted into a single note; we don't plant anything yet.
 * - A semantic's `attributes` carry the flags a kind cannot say. `keep_out`
 *   (`keepOut` is read too) means never trench here: on a bed, building or
 *   path it becomes `Plot.keepOut`; on a semantic that is no plot at all —
 *   `other`, `terrain`, anything unrecognized — its outline is kept as a bare
 *   `Yard.keepOuts` area instead of being noted and dropped.
 * - `terrain`, `other`, and anything unrecognized → one note each, never an
 *   error. Nothing is dropped silently.
 *
 * A drawing cannot know the tap's flow or the dirt, so `supplyLpm: 30` and
 * `soil: 'loam'` are assumed, each with its own note.
 *
 * Malformed input never throws: every failure comes back as `ok: false`.
 */
import { bbox, ringCentroid } from '../geometry';
import type { Plot, PlotKind, Ring, Vec2, Yard } from '../types';

// ---------------------------------------------------------------------------
// The input, structurally
// ---------------------------------------------------------------------------

/** `[x, y]` in the units named by the plan's coordinate system. */
export type PlanPosition = [number, number];

export type PlanGeometryType = 'Point' | 'LineString' | 'Polygon';

/** Point → Position, LineString → Position[], Polygon → Position[][] (first ring exterior). */
export interface PlanGeometryInput {
	id: string;
	type: PlanGeometryType;
	coordinates: unknown;
}

export type PlanSemanticKind =
	'bed' | 'path' | 'planting' | 'boundary' | 'structure' | 'water' | 'terrain' | 'other';

export interface PlanSemanticInput {
	id: string;
	geometry_ids: string[];
	kind: string;
	label?: string;
	/** Free-form flags the scanner carries alongside the kind; see `keep_out`. */
	attributes?: Record<string, unknown>;
}

export type PlanLengthUnit = 'millimeter' | 'centimeter' | 'meter' | 'inch' | 'foot';

export interface CanonicalPlanInput {
	schema_version: string;
	plan_id: string;
	geometry: PlanGeometryInput[];
	semantics: PlanSemanticInput[];
	coordinate_system: { type: string; units: string };
}

// ---------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------

export type CanonicalIngestErrorCode = 'not-json' | 'not-v0' | 'bad-geometry' | 'no-plots';

export interface CanonicalIngestError {
	code: CanonicalIngestErrorCode;
	message: string;
}

export type CanonicalIngestResult =
	{ ok: true; yard: Yard; notes: string[] } | { ok: false; error: CanonicalIngestError };

/** Default flow at the tap, Lpm — a drawing can't tell us, so we assume and note it. */
export const DEFAULT_SUPPLY_LPM = 30;

/** Meters per drawing unit, exact. */
export const UNIT_METERS: Readonly<Record<PlanLengthUnit, number>> = {
	millimeter: 0.001,
	centimeter: 0.01,
	meter: 1,
	inch: 0.0254,
	foot: 0.3048
};

/** Which semantic kinds become plots, and what kind of ground they are. */
const PLOT_KIND: Readonly<Record<string, PlotKind>> = {
	bed: 'bed',
	structure: 'structure',
	path: 'paving'
};

/** Margin around the plots when no property line was drawn, meters per side. */
const NO_BOUNDARY_MARGIN_M = 1;

/**
 * Does a semantic's `attributes` say never trench here? Both spellings are
 * read — the plan format is snake_case, but hand-written plans say `keepOut`.
 */
function keepOutOf(semantic: PlanSemanticInput): boolean {
	const attrs = semantic.attributes;
	if (!isRecord(attrs)) return false;
	const raw = attrs.keep_out ?? attrs.keepOut;
	if (typeof raw === 'boolean') return raw;
	if (typeof raw === 'number') return raw === 1;
	if (typeof raw === 'string') return ['true', 'yes', '1'].includes(raw.trim().toLowerCase());
	return false;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function ingestCanonicalPlan(json: string): CanonicalIngestResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return fail('not-json', 'this file is not JSON we can read');
	}
	try {
		return read(parsed);
	} catch (e) {
		// Belt and braces: this function is a boundary and must never throw.
		return fail('bad-geometry', `could not read this plan: ${String(e)}`);
	}
}

const fail = (code: CanonicalIngestErrorCode, message: string): CanonicalIngestResult => ({
	ok: false,
	error: { code, message }
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function isPosition(v: unknown): v is PlanPosition {
	return (
		Array.isArray(v) &&
		v.length >= 2 &&
		typeof v[0] === 'number' &&
		typeof v[1] === 'number' &&
		Number.isFinite(v[0]) &&
		Number.isFinite(v[1])
	);
}

/** Our `Ring` convention: the first vertex is NOT repeated at the end. */
function dropClosingVertex(ring: Ring): Ring {
	const out = ring.slice();
	while (out.length > 3) {
		const first = out[0];
		const last = out[out.length - 1];
		if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) out.pop();
		else break;
	}
	return out;
}

interface Staged {
	semantic: PlanSemanticInput;
	kind: PlotKind;
	ring: Ring;
	keepOut: boolean;
}

function read(parsed: unknown): CanonicalIngestResult {
	if (!isRecord(parsed) || parsed.schema_version !== 'v0') {
		const got = isRecord(parsed) ? JSON.stringify(parsed.schema_version) : 'nothing';
		return fail('not-v0', `this plan says schema_version ${got}; we can only read 'v0'`);
	}
	const plan = parsed as unknown as CanonicalPlanInput;

	const unitName = isRecord(parsed.coordinate_system)
		? (parsed.coordinate_system as Record<string, unknown>).units
		: undefined;
	if (typeof unitName !== 'string' || !(unitName in UNIT_METERS)) {
		return fail(
			'bad-geometry',
			`this plan is measured in ${JSON.stringify(unitName ?? null)}, which we can't convert — expected millimeter, centimeter, meter, inch or foot`
		);
	}
	const scale = UNIT_METERS[unitName as PlanLengthUnit];

	if (!Array.isArray(plan.geometry)) return fail('bad-geometry', 'this plan has no geometry list');
	if (!Array.isArray(plan.semantics))
		return fail('bad-geometry', 'this plan has no list of what its shapes mean');

	const byId = new Map<string, PlanGeometryInput>();
	for (const g of plan.geometry) {
		if (isRecord(g) && typeof g.id === 'string') byId.set(g.id, g as unknown as PlanGeometryInput);
	}

	const notes: string[] = [];
	const staged: Staged[] = [];
	const keepOuts: Ring[] = [];
	let boundary: Ring | null = null;
	let extraBoundaries = 0;
	let poc: Vec2 | null = null;
	let extraWater = 0;
	let plantings = 0;

	for (const raw of plan.semantics) {
		if (!isRecord(raw)) return fail('bad-geometry', 'a semantic in this plan is not a record');
		const semantic = raw as unknown as PlanSemanticInput;
		const kind = semantic.kind;
		const keepOut = keepOutOf(semantic);

		if (kind === 'planting') {
			plantings += 1;
			continue;
		}

		if (kind === 'water') {
			const spot = waterSpotOf(semantic, byId, scale);
			if (typeof spot === 'string') return fail('bad-geometry', spot);
			if (spot === null) {
				notes.push(`skipped ${nameOf(semantic)} — it has no point or outline to put a tap on`);
				continue;
			}
			if (poc === null) poc = spot;
			else extraWater += 1;
			continue;
		}

		if (kind === 'boundary' || kind in PLOT_KIND) {
			const ring = ringOf(semantic, byId, scale);
			if (typeof ring === 'string') return fail('bad-geometry', ring);
			if (ring === null) {
				notes.push(`skipped ${nameOf(semantic)} — it has no outline`);
				continue;
			}
			if (kind === 'boundary') {
				if (boundary === null) boundary = ring;
				else extraBoundaries += 1;
			} else {
				staged.push({ semantic, kind: PLOT_KIND[kind], ring, keepOut });
			}
			continue;
		}

		// Off limits and not a plot: keep the outline, forget everything else.
		if (keepOut) {
			const ring = ringOf(semantic, byId, scale);
			if (typeof ring === 'string') return fail('bad-geometry', ring);
			if (ring !== null) {
				keepOuts.push(ring);
				continue;
			}
			notes.push(`skipped ${nameOf(semantic)} — it has no outline to keep clear`);
			continue;
		}

		notes.push(`skipped ${nameOf(semantic)}`);
	}

	if (staged.length === 0) {
		return fail('no-plots', 'this plan has no beds, buildings or paths to water around');
	}

	// Where the yard sits, and how big it is.
	const { origin, size } = frameOf(boundary, staged, keepOuts, notes);
	const place = (p: Vec2): Vec2 => [p[0] - origin[0], p[1] - origin[1]];

	const plots: Plot[] = staged.map(({ semantic, kind, ring, keepOut }) => {
		const plot: Plot = {
			id: semantic.id,
			name: semantic.label?.trim() || semantic.id,
			kind,
			ring: ring.map(place)
		};
		if (keepOut) plot.keepOut = true;
		return plot;
	});

	if (extraBoundaries > 0) {
		notes.push(
			extraBoundaries === 1
				? 'used the first property line drawn; ignored 1 more'
				: `used the first property line drawn; ignored ${extraBoundaries} more`
		);
	}
	if (poc !== null) {
		poc = place(poc);
		if (extraWater > 0) {
			notes.push(
				extraWater === 1
					? 'used the first water mark as the tap; ignored 1 more'
					: `used the first water mark as the tap; ignored ${extraWater} more`
			);
		}
	} else {
		poc = guessPoc(plots, size);
		notes.push(
			plots.some((p) => p.kind === 'structure')
				? 'guessed the tap: the corner of a building nearest the property edge — mark one with a water shape to place it exactly'
				: 'guessed the tap: the middle of the yard, since nothing here is a building — mark one with a water shape to place it exactly'
		);
	}

	if (plantings > 0) notes.push(`${plantings} plantings noted, not yet used`);
	notes.push(`assumed ${DEFAULT_SUPPLY_LPM} liters/minute at the tap — measure yours and set it`);
	notes.push('assumed loam soil — set it if you know the dirt');

	const id = typeof plan.plan_id === 'string' && plan.plan_id.trim() ? plan.plan_id.trim() : 'plan';
	const yard: Yard = {
		id,
		name: id,
		size,
		plots,
		poc,
		supplyLpm: DEFAULT_SUPPLY_LPM,
		soil: 'loam'
	};
	if (keepOuts.length > 0) yard.keepOuts = keepOuts.map((ring) => ring.map(place));
	return { ok: true, yard, notes };
}

/** How a skipped semantic reads in a note: kind plus whatever it was called. */
function nameOf(semantic: PlanSemanticInput): string {
	const label = semantic.label?.trim() || semantic.id;
	return `${semantic.kind} '${label}'`;
}

/**
 * A semantic's outline: the exterior ring of its first Polygon geometry,
 * converted to meters. `null` when it has none; a string is an error message.
 */
function ringOf(
	semantic: PlanSemanticInput,
	byId: Map<string, PlanGeometryInput>,
	scale: number
): Ring | null | string {
	for (const gid of idsOf(semantic)) {
		const g = byId.get(gid);
		if (!g || g.type !== 'Polygon') continue;
		const rings = g.coordinates;
		if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0])) {
			return `the outline of ${nameOf(semantic)} is not a polygon`;
		}
		const exterior = rings[0] as unknown[];
		const ring: Ring = [];
		for (const p of exterior) {
			if (!isPosition(p)) return `the outline of ${nameOf(semantic)} has a bad corner`;
			ring.push([p[0] * scale, p[1] * scale]);
		}
		const open = dropClosingVertex(ring);
		if (open.length < 3) return `the outline of ${nameOf(semantic)} has fewer than 3 corners`;
		return open;
	}
	return null;
}

/**
 * Where a water semantic puts the tap: a Point is the spot, a Polygon gives its
 * centroid. `null` when it has neither; a string is an error message.
 */
function waterSpotOf(
	semantic: PlanSemanticInput,
	byId: Map<string, PlanGeometryInput>,
	scale: number
): Vec2 | null | string {
	for (const gid of idsOf(semantic)) {
		const g = byId.get(gid);
		if (!g) continue;
		if (g.type === 'Point') {
			if (!isPosition(g.coordinates)) return `the water mark ${nameOf(semantic)} has a bad point`;
			return [g.coordinates[0] * scale, g.coordinates[1] * scale];
		}
		if (g.type === 'Polygon') {
			const ring = ringOf({ ...semantic, geometry_ids: [gid] }, byId, scale);
			if (typeof ring === 'string') return ring;
			if (ring === null) continue;
			return ringCentroid(ring);
		}
	}
	return null;
}

const idsOf = (semantic: PlanSemanticInput): string[] =>
	Array.isArray(semantic.geometry_ids) ? semantic.geometry_ids : [];

/**
 * The property rectangle: the drawn boundary if there is one, otherwise the
 * plots and keep-outs with a margin of breathing room. Returned as the point that becomes
 * [0, 0] plus the resulting size.
 */
function frameOf(
	boundary: Ring | null,
	staged: Staged[],
	keepOuts: Ring[],
	notes: string[]
): { origin: Vec2; size: Vec2 } {
	if (boundary) {
		const b = bbox(boundary);
		return { origin: b.min, size: [b.w, b.h] };
	}
	// Ground kept clear is part of the property too, so it sizes the yard.
	const all: Ring = [...staged.flatMap((s) => s.ring), ...keepOuts.flat()];
	const b = bbox(all);
	const m = NO_BOUNDARY_MARGIN_M;
	notes.push(
		`no property line drawn — sized the yard to fit everything with ${m} m to spare on each side`
	);
	return { origin: [b.min[0] - m, b.min[1] - m], size: [b.w + 2 * m, b.h + 2 * m] };
}

/**
 * Where the tap probably is: the building corner closest to the property edge —
 * a spigot hangs off the house wall. Ties break to the lowest x, then the
 * lowest y, so one plan always reads the same way.
 */
function guessPoc(plots: Plot[], size: Vec2): Vec2 {
	const [w, h] = size;
	const EPS = 1e-9;
	let best: Vec2 | null = null;
	let bestD = Infinity;
	for (const plot of plots) {
		if (plot.kind !== 'structure') continue;
		for (const v of plot.ring) {
			const d = Math.min(v[0], v[1], w - v[0], h - v[1]);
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
	return best ?? [w / 2, h / 2];
}
