/**
 * The headworks: the assembly that stands between the tap and the yard —
 * the timer on the wall, the backflow preventer, the valve manifold, and the
 * filter-and-pressure-reducer kit each drip zone needs before its first
 * lateral.
 *
 * Every part here already exists somewhere else in the plan. The timer and the
 * solenoids come from `electrical.ts`, the kits from `components.ts` by way of
 * the drip zones, and what each one is *called* comes from the parts list
 * (`bom.ts`) and nowhere else — this module resolves a part to the `item` of
 * the line that buys it, so a glyph on the plan and a row in the shopping list
 * can never drift apart. A part whose line is missing carries no `bomItem`
 * rather than inventing one.
 *
 * The layout is a strip in its own units — one unit is one glyph box — so the
 * same assembly draws at the tap on the big plan and across the top of a
 * printed station card without being laid out twice. `placeHeadworks` is the
 * one place that turns those units into plan meters.
 *
 * Flow order is the safety order of `CONTROL_ZONE_STAGE_ORDER` and never
 * moves: backflow first, then the valve, then filter, then regulator.
 *
 * Units follow types.ts: meters, y down. Pure and framework-free — no DOM, no
 * `Math.random`; the same plan always gives the same assembly.
 */
import type { BomLine } from './bom';
import type { ElectricalPlan } from './electrical';
import type { Station } from './stations';
import type { Hydrozone, Vec2, Yard } from './types';

/** What a glyph on the assembly stands for. */
export type HeadworksPartKind = 'timer' | 'backflow' | 'valve' | 'control-zone';

/**
 * One glyph of the assembly: an icon, the word that always rides with it (a
 * glyph is never left to speak alone), and the sentence its card reads out.
 */
export interface HeadworksPart {
	/** Stable within one assembly — `timer`, `backflow`, `valve-3`, `kit-<zoneId>`. */
	id: string;
	kind: HeadworksPartKind;
	/** The mark drawn in the box. */
	glyph: string;
	/** The word drawn under the mark — icon + word, never icon alone. */
	word: string;
	/** The whole thing said in plain voice: "Valve 7 — fence bed". */
	label: string;
	/**
	 * The `item` of the parts-list line that buys this part, when one does.
	 * Undefined means nothing on the list names it on its own.
	 */
	bomItem?: string;
	/** Timer slot, 1-based, for a valve — the number the station cards print. */
	station?: number;
	/** The zone this part serves, for a valve or a control-zone kit. */
	zoneId?: string;
	/** Center of the glyph box, in strip units. */
	at: Vec2;
}

/** The assembly: its parts, and how big the strip they sit on is. */
export interface Headworks {
	parts: HeadworksPart[];
	/** [width, height] of the whole strip, strip units. */
	size: Vec2;
}

/** Side of a glyph box, strip units — one unit is one box by definition. */
export const HEADWORKS_BOX = 1;

/** Center-to-center along the manifold, strip units. */
export const HEADWORKS_COL_STEP = 1.25;

/** Center-to-center from the manifold down to the kits hanging off it. */
export const HEADWORKS_ROW_STEP = 1.75;

/** Room under the bottom row for its word, strip units. */
export const HEADWORKS_WORD_ROOM = 0.62;

/** The marks. Geometric, so they survive a black-and-white printer. */
export const HEADWORKS_GLYPHS: Readonly<Record<HeadworksPartKind, string>> = {
	timer: '◷',
	backflow: '⊘',
	valve: '⋈',
	'control-zone': '⧖'
} as const;

/** How the parts list names the timer — `electricalBom` writes exactly this. */
export const timerItem = (stations: number): string => `sprinkler timer, ${stations} stations`;

/** How the parts list names one valve. */
export const SOLENOID_ITEM = 'valve solenoid';

/** How the parts list names a drip zone's filter-and-regulator kit. */
export const CONTROL_ZONE_ITEM = 'control-zone kit';

