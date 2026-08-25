# T-009-03 — lateral rendering

## What changed

Four files, all rendering. No solver, no hydraulics, no new npm dependencies.

**`src/lib/irrigation/drip-path.ts`** — `dripDrawing(net, radiusM, cls)` takes the
pipe class as a third argument (default `lateral-13mm`, so every existing caller
is untouched). The class is what decides which corners the run sweeps and which
buy an elbow, and a routed network is now laid in three different materials:
13 mm poly drip, 19 mm poly lateral, and rigid 25 mm PVC mainline. PVC is
`rigid` in `PIPE_BEND_POLICY`, so its corners now correctly draw square with a
fitting dot instead of sweeping the way poly does.

**`src/lib/components/PlanView.svelte`**

- New `pipes` layer, drawn under the heads and under the drip tubing: the
  routed mainline (`planner.manifold.runs`) as 25 mm PVC, and every station's
  lateral tree (`planner.laterals`) as 19 mm poly. Both go through `PipeRun`,
  so the linework is T-001-07's and nothing here paints a pipe a zone color.
- **Risers.** Each `LateralHead` carries the cell its pipe stops in and how far
  short of the head that is. A stub is drawn from that cell center to the head,
  in the same 19 mm poly, so a head is never floating off its own lateral —
  which is the screenshot criterion. Zero-length stubs are dropped.
- Elbow dots for the mainline and the laterals, the same ring the drip already
  draws.
- Valve boxes drawn as boxes, so the mainline arrives somewhere instead of
  stopping in open ground.
- The drip layer's supply hop to a control-zone kit used to be a straight line
  from the tap, marked in a comment as a stand-in until T-009-02 landed the
  trench. It now leaves the valve box that zone's own solenoid sits in
  (`valveBoxOf`), falling back to the tap when there is no box. Still a
  straight last hop — see Concerns.

**`src/lib/components/StationMiniPlan.svelte`** — the card's mini plan now
carries the supply side too, filtered the way the card already filters heads and
drip: this station's lateral tree and risers at full strength, everyone else's
`muted`; the mainline legs the water crosses to reach *this* station's box at
full strength, a leg that carries on to the other box muted; this station's
valve box drawn, the other stepped back. Print rules extended so a valve box
stays an outline rather than being painted solid by the existing `.own` rule.

**`src/lib/components/Legend.svelte`** — a "Pipes" toggle beside "Heads" and
"Drip"; the drip toggle is unchanged. The "what the lines are" row now shows
whenever either layer is on.

`planner.svelte.ts` also gained the `pipes` key on `layers` and in
`toggleLayer`'s union. That edit is **not** in this ticket's commit: the
concurrent T-009-02 thread included `planner.svelte.ts` in its own
`commit-ticket` while both threads had it open, so the change landed in
`381801a`. It is present and correct in the tree; flagging it because the
history attributes it to the wrong ticket.

## How it is tested

- `pnpm vitest --project=server --run` — 448 passing. Two failures, both in
  T-009-02's own in-flight files (`electrical.test.ts` "puts a drip station's
  valve at its network source cell", `manifold.test.ts` "routes the mainline
  through diggable ground"). Neither touches drawing; `drip-path.test.ts` is
  green (10/10), which is the suite that covers the one non-Svelte file here.
- `pnpm build` — clean. `svelte-check` reports no error in any file this ticket
  touches; every remaining `src/` error is the pre-existing drizzle/better-auth
  scaffold CLAUDE.md already calls out.
- **Screenshot criterion, checked by hand** against the sample yard at the
  default zoom (Chromium, 1440 × 1400, 2× DPR):
  - every head sits on 19 mm poly — no floating heads;
  - the mainline reads as 25 mm PVC, off-white core in an ink casing, dashed
    for buried, tap → box-2 → box-1;
  - hover titles read `19 mm poly — 39.0 m run`, `25 mm PVC — 4.5 m run`, the
    same words the parts list prints;
  - toggling "Pipes" removes laterals and mainline together and leaves the drip
    tubing and heads alone;
  - `emulateMedia({media:'print'})` on a station card: this station's pipe black
    and dashed, everyone else's gray and dashed, boxes as outlines — legible in
    grayscale.

  Those checks were run from a scratch Playwright script, not committed. There
  is no automated screenshot test in this repo to add them to.

## Concerns

1. **No automated coverage for any of it.** The three Svelte files are checked
   by eye. `PlanView.svelte.test.ts` is a browser-project test that deliberately
   turns the pipe layers off, and there is no visual-regression harness here. A
   test that asserts "every head has a `<title>`-bearing 19 mm run ending on it"
   would be worth a follow-up ticket.
2. **The last hop to a drip kit is still a straight line.** It leaves the right
   place now (the valve box) but nothing routes it down a trench; laterals.ts
   only routes sprinkler stations. Honest but not yet true.
3. **Mainline and laterals overlap where they share a trench.** They do in
   reality, and the mainline is drawn first (deeper), so near the boxes a
   lateral paints over it. The hover title disambiguates; the picture alone does
   not.
4. **`VALVE_BOX_M = 0.6` is duplicated** in `PlanView.svelte` and
   `StationMiniPlan.svelte`. It belongs in `linework.ts` beside the other
   drawing constants, but `linework.ts` is not this ticket's file and T-009-02
   was live in that neighborhood.
5. The two failing tests above are T-009-02's to close, not this ticket's.
