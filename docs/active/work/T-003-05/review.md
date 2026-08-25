# T-003-05 — station diagrams

A card per valve, with a small plan on it, and the parts list under them —
mounted as a "Stations" section below the existing plan, and laid out so that
printing the page gives you one card per sheet to carry into the yard.

## What changed

New, all Svelte 5 runes (`$props`, `$state`, `$derived`, `$derived.by`):

- `src/lib/components/StationMiniPlan.svelte` — small SVG, `viewBox` = the yard
  box, same meters/y-down coordinates as the big plan. Plots in PlanView's own
  muted ground colors; this station's heads (wedges, copied from PlanView's
  `wedgePath`, so a quarter-circle head reads as a quarter circle) and pipe at
  full strength in the zone color; every other head and pipe at 0.15 opacity.
  PlanView itself is untouched.
- `src/lib/components/StationCard.svelte` — `clay-surface` card: mini plan,
  title ("Station 3 — front lawn, north side"), summary ("Draws 24 Lpm for 5
  minutes."), and two chips — "⏻ Valve 3 · about 6 m of wire from the tap" and
  what is on the valve ("11 sprinklers" / "135 drippers on the pipe"). When the
  program splits a station into cycles it says so in plain words.
- `src/lib/components/StationsView.svelte` — every card, grouped under its zone
  in board order. Numbering is the timer's (position in `planner.stations`), so
  "Station 5" on paper is slot 5 on the box.
- `src/lib/components/BomTable.svelte` — the `BomLine[]` parts list, grouped by
  category with a subtotal per group (counted pieces and metered lengths kept
  apart, since `device` mixes both), plus a `clay-button` "Copy as text" that
  writes a tab-separated table with `navigator.clipboard.writeText` and reports
  with an icon+word chip ("✓ copied" / "✕ could not copy"), never color alone.

Changed:

- `src/lib/planner.svelte.ts` — `$derived` `stations`
  (`buildStations(sprinklers, dripNets, yard.supplyLpm, seed)`), plus the three
  things the cards read from: `electrical` (`planElectrical`), `program`
  (`programForPlan` over `DEFAULT_WINDOW`), and `bom` (`billOfMaterials` over
  the materialized drip systems, concatenated with `electricalBom` and put back
  in the parts list's own fixed category/item order by a local `mergeBom`).
  `stations` guards a non-positive supply — `buildStations` throws on one.
- `src/routes/+page.svelte` — the Stations section (heading, cards, parts
  table) below the existing plan, and the `@media print` rules that hide the
  masthead, plan and zone controls so a card gets a clean page.

`program.ts` and `electrical.ts` had already landed, so the card reads its
minutes and its valve/wire from them rather than recomputing — that is the
ticket's stated preference and it keeps a card from disagreeing with the timer.
The one number worked out in the component is the locator phrase (3×3 split of
the yard box, y-down so north is the top), which exists only for reading aloud
and appears only when a zone has 2+ valves.

No new npm dependencies. No `Math.random`. Nothing in `src/lib/irrigation/`
changed.

## How it was checked

- **Print layout — Playwright, print media, real PDF.** `print-check.mjs` in
  this work directory loads the dev server, `emulateMedia({ media: 'print' })`,
  and asks Chromium for `page.pdf({ format: 'Letter' })` — the PDF the browser
  would actually print, so the `break-after: page` rules are exercised, not
  just the CSS. Result (`print-check.json`, `print-preview.pdf`): 10 pages for
  the sample yard's 8 stations. `pdftotext` per page shows page 1 = "Station
  1 — front lawn, north-west corner", page 2 = "Station 2 …", …, page 8 =
  "Station 8 — trees", pages 9–10 = the parts list. Card tops are exactly one
  card apart (890.2 px) and the tallest card is 890 px against 979 px of
  printable content height, so no card is at risk of spilling. `main`
  (the plan and zone controls) computes to `display: none` in print media.
- **On screen** — `screen-shot.mjs` → `stations-screen.png`: all 8 cards
  grouped by zone, mini plans reading as the same yard, parts table with
  subtotals and the copy button.
- `pnpm vitest --project=server --run` — 19 files, 189 tests, green.
- `pnpm check` — no error mentions any file in this ticket. The pre-existing
  scaffold noise is still there (`worker-configuration.d.ts` tsconfig
  complaint, the `demo/better-auth` scaffold, and `.svelte-kit/output` build
  artifacts svelte-check walks).
- `pnpm build` — green.
- `prettier --check` and `eslint` on all six files — clean.

## What still concerns me

- **The locator phrase repeats.** The 3×3 rule is what the ticket specifies,
  and on the sample yard it names stations 2 and 3 both "north side" (their
  centroids land in the same third) — as does the pair of back-lawn stations in
  the south-east. The phrase is a hint, not an identity; the station number and
  the mini plan disambiguate. Splitting a third further, or falling back to
  "west/east of" a sibling, would be a change to the stated rule, so I left it.
- **No component tests.** The irrigation components in this repo (PlanView,
  ZoneCard, Legend) have none, and the browser `client` vitest project is only
  used by the scaffold's examples, so I followed the convention rather than
  starting a new one here. The print behaviour — the part most likely to break
  silently — is covered by the Playwright check above, but that check is a
  script in this work directory, not a test that runs in CI. If you want it
  permanent, it wants to become an `*.e2e.ts` under Playwright's `testMatch`.
- **The clipboard can refuse.** `navigator.clipboard.writeText` needs a secure
  context and, in some browsers, a permission; the chip says "✕ could not copy"
  rather than pretending. There is no fallback selection-and-copy path.
- **`bom` recomputes on regimen changes.** It reads `this.report` (which
  `billOfMaterials` does not use, but the type wants) and `this.zones`, so a
  slider move re-runs `materialize`. It is milliseconds on the sample yard and
  the sliders stayed smooth, but on a much bigger yard that is the first thing
  I would decouple.
- **The svelte MCP tools the ticket asks for were not available in this
  session** (the MCP servers attached here are Sanity, Jam, Gmail, Calendar,
  Drive and codebase-memory — no svelte server). Runes usage was instead
  checked against the repo's own runes code (`planner.svelte.ts`,
  `ZoneCard.svelte`) and by `pnpm check` + `pnpm build` compiling clean in the
  project's forced-runes mode.