/**
 * Zone names are written like headings ("Fence bed"); inside a sentence they
 * read better lowercase. A name carrying its own capitals — a street, a
 * person, "BBQ corner" — keeps them.
 */
export function inSentence(name: string): string {
	const [first, ...rest] = name;
	if (first === undefined) return name;
	return rest.some((ch) => ch >= 'A' && ch <= 'Z') ? name : first.toLowerCase() + rest.join('');
}

/** Longest a line of a part's word may run before it wraps, characters. */
export const HEADWORKS_WORD_CHARS = 9;

/**
 * A part's word, broken into the lines it draws on. Words are short by design,
 * so this only ever has to break the kit's ("Filter + reducer") — and it breaks
 * on spaces alone, never inside a word.
 */
export function headworksWordLines(word: string): string[] {
	const lines: string[] = [];
	for (const piece of word.split(' ')) {
		const last = lines[lines.length - 1];
		if (last !== undefined && (last + ' ' + piece).length <= HEADWORKS_WORD_CHARS) {
			lines[lines.length - 1] = last + ' ' + piece;
		} else {
			lines.push(piece);
		}
	}
	return lines.length > 0 ? lines : [word];
}

/** What the plan is allowed to claim a part is called: the line, or nothing. */
const named = (bom: BomLine[], item: string): string | undefined =>
	bom.some((line) => line.item === item) ? item : undefined;

/** Everything `planHeadworks` needs; all of it already decided elsewhere. */
export interface HeadworksInput {
	/** The valves, in timer order — station 1 is the first of this list. */
	stations: Station[];
	zones: Hydrozone[];
	electrical: ElectricalPlan;
	/** The finished parts list, plumbing and electrics together. */
	bom: BomLine[];
}

/**
 * Lay the assembly out: timer, backflow, then one valve per station in timer
 * order, with each drip zone's control-zone kit hanging off the valve where
 * that zone's supply leaves the manifold — its first station.
 *
 * A yard with no valves has no assembly: nothing is controlling anything yet,
 * and a lone timer glyph over empty ground would be a claim the plan cannot
 * back. That case returns an empty strip.
 */
export function planHeadworks(input: HeadworksInput): Headworks {
	const { stations, zones, electrical, bom } = input;
	if (stations.length === 0) return { parts: [], size: [0, 0] };

	const zoneName = new Map(zones.map((zone) => [zone.id, zone.name]));
	const parts: HeadworksPart[] = [];

	const center = (col: number, row: number): Vec2 => [
		col * HEADWORKS_COL_STEP + HEADWORKS_BOX / 2,
		row * HEADWORKS_ROW_STEP + HEADWORKS_BOX / 2
	];

	parts.push({
		id: 'timer',
		kind: 'timer',
		glyph: HEADWORKS_GLYPHS.timer,
		word: 'Timer',
		label: `Timer — ${electrical.controllerStations} stations, on the wall by the tap`,
		bomItem: named(bom, timerItem(electrical.controllerStations)),
		at: center(0, 0)
	});

	parts.push({
		id: 'backflow',
		kind: 'backflow',
		glyph: HEADWORKS_GLYPHS.backflow,
		word: 'Backflow',
		label: 'Backflow preventer — keeps yard water out of the house water',
		bomItem: named(bom, CONTROL_ZONE_ITEM),
		at: center(1, 0)
	});

	/** Which column each zone's supply leaves the manifold on — its first valve. */
	const firstColOfZone = new Map<string, number>();

	stations.forEach((station, i) => {
		const col = i + 2;
		const number = i + 1;
		const name = zoneName.get(station.zoneId);
		if (!firstColOfZone.has(station.zoneId)) firstColOfZone.set(station.zoneId, col);
		parts.push({
			id: `valve-${number}`,
			kind: 'valve',
			glyph: HEADWORKS_GLYPHS.valve,
			word: `Valve ${number}`,
			label: `Valve ${number} — ${name ? inSentence(name) : 'this zone'}`,
			bomItem: named(bom, SOLENOID_ITEM),
			station: number,
			zoneId: station.zoneId,
			at: center(col, 0)
		});
	});

	/** Zones in board order, so two runs on the same plan lay kits out the same. */
	let kits = 0;
	for (const zone of zones) {
		if (zone.method !== 'drip') continue;
		const col = firstColOfZone.get(zone.id);
		if (col === undefined) continue;
		kits++;
		parts.push({
			id: `kit-${zone.id}`,
			kind: 'control-zone',
			glyph: HEADWORKS_GLYPHS['control-zone'],
			word: 'Filter + reducer',
			label: 'Filter + pressure reducer — protects the drip',
			bomItem: named(bom, CONTROL_ZONE_ITEM),
			zoneId: zone.id,
			at: center(col, 1)
		});
	}

	const cols = stations.length + 2;
	const rows = kits > 0 ? 2 : 1;
	return {
		parts,
		size: [
			(cols - 1) * HEADWORKS_COL_STEP + HEADWORKS_BOX,
			(rows - 1) * HEADWORKS_ROW_STEP + HEADWORKS_BOX + HEADWORKS_WORD_ROOM
		]
	};
}

