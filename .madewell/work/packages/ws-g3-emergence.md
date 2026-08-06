# WS-G3 — coordwatch v3: fractals, blinks, emergence

Model tier: sonnet

You are the WS-G3 worker for the **Cairn build** (`/Users/jrg/cairn/`), inheriting the
coordwatch living visualization. The operator saw v2 and redirected (verbatim): "the new
ui looks great. but not quite. i need fractals. blinks. emergernce". Read the v1/v2
context FIRST: `.madewell/work/reports/ws-g-notes.md` (data collectors, visual mapping,
quirks — all still valid). Same iron rules: vanilla, zero deps, no build step, one bun
process on 127.0.0.1:6430, canvas + requestAnimationFrame. Do NOT use emojis anywhere.

The design intent, unpacked — make the picture EMERGE from simple local rules operating
on real data, instead of drawing it directly:

- **Emergence** — introduce a particle swarm (a few hundred "motes"/ants). Each mote
  follows LOCAL rules only: wander; sense nearby pheromone deposits (the real board
  posts + nebula traces v2 already renders, attraction scaled by their REAL current
  weight); deposit a tiny, fast-evaporating trail of its own as it moves; mild
  separation so they don't clump into a blob. Desire lines STOP being drawn directly —
  they emerge as bright ridges where mote traffic actually flows between stars and
  topics. When a new trace blooms, the swarm should visibly reroute toward it over a few
  seconds. That is stigmergy, simulated by the same mechanism the product implements.
- **Blinks** — stars and motes carry firefly-style oscillators: discrete blink flashes,
  not continuous pulses. Couple them weakly (Kuramoto/integrate-and-fire: seeing a
  neighbor flash nudges your phase). Idle regions blink incoherently; sustained activity
  (many deposits from one star, working status) strengthens coupling locally so
  synchronized blinking VISIBLY EMERGES around hot spots and decays when they cool.
  Real events (a new board post / trace arriving in a poll) fire an immediate hard blink
  at the source.
- **Fractals** — two places, both data-driven: (1) topic nodes grow L-system branch
  structures — one branching iteration added per threshold of accumulated traffic on
  that topic (recursion depth = how walked the trail is; capped ~5 deep), branches carry
  the topic's pheromone color and shimmer faintly; (2) the nebula background becomes
  layered fractal value-noise (precompute octaves to an offscreen canvas once — do NOT
  compute noise per frame), drifting almost imperceptibly.

## Pre-Verified Facts (lead verified personally, 2026-08-06)

- coordwatch v2 is RUNNING (PID 42816, log /tmp/coordwatch.log, kill+restart per the
  notes file). Server collectors all work: fleet/board/work/git/engine/runner/traces
  (real nebula traces incl. compost, TRAJECTORIES const currently ["build-plane"]).
  /state.json verified live minutes ago.
- Engine healthy; persistent runner UP serving hello/nebula/gate (PID 37133).
  A REAL fleet is visible right now: coordinator pane w11:p1 + WS-H worker pane w11:p8
  (building the orchestrator actor — your swarm will have live activity to feed on).
- WS-H may `docker compose restart cairn-engine` during your run (announced on the board
  first) — your collectors already degrade gracefully; make sure the swarm/canvas also
  rides through a few failed polls without visual chaos (freeze decay, don't spasm).
- Everything in ws-g-notes.md v1/v2 sections (snapshot label quirk, spine-token identity
  fallback, status-verb semantics) still applies.

## Parallel Work Notice

WS-H runs concurrently but touches only `src/actors/{orchestrator,telemetry}.ts` +
`tests/orchestrator.test.ts`. You own ONLY: `tools/coordwatch.ts`,
`tools/coordwatch.html`, `.madewell/work/reports/ws-g-notes.md` (append a v3 section).
Nothing else, no commits, no package.json. Read the board, then CLAIM (type=claim,
from=`ws-g3`, files + pane id).

## Tower (mid-run communication)

Same protocol as every Cairn worker: deliverable/progress via `mcp__tower__send_to_user`
(from=`ws-g3`); `mcp__tower__ask_user` for blocking decisions; spine-report per unit;
first action `spine-claim claim "cairn:ws-g3-files" --ttl 30` + heartbeats, release when
done. (The prior worker's `cairn:ws-g-files` claim may still linger — yours is the live
one.)

## Tasks

1. **Swarm engine** (emergence) — motes with the local rules above, fed by the existing
   3s poll data; evaporating mote-trail field rendered as the new desire-line layer
   (remove the directly-drawn v2 lines). Target: 300-600 motes at ~60fps on this Mac —
   use a coarse spatial grid for neighbor/pheromone lookups; degrade mote count, never
   frame rate. Done when: killing/adding a pheromone (post a marked test note) visibly
   redirects flow within ~5s, and ridges form along genuinely-trafficked routes.
2. **Blink layer** — firefly oscillators + weak coupling + event-triggered hard blinks,
   as unpacked above. Done when: a hot star's neighborhood visibly synchronizes within
   ~30s of sustained activity and desynchronizes after it goes quiet (verify by watching
   phase variance in a debug readout you can toggle with the `d` key, and note the
   numbers in your report).
3. **Fractal layer** — L-system topic growth (traffic-thresholded recursion, capped) +
   precomputed drifting noise background. Done when: emitting N traces on a fresh topic
   (script it via `cairn emit` from your shell) grows its branch depth stepwise, and the
   background costs <1ms/frame (measure, report the number).
4. **Keep the floor** — the v2 legibility strip, hover tooltips, reduced-motion fallback
   (static render: no swarm, no blinks, fractals rendered once) all survive. Restart the
   detached server cleanly (kill 42816, record new PID). Done when: http://localhost:6430
   is LIVE as v3, zero console errors in headless verification (both motion paths), and
   the two live-append checks from v2 still pass.
5. **Notes** — append v3 section to ws-g-notes.md: the local rule constants (sense
   radius, evaporation rate, coupling strength, branch thresholds), the emergent
   behaviors you actually observed, perf numbers, anything that refused to emerge.

## Constraints

Same as v1/v2: your three files only, read-only data sources, no deps, 127.0.0.1 only,
no commits, never write under `~/.tower/` (Tower MCP posts are fine). Whimsy budget is
motion and light — still no emojis, no text-decoration kitsch. If a rule set devolves
into noise or gridlock, tune constants and say so in notes — do not fake the emergence
with scripted paths (the operator asked for the real thing; a fake defeats the point).

## Report back with

Board finding + `mcp__tower__send_to_user` (kind=deliverable, from=`ws-g3`): files, URL,
new PID + stop command, one line per emergent mechanism (rule -> observed behavior),
perf numbers (fps, mote count, background ms/frame), sync-variance numbers, verification
evidence. Then, literal final action:
`touch /Users/jrg/cairn/.madewell/work/reports/ws-g3.done`
