# T-008-03 — "what could grow here" on the plan

## What changed

Two commits.

**`7e084a3` — the pure module.**

- **`src/lib/planting.ts`** (new, framework-free except its last function).
  - `PLANTING_COLORS` — the 7-class categorical colorway in `PLANTING_CLASSES`
    order. The first four slots are the zone hexes `#3e68a8 #b55f3b #00917d
    #a3841f`, untouched and unreordered; the three new ones are `#7b4fbf`
    (flowers), `#c2557f` (veggies), `#4f7a35` (fruit trees).
  - `PLANTING_LABELS`, `PLANTING_GLYPHS`, `EXAMPLE_PLANTS` — the plain word, the
    glyph and three buyable plants per class. The prose lives here, not in
    `src/lib/irrigation/`.
  - `mapPatches` / `patchAtPoint` / `classCounts` — flood the mosaic into
    4-connected same-class patches (ascending cell index, so it is input-only),
    with the cell→patch table the click lookup needs.
  - `patchMoisturePct`, `dampWord`, `SOIL_WORDS`, `spotWord`, `patchSentence` —
    the one sentence a clicked patch says.
  - `plantingPixels` (pure RGBA) + `renderPlantingLayer` (the one canvas call,
    kept at the bottom next to its own note, the way `heatmap.ts` does).
- **`src/lib/planting.test.ts`** (new) — 22 tests in the vitest `server` project.

**`71b7958` — the UI.**

- **`src/lib/planner.svelte.ts`** — `layers.plants`, its own `plantingSeed`,
  `planting` / `patchMap` / `plantingUrl` / `plantingCounts` / `pickedPatch` /
  `pickedPatchNote` as `$derived`, and `pickPatchAt` / `pickPatch` /
  `reshufflePlanting`. Svelte 5 runes throughout.
- **`src/lib/components/PlanView.svelte`** — the mosaic as one PNG data URL
  stretched over the yard (same trick as the heatmap), the class glyph on every
  patch of ≥16 cells as a focusable button, and the b28-clay patch card.
- **`src/lib/components/Legend.svelte`** — the "What could grow here" layer
  toggle, all seven chips (swatch + glyph + word, dimmed and marked "— none
  here" when a class is absent), and the "Reshuffle planting" clay button.

## Acceptance criteria, one by one

- **Layer.** PNG data URL at grid resolution, toggleable alongside Heads / Drip
  / Water, built by a `$derived` off `series` + `plantingSeed`, and only while
  the layer is on. Pan, hover and the fortnight scrubber never touch it.
- **Colorway.** Zone four first, in order, never repainted. Validated with the
  dataviz skill's `scripts/validate_palette.js`: **PASS on all five checks in
  both `--mode light` and `--mode dark`** — worst adjacent CVD pair
  `#00917d`↔`#b55f3b` ΔE 9.5 deutan / 13.3 tritan, normal-vision floor 16.1.
  Recorded in the comment above `PLANTING_COLORS`, with the command.
- **Never color alone.** Every patch big enough to read wears its glyph on the
  plan; the legend chips are swatch + glyph + word; the card says the class in a
  sentence. See "concerns" below for the all-pairs note.
- **Legend.** All seven, always, in fixed order; absent classes dimmed and
  labelled. Names are "succulents / natives / herbs and shrubs / lawn / flowers
  / veggies / fruit trees".
- **Reshuffle.** `reshufflePlanting()` bumps `plantingSeed` only — it does not
  call `requestRebuild()`, so no head and no pipe moves. Verified in the browser:
  13 labelled patches before, 10 after, plan otherwise identical.
- **Card.** Clicking a patch gives, e.g., "This dry loamy patch suits herbs and
  shrubs — rosemary, lavender, sage." (that exact string came out of the running
  app).
- **Copy check.** No UI string says biome, WFC, suitability, collapse or
  hydrozone — asserted in `planting.test.ts` for the tables and the generated
  sentence, and confirmed against the whole rendered page body in the browser.
- **Pure helpers.** `mapPatches`, `patchAtPoint`, `plantingPixels`,
  `patchMoisturePct` and the word helpers are all pure and covered.
- **No new dependencies.**

## How it is tested

- `pnpm vitest --project=server --run` — **27 files, 308 tests, all green**
  (22 of them new).
- `pnpm check` — no new complaint from any file I touched. The run still fails
  overall on the pre-existing scaffold set (`src/hooks.server.ts`,
  `src/lib/server/**`, `src/routes/demo/**`, `worker-configuration.d.ts`, and
  several thousand errors it reports inside the `.svelte-kit/` build output);
  none of those are mine and none are new.
- `pnpm build` — passes.
- `prettier --check` and `eslint` clean on all five files (tabs).
- Driven in a real browser with Playwright against `pnpm dev`: layer toggles on,
  13 glyph buttons appear, a patch click produces the card, reshuffle changes the
  mosaic, zero console errors.

## What still concerns me

1. **The all-pairs CVD check cannot pass, by construction.** Seven categorical
   hues clear the validator's adjacent-pair mode but not `--pairs all` (worst:
   `#c2557f`↔`#00917d`, ΔE 2.4 deutan) — and a mosaic really can put any two
   classes side by side. Four of the seven slots are fixed by the ticket, so
   there is no re-stepping that fixes it. I leaned on secondary encoding instead
   (glyph on every readable patch, glyph in every legend chip, the class named in
   words on click) and wrote the trade-off into the comment above the palette. If
   that is not enough, the next step is a per-class hatch in the PNG itself.
2. **Patches under 16 cells get no glyph.** A one-square-meter floor keeps the
   marks off their own patch edges, but it means the smallest patches are
   distinguished by color plus the click card only. Clicking still works on them.
3. **The mosaic is lopsided on the sample yard** — about 89% of planted cells
   come out "herbs and shrubs", so a reshuffle moves roughly 8% of cells. Visible,
   but not dramatic. That is the suitability field talking (T-008-02), not this
   layer, and it will read very differently on a drier yard.
4. **No svelte MCP tools in this session.** The ticket asked me to use them for
   docs lookup and component review; no svelte MCP server is connected here, so I
   wrote Svelte 5 runes directly and leaned on `pnpm check`, eslint and the
   browser run instead. Worth a second pair of eyes on the two components.
5. **Two files were already modified in the tree when I started** —
   `src/lib/irrigation/wfc.ts` and `wfc.test.ts`. They are not mine and I left
   them alone; they are still uncommitted.