/** Clear ground kept between the tap and the assembly, meters. */
export const HEADWORKS_MARGIN_M = 0.6;

/**
 * How far below the tap the assembly hangs, meters. Further than the side
 * margin on purpose: the tap wears its own word underneath it, and the
 * assembly must not sit on top of it.
 */
export const HEADWORKS_DROP_M = 2;

/**
 * Biggest a glyph box is allowed to be on the plan, meters. Sized off the word
 * under it, not the mark inside it: the plan draws type at ~0.7 m for the tap
 * label, and a box this size carries its word at about two thirds of that.
 */
export const HEADWORKS_UNIT_MAX_M = 1.6;

/** Smallest a glyph box may shrink to before its word stops being readable, meters. */
export const HEADWORKS_UNIT_MIN_M = 0.6;

/** Where the strip lands on the plan, and how big one strip unit is there. */
export interface HeadworksPlacement {
	/** Top-left of the strip, plan meters. */
	origin: Vec2;
	/** Meters per strip unit. */
	unitM: number;
	/** Which side of the tap the strip took. */
	side: 'east' | 'west';
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Put the assembly beside the tap: on whichever side of the point of
 * connection has more open ground, hanging just below it, shrunk to fit that
 * side but never past `HEADWORKS_UNIT_MIN_M`. A tie goes east, so placement
 * never depends on floating-point luck.
 */
export function placeHeadworks(yard: Yard, works: Headworks): HeadworksPlacement {
	const [yardW, yardH] = yard.size;
	const [pocX, pocY] = yard.poc;
	const roomEast = yardW - pocX - 2 * HEADWORKS_MARGIN_M;
	const roomWest = pocX - 2 * HEADWORKS_MARGIN_M;
	const side: 'east' | 'west' = roomEast >= roomWest ? 'east' : 'west';
	const room = Math.max(0, side === 'east' ? roomEast : roomWest);

	const width = works.size[0];
	const unitM =
		width > 0
			? clamp(room / width, HEADWORKS_UNIT_MIN_M, HEADWORKS_UNIT_MAX_M)
			: HEADWORKS_UNIT_MAX_M;
	const widthM = width * unitM;
	const heightM = works.size[1] * unitM;

	const wantX = side === 'east' ? pocX + HEADWORKS_MARGIN_M : pocX - HEADWORKS_MARGIN_M - widthM;
	return {
		origin: [
			clamp(wantX, 0, Math.max(0, yardW - widthM)),
			clamp(pocY + HEADWORKS_DROP_M, 0, Math.max(0, yardH - heightM))
		],
		unitM,
		side
	};
}
