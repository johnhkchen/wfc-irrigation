/**
 * Read a yard out of a drawing.
 *
 * Hand-drawn or LLM-drawn SVG is the cheapest way to describe a property, so
 * this module turns one into the canonical `Yard` (meters, y-down — SVG space
 * already is; see ../types.ts). It is pure, framework-free TS: no DOM, no
 * `DOMParser`, no dependency. What it accepts is deliberately small — a
 * regex/state-machine extractor over a handful of shapes, not an SVG engine.
 *
 * Accepted elements
 * - `<rect>` (x, y default to 0)
 * - `<polygon>` (`points`)
 * - `<circle>` (approximated as a 16-vertex ring)
 * - `<path>` whose `d` uses only ABSOLUTE `M` / `L` / `Z`. Any other command,
 *   lowercase (relative) forms included, is a `bad-shape` error naming it.
 * Everything else in the file is ignored.
 *
 * Fill-color legend (used when a shape carries no `data-kind`; exact hex,
 * case-insensitive, `#abc` shorthand expanded):
 * - `#4caf50` → lawn
 * - `#8d6e63` → bed
 * - `#2e7d32` → tree-well
 * - `#9e9e9e` → structure
 * - `#bdbdbd` → paving
 * A shape with neither a `data-kind` nor a legend fill is skipped with a note —
 * unless it carries `data-keep-out`, which makes it a standalone keep-out.
 *
 * Keep-outs (never trench here)
 * - `data-keep-out` on a shape that IS a plot sets `Plot.keepOut`, whatever
 *   its kind: a lawn corner kept clear reads the same as a deck.
 * - `data-keep-out` on a shape with no kind becomes a bare `Yard.keepOuts`
 *   ring — the septic field, the easement, ground that is nobody's plot.
 * - The attribute is a flag: present means yes, `data-keep-out="false"`
 *   (or `"0"` or `"no"`) means no.
 *
 * Scale and placement
 * - `viewBox` units are meters unless the root `<svg>` carries
 *   `data-meters-per-unit="<number>"`, which multiplies every coordinate and
 *   the yard size.
 * - Coordinates are translated by −viewBox min-x/min-y, so the yard spans
 *   [0,w] x [0,h] and `yard.size` is the scaled viewBox size.
 *
 * The tap (POC)
 * - A shape carrying `data-poc` marks it: the POC is that shape's center, and
 *   the shape itself is consumed as a marker rather than becoming a plot.
 * - Otherwise the POC is guessed — the structure-plot ring vertex nearest the
 *   yard's bounding rectangle perimeter (ties: lowest x, then lowest y), or
 *   the yard center when nothing is a structure — and a note says so.
 *
 * A drawing cannot know the tap's flow or the dirt, so `supplyLpm: 30` and
 * `soil: 'loam'` are assumed, each with its own note. Nothing is silent.
 *
 * Malformed input never throws: every failure comes back as `ok: false`.
 */
import type { Plot, PlotKind, Ring, Vec2, Yard } from '../types';

export type SvgIngestErrorCode = 'not-svg' | 'no-viewbox' | 'bad-shape' | 'no-plots';

export interface SvgIngestError {
	code: SvgIngestErrorCode;
	message: string;
}

export type SvgIngestResult =
	{ ok: true; yard: Yard; notes: string[] } | { ok: false; error: SvgIngestError };

/** Default flow at the tap, Lpm — a drawing can't tell us, so we assume and note it. */
export const DEFAULT_SUPPLY_LPM = 30;

/** Fill colors we read as plot kinds. Lowercase 6-digit hex. */
export const FILL_LEGEND: Readonly<Record<string, PlotKind>> = {
	'#4caf50': 'lawn',
	'#8d6e63': 'bed',
	'#2e7d32': 'tree-well',
	'#9e9e9e': 'structure',
	'#bdbdbd': 'paving'
};

/** Vertices used to approximate a `<circle>`. */
const CIRCLE_STEPS = 16;

const KINDS: readonly PlotKind[] = ['lawn', 'bed', 'tree-well', 'structure', 'paving'];

const KIND_LABEL: Readonly<Record<PlotKind, string>> = {
	lawn: 'Lawn',
	bed: 'Bed',
	'tree-well': 'Tree well',
	structure: 'Structure',
	paving: 'Paving'
};

const fail = (code: SvgIngestErrorCode, message: string): SvgIngestResult => ({
	ok: false,
	error: { code, message }
});

/**
 * Parse an SVG drawing into a `Yard`.
 *
 * Returns `{ ok: false, error }` for anything it cannot read — it never throws.
 */
export function ingestSvg(svg: string): SvgIngestResult {
	try {
		return read(svg);
	} catch (e) {
		// A parser bug must still look like bad input to the caller.
		return fail('bad-shape', `could not read this drawing: ${(e as Error)?.message ?? e}`);
	}
}

// ---------------------------------------------------------------------------
// Tag / attribute scanning
// ---------------------------------------------------------------------------

