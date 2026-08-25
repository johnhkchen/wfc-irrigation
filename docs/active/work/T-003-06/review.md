# T-003-06 — station compactness

## What changed

**`src/lib/irrigation/stations.ts`** — the clustering is gone; stations are now bands.

- Heads are projected onto the plot's long axis (recovered from the head cloud's
  principal component, which is the longest-edge frame `heads.ts` laid the lattice
  out in — `buildStations` never sees plot rings, so it re-derives the frame rather
  than growing a parameter).
- Heads whose projections sit within 0.35 × the lattice spacing are one **cut
  line**. Lines are ordered along the axis and their members serpentine
  (alternating direction across the axis) so consecutive items in the list are
  always one lattice step apart — that is what makes any contiguous run connected.
- The list is cut into `k` contiguous bands by an exact minimax DP: every band
  ≤ capacity, and the worst band's distance from the even share is as small as it
  can be. If no contiguous split into `ceil(flow/capacity)` bands fits under the
  cap, one more valve is added rather than overloading one.
- Drip networks go through the same banding on their cell centers.
- `pickSeeds`/`cluster`/the seeded rng are deleted. Banding is pure geometry, so
  the layout is identical under every seed; `seed` stays in the signature (five
  call sites) and is explicitly unused.

**`src/lib/irrigation/program.ts`** — a zone is watered as one event.

- `StationRun` gains an optional `zoneId`; `programForPlan` fills it in.
- `packWindow` takes zones in first-appearance order and only the zone in hand may
  start a cycle, so its stations cover each other's soaks and the zone's entries
  are one unbroken run of the timeline.
- The one escape hatch: when the zone in hand is down to a single station still
  owing cycles, that station cannot fill its own soak, so another zone's station
  may take the slot — but only for a cycle that ends before the soaking station
  wants its slot back. Without that bound the sample yard's 45-minute bed run
  slotted into a 1-minute gap and pushed the back lawn's tail 100 minutes past the
  rest of its zone.
- Runs with no `zoneId` are all treated as one zone, so the old zone-blind round
  robin is exactly what unlabelled input still gets. Every pre-existing test passed
  unchanged.

## Results on the sample yard

Front lawn (70.9 Lpm, 30 Lpm tap, 3 stations, share 23.6):

| station | flow | vs share | x-span | plots |
|---|---|---|---|---|
| z-front-s1 | 22.84 | −3.4% | 2.00 – 8.70 | west |
| z-front-s2 | 24.49 | +3.6% | 8.70 – 15.40 | west |
| z-front-s3 | 23.58 | −0.2% | 15.40 – 22.30 | west + east |

Three strips, each meeting the next on a single lattice line (zero projection
overlap), each connected at 1.5 × spacing. Back lawn: 26.65 / 23.25 / 29.68.

The packed program is now `z-front` ×15 entries → `z-back` ×14 → `z-bed` →
`z-trees`, each zone one contiguous run, finishing 4:00–6:36 inside the 4:00–9:00
window.

## How it is tested

`pnpm vitest --project=server --run` — 29 files, 339 tests, green. New tests:

- `stations.test.ts` › *bands*: no two stations of one plot overlap by more than a
  lattice spacing (computed independently from `longestEdgeAngleDeg` on the plot
  ring, not from the source's PCA); every band under the tap and within 25% of the
  share; every station's heads connected at ≤ 1.5 × spacing; the front lawn's three
  cuts are straight lines meeting within one spacing; identical stations under
  seeds 1 and 99.
- `program.test.ts`: every zone's entries form one contiguous run; the front lawn's
  three stations finish before the back lawn starts; the morning still fits; plus
  two `packWindow` unit tests for the borrow rule and its gap bound.

`pnpm exec svelte-kit sync && pnpm exec tsc --noEmit` reports no error in
`src/lib/irrigation/` (the pre-existing scaffold errors under `.svelte-kit/output`,
`src/hooks.server.ts` and `src/lib/server/` are unchanged and are the ones CLAUDE.md
notes). Prettier-clean, eslint-clean, no new dependencies.

## Concerns

1. **"Band flows within 25% of each other" is implemented as "within 25% of the
   zone's even share."** The pairwise reading is not reachable. The back lawn's
   heads, ordered along its long axis, admit exactly ONE contiguous three-way split
   with every band under 30 Lpm: 26.65 / 23.25 / 29.68, a 1.28 max/min ratio. A band
   cannot take half a lattice line, and any other cut puts a band over the tap.
   Meeting the pairwise reading would need a fourth valve on the back lawn, which
   contradicts the `ceil(zone flow / capacity)` station count the existing tests and
   the ticket's own first criterion both assert. Every band is within 12.4% of its
   share. Flagging the interpretation rather than silently widening the tolerance.

2. **The long axis is recovered by PCA, not read off the plot ring.**
   `buildStations` is given layouts, not the yard, so it infers the frame from the
   head positions. On the sample plots this agrees exactly with
   `longestEdgeAngleDeg` (the test asserts against the ring independently). On a
   near-square plot the two could disagree about which axis is "long"; the bands
   stay straight and connected either way, just possibly across the other axis. If
   that matters later, the honest fix is to pass the plots in.

3. **Cross-plot stations.** `z-front-s3` spans the west lawn's last lattice line
   and the whole east lawn — legitimate here (the 1.2 m front walk is well inside
   1.5 × spacing, so the station is still connected), but a zone whose plots sit far
   apart could produce a band that is one strip only in the bookkeeping sense. The
   connectivity assert is what would catch it, and it is asserted per station, so a
   yard like that would fail the test rather than ship quietly.

4. `packWindow`'s zone rule leaves slots idle under `concurrency > 1` when the zone
   in hand has two or more stations but none ready. That is deliberate — running two
   zones at once is the interleaving this ticket removes — but it means a
   multi-valve controller finishes later than it strictly could.
