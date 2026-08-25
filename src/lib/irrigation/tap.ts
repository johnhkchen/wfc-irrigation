/**
 * Moving the tap, and saying what the move cost.
 *
 * The point of connection is the one fixed point every other number in a plan
 * hangs off: the mainline runs from it, the wire follows that trench, the drip
 * solver counts its bands from the cell nearest it, and every head's pressure
 * is what is left after the run out to it. So moving the tap is not an edit of
 * one field — it is a different plan, and the honest way to show that is to
 * price both and put the two side by side.
 *
 * This module is the pure half of that:
 *
 * - **Where a tap may go.** Taps live on walls — a hose bib is bolted through
 *   one — so a spot is snapped onto the nearest building edge when it is close
 *   to one or inside one. Anywhere else is allowed and says what it still
 *   needs: a supply stub run out to it.
 * - **What a plan costs.** `tallyPlan` counts the five things a move actually
 *   changes, off the same materialized parts the shopping list counts off
 *   (`bom.ts`) and the same walk the pressure audit does
 *   (`hydraulic-audit.ts`) — so the card and the invoice can never describe
 *   two different systems.
 * - **What changed.** `describeTapMove` subtracts one tally from the other and
 *   says it in one plain sentence, signed.
 *
 * Units follow types.ts: meters, y down, pressure kPa. Pure and framework-free
 * — no DOM, no `Math.random`.
 */
import { stationPipeMeters } from './bom';
import type { DripSystem } from './components';
import type { ElectricalPlan } from './electrical';
import { dist, pointInRing } from './geometry';
import { inSentence } from './headworks';
import { SPRAY_MIN_KPA, auditSprinklers } from './hydraulic-audit';
import { MAINLINE_PIPE_CLASS, mainlineM } from './manifold';
import type { Manifold } from './manifold';
import { LATERAL_PIPE_CLASS } from './laterals';
import { deriveCapacity } from './supply';
import type { Hydrozone, Ring, SprinklerLayout, Vec2, Yard } from './types';

// ---------------------------------------------------------------------------
// Where a tap may go
// ---------------------------------------------------------------------------

/**
 * How close to a wall a spot has to be before we read it as meaning that wall,
 * meters. A bib hangs a handspan off the brick; a meter and a bit of slack is
 * the band inside which "near the house" and "on the house" are the same
 * intent.
 */
export const TAP_SNAP_M = 1.2;

/** What a tap on open ground still needs before anything can be plumbed to it. */
export const SUPPLY_STUB_NOTE =
	'That spot is open ground, not a wall — it needs a supply stub run out to it before a tap can go there.';

/** One length of building edge a tap could be bolted to. */
export interface TapWall {
	plotId: string;
	/** The building's own name, for what the plan says out loud. */
	name: string;
	from: Vec2;
	to: Vec2;
}

/** Every wall in the yard a tap could live on, in plot order then edge order. */
export function structureWalls(yard: Yard): TapWall[] {
	const walls: TapWall[] = [];
	for (const plot of yard.plots) {
		if (plot.kind !== 'structure') continue;
		const ring = plot.ring;
		for (let i = 0; i < ring.length; i++) {
			walls.push({
				plotId: plot.id,
				name: plot.name,
				from: ring[i],
				to: ring[(i + 1) % ring.length]
			});
		}
	}
	return walls;
}

/** The point of a segment closest to `p` — the foot of the perpendicular, clamped to the ends. */
function nearestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
	const vx = b[0] - a[0];
	const vy = b[1] - a[1];
	const lenSq = vx * vx + vy * vy;
	if (lenSq === 0) return a;
	let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / lenSq;
	t = Math.min(1, Math.max(0, t));
	return [a[0] + t * vx, a[1] + t * vy];
}

/** The point of a ring's outline closest to `p`. A ring with no vertices has none. */
export function nearestOnRing(ring: Ring, p: Vec2): Vec2 | null {
	let best: Vec2 | null = null;
	let bestD = Infinity;
	for (let i = 0; i < ring.length; i++) {
		const at = nearestOnSegment(p, ring[i], ring[(i + 1) % ring.length]);
		const d = dist(p, at);
		if (d < bestD) {
			bestD = d;
			best = at;
		}
	}
	return best;
}

