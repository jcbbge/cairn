# WS-G2 — coordwatch grows whimsy: see the stars, the pheromones, the stigmergy

Model tier: sonnet

You are the same WS-G worker, continuing in your pane. The operator saw coordwatch v1 and
redirected (verbatim): "no. i need whimsy. i want to see agents. and what they are doing.
the stigmergy. the pheromones." The five-section text dashboard is the wrong register —
they want to SEE the coordination model itself: agents as living stars, coordination
signals as glowing pheromone deposits that bloom and fade, well-walked paths thickening
into desire lines. Rebuild the PAGE as a living visualization; keep your server plumbing.
Still: vanilla, zero deps, no frameworks, no build step, one bun process, 127.0.0.1:6430.
Whimsy in the rendering — not in the engineering. Do NOT use emojis anywhere (glow, orbit,
and motion are the whimsy budget).

## Pre-Verified Facts (lead verified personally, 2026-08-06, in the last 10 minutes)

- Your v1 server + collectors work (verified live: `/state.json` returns real fleet/board/
  work/git/engine data). Keep them; this is a re-skin plus one new collector.
- **Real nebula traces are now live.** The coordinator wired WS-B's nebula actor into
  `src/registry.ts` and a persistent runner is UP (PID 29522, log `/tmp/cairn-runner.log`).
  Verified end-to-end just now:
  `bun run /Users/jrg/cairn/src/cli/index.ts read build-plane` (with the repo's `.env`
  loaded, e.g. run via `cd /Users/jrg/cairn && bun run src/cli/index.ts ...`) returns real
  trace JSON lines: `{"id","ts","star","topic","kind","body","weight"}`. Trajectory
  `build-plane` exists with at least one trace. `weight` decays over time engine-side and
  below-floor traces move to compost (`readCompost` action) — decay is REAL, you can
  render it from the actual weights.
- Board lines (`~/.tower/board.jsonl`, topic `cairn`) remain the richest live activity
  feed for the BUILD fleet (claims/findings/notes with `from` and `ts`).
- Fleet status via `herdr api snapshot` as you already parse it (your token/title
  workaround stands; the label field really is absent — your finding, confirmed).
- The nebula CLI verb `lines <trajectory> <topic>`... exists but desire-line data will be
  sparse this early; derive visual desire lines from board/trace traffic frequency too.

## Parallel Work Notice

WS-C (gate) and WS-D (adapter) still run live in this repo. Same partition as before,
plus nothing new: you own ONLY `tools/coordwatch.ts`, `tools/coordwatch.html`,
`.madewell/work/reports/ws-g-notes.md` (append a v2 section). Do not touch `src/**`,
`tests/**`, `scripts/**`, `package.json`. Post claims/updates to the board as before
(from=`ws-g`).

## Tower (mid-run communication)

Same as your original brief: deliverable via `mcp__tower__send_to_user` (from=`ws-g`),
progress at checkpoints, `spine-report` per unit, keep your spine-claim heartbeat alive.

## Tasks

1. **New collector** — add `traces` to `/state.json`: shell to the cairn CLI (`read`)
   for trajectory `build-plane` (and make trajectory list a top-of-file const, easy to
   extend), last ~50 traces with their REAL current weights; plus `compost` (last ~10 via
   readCompost) if cheap. Degrade gracefully when the runner is down. Done when:
   `curl -s localhost:6430/state.json` shows real trace objects with weights.
2. **The living page** — replace the v1 layout with a full-viewport canvas
   (requestAnimationFrame, vanilla JS):
   - **Stars** — every live fleet agent (you, ws-c, ws-d, the coordinator) is a named
     star: soft glow, gentle idle drift; status shown by behavior — working = slow
     confident pulse, blocked = urgent red shimmer, done/idle = calm dim, unknown =
     flicker. The operator should be able to tell WHO is doing WHAT at a glance: show
     each star's current activity line (from your fleet collector's task/title data)
     as a small caption near it.
   - **Pheromones** — every board post and every nebula trace is a deposit: it BLOOMS
     when new (bright, expanding ring) near its emitting star, then fades with age —
     nebula traces fade by their REAL weight (weight 1.0 = vivid, near-floor = ember);
     board posts fade by wall-clock age. Kind matters: claims read as anchors
     (steadier), findings as bright sparks, notes as soft motes, done as a settled
     cairn-stone mark.
   - **Desire lines** — recurring (star -> topic) traffic draws a faint line that
     thickens/brightens with each repeat; unused lines fade. Even approximate is fine —
     the point is seeing paths emerge.
   - **Legibility floor** — a thin overlay strip (corner) with: engine health dot,
     runner health dot, madewell stage + active ids, last-refresh time. Hover (or
     nearest-point) on any pheromone shows its full body text in a small readout. New
     board/trace items must appear within one 3s poll, no reload.
3. **Feel** — calm, deep-space, dark; ~60fps with <100 elements; motion is slow and
   organic (no bouncing UI, no confetti). If it looks like a screensaver that happens to
   be true, you've hit it. Respect prefers-reduced-motion (fall back to static positions,
   opacity-only changes).
4. **Verify + notes** — headless-browser check: zero console errors, stars present,
   posting one test board note (type=note, body marked "TEST ... ignore") appears as a
   bloom within one poll; a fresh `cairn emit` on build-plane appears likewise (run it
   from your shell). Append a "v2 whimsy" section to ws-g-notes.md (how it maps data ->
   visuals, the trajectory const, anything unrenderable). Restart the detached server
   process cleanly (kill old PID from your notes, start new, record new PID). Done when:
   http://localhost:6430 is LIVE showing the living view with real data.

## Constraints

Same as v1: your three files only, read-only against all sources, no deps, 127.0.0.1
only, no commits, never write under `~/.tower/` (posting via the Tower MCP/board tools is
fine and is not a file write by you).

## Report back with

Board finding + `mcp__tower__send_to_user` (kind=deliverable, from=`ws-g`): files, URL,
new PID + stop command, what each visual encodes (one line each), verification evidence
(console-clean + the two live-appearance checks). Then, literal final action:
`touch /Users/jrg/cairn/.madewell/work/reports/ws-g2.done`
