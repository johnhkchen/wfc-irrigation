# T-015-02 — heads-on-a-curve

## What changed

Three files, one commit (`8367afa`).

**`src/lib/irrigation/heads.ts`** — placement learned the difference between a
square corner and a curve.

- `isRectilinear(ring)` is the fork. A ring whose every corner turns 0°, 90° or
  180° (within 1°) is a shape the bounding-box lattice was built for — every
  lawn in the sample, hilly and madrona fixtures — and it takes exactly the
  path it always took, byte for byte. Anything that turns by degrees is a
  curve and is walked instead.
- Curved boundaries are paced out by arc length. `arcWalk` / `atArc` measure
  the ring the way a tape measures it; `apexArcs` finds the vertices that swing
  ≥ 35° over half a meter either side (the bean's two tapered tips) and puts a
  head on each; `walkArcs` divides every span between apexes into equal steps
  no longer than the snapped nozzle throw. Head-to-head is measured ALONG the
  curve, not across the chord.
- A perimeter head that lands on a keep-out now slides *along the curve*
  rather than along a tangent line — `SlideAxis` gained an optional `pointAt`,
  and the curved walk supplies the arc-length parameterization.
- The interior is the same lattice as before, merged against the perimeter
  heads by the same `MERGE_FRACTION` rule.
- The coverage fill got the fix the kidney lawn actually needed. It used to ask
  "does any head's circle reach this cell?" — which the middle of the firepit
  passes, sitting exactly one throw from the ring of heads around it, reached
  by a stream that has died to nothing on the way. On a curve the fill now asks
  whether throws *overlap* there: each head contributes `1 - d/R` (the same
  triangle `analysis.ts` rains), and a cell is served at `SERVED_OVERLAP` 0.85
  — the value a square lattice at spacing = throw produces halfway between two
  heads. Square lawns keep the old reach test exactly (`need = 1`, each
  reaching head contributes exactly 1, so the arithmetic is the old boolean).
- Aim on a curve is checked twice: near (as before) and at half the throw. A
  head on the outside of a bend sees grass a hand's breadth away in a direction
  whose stream lands past the edge three meters out. Square lawns still get the
  single near probe. Arcs stay free degrees at the existing 5° probe
  resolution — nothing snaps to 90/180/270.
- Narrow ground refuses spray: a curved lawn whose inscribed width (2 × the
  largest signed depth over its demand raster) is under 2 × the smallest
  nozzle throw places no heads, sets the flag, and says in the notes that it
  wants drip.

**`src/lib/irrigation/types.ts`** — `SprinklerLayout.tooNarrowForSpray?: boolean`.
Optional, so the layouts hand-built in `analysis.test.ts`,
`hydraulic-audit.test.ts` and `recommend.test.ts` still typecheck untouched.
`layoutSprinklerZone` always sets it.

**`src/lib/irrigation/heads-curved.test.ts`** — new file, 11 tests. Deliberately
a new file so that `heads.test.ts` is byte-identical: the regression gate is
that the existing lattice tests pass *unmodified*, and they do.

## What the kidney lawn comes out as

| | before | after |
|---|---|---|
| heads | 18 | 15 (11 on the boundary, 4 inside) |
| DU_LQ (`analyze`) | 0.537 | **0.768** (floor is 0.70) |
| perimeter spacing along the curve | 1.8–2.1 m, greedy-merged | 2.76–3.14 m, even, throw is 3.21 m |
| zone flow | 59.3 Lpm | 52.9 Lpm |

Perimeter length 32.28 m ÷ spacing 3.205 m = 10.07 theoretical; 11 heads land
on the boundary, within the ±1 the ticket asks for. Max gap along the curve
3.136 m ≤ the 3.205 m snapped throw. Both tapered tips carry a head exactly on
the apex. Nothing stands outside the lawn ring or inside the firepit's
build-around, and every head is on diggable ground.

## How it is tested

- `pnpm vitest --project=server --run` — **646 passed, 46 files**, nothing
  skipped. That includes the four pinned digests in `heads.test.ts`
  (`hilly/z-upper-lawn` 12 heads, `madrona/z-front-lawn` 26,
  `madrona/z-courtyard` 10, `madrona/z-back-lawn` 16), the sample yard's
  14-head 5×3 lattice with its corner/edge/interior split, and the whole
  crescent-yard end-to-end plan.
- New coverage in `heads-curved.test.ts`: the arc-length walk and its gaps;
  a head on each apex; every head on the lawn and diggable and out of the
  build-around; overspray per head sampled the way `audit.ts` samples it;
  free-degree arcs; matched precipitation; DU_LQ against `MIN_DU_LQ`;
  byte-for-byte determinism; and the narrow-ribbon refusal with its
  wide-ribbon and rectangular counter-cases.
- `pnpm exec svelte-kit sync && pnpm exec tsc --noEmit`: 11 pre-existing
  errors under `src/`, all in the untouched scaffold (`hooks.server.ts`,
  `src/lib/server/**`, two `.svelte.test.ts` files) plus the known
  `.svelte-kit/` build-output noise. None in `src/lib/irrigation/`, none new.
- `prettier --check src/lib/irrigation` clean, tabs.
- No new dependencies.

## What still concerns you

**One acceptance criterion has two readings, and I took the audit's.** The
ticket asks that "on the kidney lawn every head's arc stays inside the zone to
the audit's overspray tolerance", and that "no head's throw crosses the
firepit's build-around ring by more than the audit's overspray tolerance".

The audit's overspray tolerance (`MAX_OVERSPRAY_FRACTION`, 10%) measures water
landing on **ground that grows nothing** — `NON_PLANTABLE` = structure and
paving. Read that way both clauses hold with room: the worst head puts **3.7%**
of its arc on hardscape (house, flagstone walk, firepit), and the test asserts
that per head using the audit's own sampler and constants.

Read as "≤ 10% of the arc falls outside the lawn ring", it does not hold: the
worst head is at **19.4%**, and the offenders are the four full-circle interior
heads, not the perimeter ones. That is geometry, not sloppiness — a bean 6.4 m
across at its waist watered by a 3.21 m throw cannot hold a full circle without
part of it crossing a boundary that curves away on both sides.

Read as "≤ 10% of the arc falls inside the firepit's build-around", it cannot
hold at all, and I want to be explicit about why rather than quietly picking
the loose reading. The build-around is a 1.5 m no-dig ring **of grass** that
still wants water (that is T-010-04's whole demand-vs-placement distinction).
Nothing may stand inside it, so the only heads that can water its middle stand
on its edge — and a 3.21 m throw from the edge of a 1.5 m disc swallows the
disc whole, 22% of the arc. Refusing that puts ~7 m² of the 65 m² lawn (11% of
it, more than a third of the driest quarter) at near zero, which caps DU_LQ
around 0.56 and makes the DU_LQ ≥ 0.70 criterion unreachable. The two criteria
cannot both be met under that reading; the current layout's worst head is at
24% there. I implemented the reading that keeps DU_LQ green, and the test
asserts the weaker, checkable thing: **no head stands in the build-around**.

**Thin margin on DU_LQ.** 0.768 against a 0.70 floor. The far-aim probe that
cut hardscape overspray from 7.5% to 3.7% also cost about 0.03 of DU — tighter
arcs water less ground. It is a real margin, not a rounding one, but a future
change to `SERVED_OVERLAP`, the probe fractions, or the fixture's firepit
clearance will move it.

**Scope choices worth a second opinion.**
- The narrow-ground flag is only raised for curved lawns. Applying it to
  rectangles would flag madrona's 2.3 m front lawn and delete its 26 pinned
  heads, i.e. break the regression gate this ticket names. The ticket frames
  the flag as "for future narrow lawns", so I read the gate as the stronger
  instruction. A follow-up could extend it to rectangles with the digests
  repointed deliberately.
- "A zone (or lobe)" is checked per lawn plot, not per connected sub-lobe of
  one plot. A dumbbell-shaped lawn with one fat end and one thin neck would
  pass the check and then get thin coverage on the neck rather than a refusal.
- `heads.ts` is now 1,000 lines and carries three placement paths (plain
  lattice, rectilinear re-plan, curved walk). It reads, but it is at the size
  where splitting the region/fill machinery into its own module would help the
  next person.