/** The wall nearest a spot, and how far away it is. Null in a yard with no buildings. */
export function nearestWall(
	yard: Yard,
	at: Vec2
): { wall: TapWall; at: Vec2; distM: number } | null {
	let best: { wall: TapWall; at: Vec2; distM: number } | null = null;
	for (const wall of structureWalls(yard)) {
		const on = nearestOnSegment(at, wall.from, wall.to);
		const distM = dist(at, on);
		if (best === null || distM < best.distM) best = { wall, at: on, distM };
	}
	return best;
}

/** A spot the tap could be put on, and what it still needs. */
export interface TapSpot {
	/** Where the tap actually lands, snapped to a wall where one is near. */
	at: Vec2;
	/** True when it landed on the wall of a building. */
	onWall: boolean;
	/** The building it landed on, when it landed on one. */
	plotId?: string;
	/** What the spot still needs, in plain voice. Absent when it needs nothing. */
	note?: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Read a click as a tap position.
 *
 * A click within {@link TAP_SNAP_M} of a building edge — or anywhere inside a
 * building, since there is no such thing as a tap in the middle of a house —
 * lands on that edge. Anywhere else stands where it was clicked, keeps its
 * note, and is still a legal plan: plenty of real yards run a stub out to a
 * post in the middle of the garden.
 */
export function snapTap(yard: Yard, at: Vec2): TapSpot {
	const [w, h] = yard.size;
	const want: Vec2 = [clamp(at[0], 0, w), clamp(at[1], 0, h)];

	const inside = yard.plots.find(
		(plot) => plot.kind === 'structure' && pointInRing(want, plot.ring)
	);
	if (inside) {
		const on = nearestOnRing(inside.ring, want);
		if (on) return { at: on, onWall: true, plotId: inside.id };
	}

	const near = nearestWall(yard, want);
	if (near && near.distM <= TAP_SNAP_M) {
		return { at: near.at, onWall: true, plotId: near.wall.plotId };
	}
	return { at: want, onWall: false, note: SUPPLY_STUB_NOTE };
}

/**
 * How far along the wall from the tap the timer box hangs, meters. Far enough
 * that the timer's own word clears the word under the tap: both are drawn on
 * about the same line, and two labels on top of each other is the thing this
 * whole ticket is about.
 */
export const TIMER_BESIDE_M = 2;

/**
 * Furthest a wall can be from the tap and still be the wall the timer goes on,
 * meters. Past that the tap is out on a post in the garden, and a controller
 * bolted to the nearest house is a claim about somebody else's wall.
 */
export const TIMER_WALL_M = 3;

/**
 * Where the timer hangs: on the wall beside the tap, a step along it in
 * whichever direction has more wall left, and never off the end of it. A tap
 * with no wall near enough stands its timer on the open side of the tap
 * instead, which is where a post-mounted controller really goes.
 *
 * This is the plan's own glyph position, not the schematic's — the assembly is
 * laid out in strip units by `headworks.ts` and drawn in the dock.
 */
export function placeTimer(yard: Yard): Vec2 {
	const [w, h] = yard.size;
	const [px, py] = yard.poc;
	const near = nearestWall(yard, yard.poc);
	const wall = near && near.distM <= TIMER_WALL_M ? near.wall : null;
	if (wall && near) {
		const [ax, ay] = wall.from;
		const len = dist(wall.from, wall.to);
		if (len > 0) {
			const ux = (wall.to[0] - ax) / len;
			const uy = (wall.to[1] - ay) / len;
			/** How far along the wall the tap itself sits. */
			const t = (near.at[0] - ax) * ux + (near.at[1] - ay) * uy;
			// A tie goes forward, so placement never rides on floating-point luck.
			const step = len - t >= t ? TIMER_BESIDE_M : -TIMER_BESIDE_M;
			const s = clamp(t + step, 0, len);
			return [clamp(ax + ux * s, 0, w), clamp(ay + uy * s, 0, h)];
		}
	}
	const step = w - px >= px ? TIMER_BESIDE_M : -TIMER_BESIDE_M;
	return [clamp(px + step, 0, w), clamp(py, 0, h)];
}

// ---------------------------------------------------------------------------
// What a plan costs
// ---------------------------------------------------------------------------

/**
 * Static pressure assumed at a tap nobody has measured, kPa — 70 psi, the
 * static reading the Hunter handbook's worked example uses
 * (irrigation-numbers.md §Water supply). A yard carrying a real measurement
 * uses the working pressure derived from it instead, and never this.
 */
export const ASSUMED_STATIC_KPA = 483;

/** What the plan may lean on at the tap: measured where it was measured, assumed otherwise. */
export function tapPressureKPa(yard: Yard): number {
	return yard.supply ? deriveCapacity(yard.supply).workingKPa : ASSUMED_STATIC_KPA;
}

/** The head with the least pressure to spare, and how much that is. */
export interface HeadMargin {
	zoneId: string;
	headId: string;
	/** How to say which head it is: "the farthest head on the front lawn". */
	label: string;
	/** What that head sees, kPa. */
	kPa: number;
	/** How far it sits above the floor a spray nozzle needs. Negative means short. */
	marginKPa: number;
}

/**
 * The worst-off sprinkler head in the whole yard, measured from the tap.
 *
 * Sprinkler pressure is the one number a tap move moves directly:
 * `auditSprinklers` runs every head's supply from `yard.poc`, so the head at
 * the far end of the longest run is exactly the head that notices. Drip zones
 * are left out on purpose — a dripper sits downstream of its own regulator, so
 * what it sees is set by the kit, not by where the tap is.
 *
 * The floor is {@link SPRAY_MIN_KPA}, the same one `auditLateral` holds a
 * routed lateral to. Null when the yard has no sprinklers at all.
 */
export function worstHeadMargin(
	yard: Yard,
	zones: readonly Hydrozone[],
	sprinklers: readonly SprinklerLayout[]
): HeadMargin | null {
	const staticKPa = tapPressureKPa(yard);
	let worst: HeadMargin | null = null;
	for (const layout of sprinklers) {
		if (layout.heads.length === 0) continue;
		const audit = auditSprinklers(layout, yard, staticKPa);
		const { nodeId, kPa } = audit.worstPath;
		if (worst !== null && kPa >= worst.kPa) continue;
		const name = zones.find((zone) => zone.id === layout.zoneId)?.name;
		worst = {
			zoneId: layout.zoneId,
			headId: nodeId,
			label: `the farthest head on the ${name ? inSentence(name) : 'lawn'}`,
			kPa,
			marginKPa: kPa - SPRAY_MIN_KPA
		};
	}
	return worst;
}

/** What one plan comes to, in the five things moving the tap changes. */
export interface PlanTally {
	/** Buried supply pipe: the mainline out to the boxes and the 19 mm laterals, meters. */
	pipeM: number;
	/** Valve wire, meters — it follows the same trench. */
	wireM: number;
	/** Drip tubing: 13 mm line, 6 mm feeders and tape, meters. */
	tubingM: number;
	/** Fittings you have to buy. Swept bends are not fittings — nothing to buy there. */
	fittings: number;
	/** The head with the least pressure to spare, or null in a yard with no sprinklers. */
	worst: HeadMargin | null;
}

/** Everything a tally is counted off — all of it already solved elsewhere. */
export interface TallyInput {
	yard: Yard;
	zones: readonly Hydrozone[];
	sprinklers: readonly SprinklerLayout[];
	/** The drip zones as parts (`materialize`). */
	dripSystems: readonly DripSystem[];
	/** The routed sprinkler laterals as parts (`materializeLaterals`). */
	lateralSystems: readonly DripSystem[];
	manifold: Manifold;
	electrical: ElectricalPlan;
}

/**
 * Price a plan in the five figures the delta card compares.
 *
 * Counted off the materialized parts, not off the raw networks — the same
 * place `billOfMaterials` counts off — but in laid meters rather than in the
 * 5 m rolls the shopping list rounds up to, because a card whose numbers only
 * ever move in fives cannot show a two-meter improvement that is really there.
 */
export function tallyPlan(input: TallyInput): PlanTally {
	const { yard, zones, sprinklers, dripSystems, lateralSystems, manifold, electrical } = input;

	const stationPipe = stationPipeMeters({ lateralSystems: [...lateralSystems], manifold });
	let pipeM = stationPipe.reduce((sum, row) => sum + row.lateralM, 0) + mainlineM(manifold);
	let tubingM = 0;
	for (const system of dripSystems) {
		for (const segment of system.segments) {
			if (segment.class === MAINLINE_PIPE_CLASS || segment.class === LATERAL_PIPE_CLASS) {
				pipeM += segment.lengthM;
			} else {
				tubingM += segment.lengthM;
			}
		}
	}

	const wireM = electrical.wireRuns.reduce((sum, run) => sum + run.lengthM, 0);
	const fittings = [...dripSystems, ...lateralSystems].reduce(
		(n, system) => n + system.fittings.length,
		0
	);

	return { pipeM, wireM, tubingM, fittings, worst: worstHeadMargin(yard, zones, sprinklers) };
}

// ---------------------------------------------------------------------------
// What changed
// ---------------------------------------------------------------------------

/** One line of the comparison: what it counts, both plans' figures, and the swing. */
export interface TapDeltaRow {
	/** What it counts, in plain words: "pipe", "wire", "tubing", "fittings", "headroom". */
	what: string;
	before: number;
	after: number;
	/** After less before. Negative is less of it — for everything but headroom, that is a saving. */
	delta: number;
	unit: 'm' | 'each' | 'kPa';
}

/** A tap move, priced. */
export interface TapDelta {
	/** How far the tap moved, meters. */
	movedM: number;
	rows: TapDeltaRow[];
	/** The whole thing in one plain sentence. */
	sentence: string;
}

/** Meters and kPa to one decimal, with a whole number left whole. */
function say(n: number): string {
	const r = Math.round(Math.abs(n) * 10) / 10;
	return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** How much of a thing, said the way you would say it: "18 m of pipe", "2 fittings". */
function amount(row: TapDeltaRow): string {
	const n = Math.abs(row.delta);
	if (row.unit === 'each')
		return `${Math.round(n)} ${Math.round(n) === 1 ? 'fitting' : 'fittings'}`;
	return `${say(n)} m of ${row.what}`;
}

/** "a, b and c" — the list voice, not a comma soup. */
function list(parts: string[]): string {
	if (parts.length <= 1) return parts[0] ?? '';
	return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Under this, a figure has not really moved — it is float dust from a re-solve. */
const NOISE = 0.05;

/**
 * Subtract one plan from the other and say what the move did.
 *
 * The materials read as savings and costs; pressure gets its own clause,
 * because losing headroom is not the same kind of news as buying more pipe and
 * should not be read as if it were.
 */
export function describeTapMove(before: PlanTally, after: PlanTally, movedM: number): TapDelta {
	const rows: TapDeltaRow[] = [
		{
			what: 'pipe',
			before: before.pipeM,
			after: after.pipeM,
			delta: after.pipeM - before.pipeM,
			unit: 'm'
		},
		{
			what: 'wire',
			before: before.wireM,
			after: after.wireM,
			delta: after.wireM - before.wireM,
			unit: 'm'
		},
		{
			what: 'tubing',
			before: before.tubingM,
			after: after.tubingM,
			delta: after.tubingM - before.tubingM,
			unit: 'm'
		},
		{
			what: 'fittings',
			before: before.fittings,
			after: after.fittings,
			delta: after.fittings - before.fittings,
			unit: 'each'
		}
	];
	if (before.worst || after.worst) {
		const from = before.worst?.marginKPa ?? 0;
		const to = after.worst?.marginKPa ?? 0;
		rows.push({ what: 'headroom', before: from, after: to, delta: to - from, unit: 'kPa' });
	}

	const material = rows.filter((row) => row.unit !== 'kPa');
	const saved = material.filter((row) => row.delta < -NOISE).map(amount);
	const spent = material.filter((row) => row.delta > NOISE).map(amount);

	let sentence: string;
	if (saved.length > 0 && spent.length > 0) {
		sentence = `Moving the tap here saves ${list(saved)} but costs ${list(spent)}`;
	} else if (saved.length > 0) {
		sentence = `Moving the tap here saves ${list(saved)}`;
	} else if (spent.length > 0) {
		sentence = `Moving the tap here costs ${list(spent)}`;
	} else {
		sentence = 'Moving the tap here changes nothing you have to buy';
	}

	const pressure = rows.find((row) => row.unit === 'kPa');
	const head = after.worst ?? before.worst;
	if (pressure && head && Math.abs(pressure.delta) > NOISE) {
		const verb = pressure.delta < 0 ? 'loses' : 'gains';
		sentence += `; ${head.label} ${verb} ${say(pressure.delta)} kPa of headroom.`;
	} else if (pressure && head) {
		sentence += `; ${head.label} keeps the headroom it had.`;
	} else {
		sentence += '.';
	}

	return { movedM, rows, sentence };
}