type Attrs = Record<string, string>;

const ATTR_RE = /([A-Za-z_:][-\w:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;

function parseAttrs(source: string): Attrs {
	const out: Attrs = {};
	ATTR_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ATTR_RE.exec(source))) {
		out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? '');
	}
	return out;
}

function decodeEntities(s: string): string {
	return s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

/** Numbers out of a whitespace/comma-separated list. */
function numbers(s: string): number[] {
	const out: number[] = [];
	const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(s))) out.push(Number(m[0]));
	return out;
}

function num(attrs: Attrs, name: string, fallback: number): number {
	const raw = attrs[name];
	if (raw === undefined) return fallback;
	const v = Number(raw.trim());
	return Number.isFinite(v) ? v : NaN;
}

// ---------------------------------------------------------------------------
// Kind
// ---------------------------------------------------------------------------

function normalizeHex(raw: string): string | null {
	const s = raw.trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
	return null;
}

/** The `fill` attribute, or a `fill:` declaration inside `style`. */
function fillOf(attrs: Attrs): string | null {
	if (attrs.fill !== undefined) return normalizeHex(attrs.fill);
	const style = attrs.style;
	if (style === undefined) return null;
	const m = /(?:^|;)\s*fill\s*:\s*([^;]+)/i.exec(style);
	return m ? normalizeHex(m[1]) : null;
}

function kindOf(attrs: Attrs): PlotKind | null {
	const declared = attrs['data-kind']?.trim().toLowerCase();
	if (declared && (KINDS as readonly string[]).includes(declared)) return declared as PlotKind;
	const hex = fillOf(attrs);
	return hex ? (FILL_LEGEND[hex] ?? null) : null;
}

/** Words that turn a `data-` flag OFF; anything else present turns it on. */
const NEGATIVE = new Set(['false', '0', 'no', 'off']);

/** Is a boolean `data-` attribute set? Absent is no, present is yes. */
function flagOf(attrs: Attrs, name: string): boolean {
	const raw = attrs[name];
	if (raw === undefined) return false;
	return !NEGATIVE.has(raw.trim().toLowerCase());
}

// ---------------------------------------------------------------------------
// Shapes → rings (in raw viewBox units)
// ---------------------------------------------------------------------------

type ShapeOutcome = { ring: Ring } | { bad: string };

function rectRingOf(a: Attrs): ShapeOutcome {
	const x = num(a, 'x', 0);
	const y = num(a, 'y', 0);
	const w = num(a, 'width', NaN);
	const h = num(a, 'height', NaN);
	if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
		return { bad: '<rect> needs finite, positive width and height' };
	}
	return {
		ring: [
			[x, y],
			[x + w, y],
			[x + w, y + h],
			[x, y + h]
		]
	};
}

function circleRingOf(a: Attrs): ShapeOutcome {
	const cx = num(a, 'cx', 0);
	const cy = num(a, 'cy', 0);
	const r = num(a, 'r', NaN);
	if (![cx, cy, r].every(Number.isFinite) || r <= 0) {
		return { bad: '<circle> needs a finite, positive r' };
	}
	const ring: Ring = [];
	for (let i = 0; i < CIRCLE_STEPS; i++) {
		const t = (i / CIRCLE_STEPS) * Math.PI * 2;
		ring.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
	}
	return { ring };
}

function polygonRingOf(a: Attrs): ShapeOutcome {
	const pts = numbers(a.points ?? '');
	if (pts.length < 6 || pts.length % 2 !== 0) {
		return { bad: '<polygon> needs at least 3 x,y pairs in points' };
	}
	const ring: Ring = [];
	for (let i = 0; i < pts.length; i += 2) ring.push([pts[i], pts[i + 1]]);
	return { ring: dropClosingVertex(ring) };
}

/** Absolute M/L/Z only — anything else is named back to the caller. */
function pathRingOf(a: Attrs): ShapeOutcome {
	const d = a.d ?? '';
	const ring: Ring = [];
	const token = /([A-Za-z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
	let cmd = '';
	let pending: number[] = [];
	let m: RegExpExecArray | null;
	const flush = (): string | null => {
		if (cmd === 'M' || cmd === 'L') {
			if (pending.length === 0 || pending.length % 2 !== 0) {
				return `<path> command "${cmd}" needs x,y pairs`;
			}
			for (let i = 0; i < pending.length; i += 2) ring.push([pending[i], pending[i + 1]]);
		}
		pending = [];
		return null;
	};
	while ((m = token.exec(d))) {
		if (m[1]) {
			const c = m[1];
			const bad = flush();
			if (bad) return { bad };
			if (c !== 'M' && c !== 'L' && c !== 'Z') {
				return {
					bad: `<path> uses unsupported command "${c}" — only absolute M, L and Z are read`
				};
			}
			cmd = c === 'Z' ? '' : c;
		} else {
			if (!cmd) return { bad: '<path> has coordinates before any M or L command' };
			pending.push(Number(m[2]));
		}
	}
	const bad = flush();
	if (bad) return { bad };
	if (ring.length < 3) return { bad: '<path> traced fewer than 3 points' };
	return { ring: dropClosingVertex(ring) };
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

function ringOf(tag: string, attrs: Attrs): ShapeOutcome {
	switch (tag) {
		case 'rect':
			return rectRingOf(attrs);
		case 'circle':
			return circleRingOf(attrs);
		case 'polygon':
			return polygonRingOf(attrs);
		default:
			return pathRingOf(attrs);
	}
}

function ringMean(ring: Ring): Vec2 {
	let x = 0,
		y = 0;
	for (const p of ring) {
		x += p[0];
		y += p[1];
	}
	return [x / ring.length, y / ring.length];
}

// ---------------------------------------------------------------------------
// The read itself
// ---------------------------------------------------------------------------

function read(svg: string): SvgIngestResult {
	if (typeof svg !== 'string' || !/<svg[\s>]/i.test(svg)) {
		return fail('not-svg', 'this does not look like an SVG document: no <svg> element found');
	}
	// Comments can hold anything; they are not drawing.
	const body = svg.replace(/<!--[\s\S]*?-->/g, '');

	const rootMatch = /<svg\b([^>]*)>/i.exec(body);
	if (!rootMatch) return fail('not-svg', 'the <svg> element is not a well-formed tag');
	const root = parseAttrs(rootMatch[1]);

	const view = numbers(root.viewbox ?? '');
	if (
		!root.viewbox ||
		view.length !== 4 ||
		!view.every(Number.isFinite) ||
		view[2] <= 0 ||
		view[3] <= 0
	) {
		return fail(
			'no-viewbox',
			'the root <svg> needs a viewBox of four numbers with positive width and height'
		);
	}
	const [minX, minY, viewW, viewH] = view;

	const notes: string[] = [];
	let scale = 1;
	if (root['data-meters-per-unit'] !== undefined) {
		const s = Number(root['data-meters-per-unit'].trim());
		if (Number.isFinite(s) && s > 0) scale = s;
		else notes.push('ignored an unreadable data-meters-per-unit and read the viewBox as meters');
	}

	const size: Vec2 = [viewW * scale, viewH * scale];
	const place = (p: Vec2): Vec2 => [(p[0] - minX) * scale, (p[1] - minY) * scale];

	const plots: Plot[] = [];
	const keepOuts: Ring[] = [];
	let poc: Vec2 | null = null;
	let skipped = 0;
	const counts: Record<string, number> = {};

	const tagRe = /<(rect|circle|polygon|path)\b([^>]*)>/gi;
	let t: RegExpExecArray | null;
	while ((t = tagRe.exec(body))) {
		const tag = t[1].toLowerCase();
		const attrs = parseAttrs(t[2]);
		const isPoc = attrs['data-poc'] !== undefined;
		const kind = kindOf(attrs);
		const keepOut = flagOf(attrs, 'data-keep-out');
		if (!isPoc && !kind && !keepOut) {
			skipped++;
			continue;
		}

		const shape = ringOf(tag, attrs);
		if ('bad' in shape) return fail('bad-shape', shape.bad);
		const ring = shape.ring.map(place);

		if (isPoc && poc === null) poc = ringMean(ring);
		if (!kind) {
			// Marked off limits and nothing else: ground that belongs to no plot.
			if (keepOut && !isPoc) keepOuts.push(ring);
			continue;
		}

		counts[kind] = (counts[kind] ?? 0) + 1;
		const label = `${KIND_LABEL[kind]} ${counts[kind]}`;
		const plot: Plot = {
			id: attrs.id?.trim() || `${kind}-${counts[kind]}`,
			name: attrs['data-name']?.trim() || attrs.id?.trim() || label,
			kind,
			ring
		};
		if (keepOut) plot.keepOut = true;
		plots.push(plot);
	}

	if (skipped > 0) {
		notes.push(
			skipped === 1 ? 'skipped a shape with no kind' : `skipped ${skipped} shapes with no kind`
		);
	}
	if (plots.length === 0) {
		return fail('no-plots', 'found no shapes with a data-kind or a legend fill color');
	}

	if (poc === null) {
		poc = guessPoc(plots, size);
		notes.push(
			plots.some((p) => p.kind === 'structure')
				? 'guessed the tap: the corner of a building nearest the property edge — mark one with data-poc to place it exactly'
				: 'guessed the tap: the middle of the yard, since nothing here is a building — mark one with data-poc to place it exactly'
		);
	}

	notes.push(`assumed ${DEFAULT_SUPPLY_LPM} liters/minute at the tap — measure yours and set it`);
	notes.push('assumed loam soil — set it if you know the dirt');

	const id = root.id?.trim() || 'imported-svg';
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
 * Where the tap probably is: the structure vertex closest to the property
 * edge — a spigot hangs off the house wall facing the street. Ties break to
 * the lowest x, then the lowest y, so one drawing always reads the same way.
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
