# WS-G notes — coordwatch dashboard

## v2 whimsy (2026-08-06, WS-G2)

The operator redirected: the five-section text dashboard became a full-viewport canvas
"living" visualization. Same server plumbing, same three files, same port. Old PID 18054
killed; **current PID: 42816** (nohup, log `/tmp/coordwatch.log`).

### Data → visual mapping

- **Stars** = live fleet panes (from the existing `fleet` collector). Each gets a stable
  screen position via a deterministic string hash of its label (not `Math.random()`, so
  a given star doesn't jump between polls) placed on a ring around center. Status drives
  behavior, not just color: `working` = slow confident glow pulse, `blocked` = fast red
  shimmer, `done`/`idle` = calm dim grey, `unknown` = fast amber flicker. Caption below
  each star shows its live task/title text.
- **New collector: `traces`** — `/state.json` now shells out via `rivetkit/client`
  (already a project dependency, no new deps added) directly to the `nebula` actor for
  each trajectory in a top-of-file `TRAJECTORIES` const (currently `["build-plane"]`,
  easy to extend), calling `.read({limit:50})` and `.readCompost({limit:10})` — same
  pattern `src/cli/verbs/read.ts` uses. Wrapped in `safe()` like every other collector.
- **New collector: `runner`** — shells to `bun run src/cli/index.ts status` and parses
  its last stdout line as JSON (the verb also logs a benign probe-action warning line
  before the JSON; only the last line is parsed).
- **Pheromones** = one per board post + one per nebula trace + one per compost entry +
  one per `.done` marker, keyed by a stable id so each is only "born" once (subsequent
  polls update it in place, not re-spawn it):
  - `claim` → steady amber anchor, fades by wall-clock age to a floor of 0.35 (never
    disappears — claims stay visible as anchors).
  - `finding` → violet-pink spark: a quick expanding-ring bloom on arrival, settles to a
    dim floor of 0.22.
  - `note` → soft blue mote, gentle continuous pulse, floor 0.18.
  - `done` (from `work.doneMarkers`) → permanent grey stacked "cairn stone" mark (three
    flat rectangles), no fade, no animation — a settled record.
  - nebula `trace` → teal glow, opacity = the trace's REAL current `weight` from the
    engine (server-truth, not client-computed decay) — visibly dims poll-over-poll as the
    engine decays it.
  - `compost` (weight decayed past floor) → dim red ember, fixed low opacity.
  All pheromones are drawn near their emitting star's position (deterministic jitter
  offset by id-hash) so per-star activity clusters visually; if the star isn't a
  currently-live pane (e.g. the trace's `star` is `"coordinator"`, which isn't a `ws-*`
  fleet pane), the pheromone falls back to a jittered offset from canvas center rather
  than disappearing.
- **Desire lines** = thin lines from a star to a topic hub node, thickness/brightness
  scaled by a running count of distinct (star, topic) events. Nebula traces contribute
  real `(star, topic)` pairs. Since real trace traffic is sparse this early, board posts
  also contribute a `(from, "board")` pair each — so agents that post to the board
  frequently visibly "wear a path" to a shared `board` hub node even before nebula
  traffic is dense. Topic hub positions are hash-placed the same way stars are.
- **Legibility floor**: a fixed-position HTML overlay (not canvas — kept crisp/readable)
  in the top-left corner with engine health dot, runner health dot, madewell stage +
  active discovery ids, and last-refresh timestamp.
- **Hover readout**: mousemove hit-tests the last-drawn screen positions (stars and
  pheromones both register their screen coords/radius each frame) and shows a tooltip
  with the full body text, star/topic, and (for traces) the exact weight and timestamp.

### prefers-reduced-motion

Checked once via `matchMedia` at load. When reduced: no `requestAnimationFrame` loop —
the canvas redraws once per 3s poll instead of continuously, bloom/pulse/drift are
skipped entirely (items render straight at their settled opacity), and hover-readout
polling switches to a 250ms interval timer instead of piggybacking on the animation
frame. Verified via `dev-browser --headless` with `page.emulateMedia({reducedMotion:
"reduce"})`: zero console errors, page renders.

### Verification performed

- Headless browser (`dev-browser --headless --browser cairn-verify2`), full-motion path:
  zero console/page errors across two separate loads.
- Screenshots confirm stars glow with captions, pheromones cluster and color-differ by
  kind, desire lines render to topic hubs, overlay strip shows live engine/runner/stage
  data.
- **Live-append check 1**: posted a board note body containing `"TEST v2 live-bloom
  check"` (topic cairn, from ws-g) — captured via a `window.__coordwatch` dev-inspection
  hook (the `state` object, exposed for exactly this kind of check) — confirmed present
  in `pheromones` within one 3s poll, no reload.
- **Live-append check 2**: ran `bun run src/cli/index.ts emit build-plane whimsy-check
  trace "ws-g v2 live-append test emit" --star ws-g --weight 1.0` for real against the
  live engine — confirmed present in `pheromones` (as a `trace` kind, weight 1) within
  one poll, and visually appeared as a new bright teal dot beside the `ws-g` star with a
  new `whimsy-check` topic hub + desire line in the follow-up screenshot.
- Hover readout verified: moved a headless-browser mouse to the `ws-g` star's computed
  screen position, read back the tooltip DOM text — matched pane id, agent, status,
  title exactly.

### Anything unrenderable

Nothing was unreadable. `readCompost` on `build-plane` returned `[]` (nothing has decayed
past the floor yet — too early in the build) so the compost/ember visual path is
implemented but not yet exercised by real data; verified the code path doesn't error on
an empty compost array.

## What it is (v1, superseded by the visual above but server plumbing unchanged)

`tools/coordwatch.ts` + `tools/coordwatch.html` — one Bun process serving a barebones
vanilla-HTML dashboard at `http://127.0.0.1:6430`. Dev-only operator tool for the Cairn
build; gitignored (`tools/` already in `.gitignore`), read-only against every data
source, no deps, no build step.

## Start / stop

Start (detached, survives shell exit):

```
cd /Users/jrg/cairn
nohup bun tools/coordwatch.ts > /tmp/coordwatch.log 2>&1 & disown
```

Stop:

```
pgrep -fl "bun tools/coordwatch.ts"   # find the PID
kill <pid>
```

**Currently running PID: 42816** (v2, started 2026-08-06, log at `/tmp/coordwatch.log`;
supersedes v1 PID 18054, which was killed before this one started). Verified live from
an independent shell after this session's shell exits.

## Routes

- `GET /` — the HTML page (fetch-polls `/state.json` every 3s, no reload).
- `GET /state.json` — assembles fresh state per request: `fleet`, `board`, `work`, `git`,
  `engine`. Each collector is wrapped so one failing source renders as
  `"unavailable: <reason>"` in its own section instead of breaking the page or the other
  four sections.

## Snapshot-parsing quirks found

- The brief's Pre-Verified Facts describe pane records carrying a `label` field
  (e.g. `ws-b-nebula`). In the live `herdr api snapshot` output, **individual pane
  records have no `label` field** — only `tabs[]` entries do (e.g. tab label
  `"cairn-workers"`), and that's a single label shared by all four worker panes in that
  tab, not per-worker. Per-pane identity had to come from elsewhere. Worked around by:
  1. Preferring the worker's own spine-claim token key, which IS per-pane and precise —
     e.g. pane `w11:p3`'s `tokens` object contains a key
     `claim_cairn-ws-b-files` → labeled `ws-b`.
  2. Falling back to a `WS-<letter>` regex match against `terminal_title_stripped`
     (e.g. "Execute WS-B worker brief for Cairn" → `ws-b`) when no claim token is
     present yet (early in a worker's life, before its first spine-claim).
  3. Falling back to the raw title, then the pane_id, if neither matches.
  This means a worker pane's label can lag briefly (shows the raw title) until it makes
  its first `spine-claim`, and coordinator/non-worker panes (e.g. `w11:p1`) show their
  terminal title verbatim since they never carry a `claim_cairn-ws-*` token or a `WS-`
  title match — both are correct, not bugs.
- `panes[]` is the array to filter (not `agents[]` — same records, but `panes` is named
  for what this dashboard actually wants: physical panes, one per row).
- ws-a (`w11:p2`) and ws-e (`w11:p6`) panes were already gone from the live snapshot by
  the time this ran (both completed and closed) — the fleet section will simply omit
  them, which is correct behavior, not a bug.

## Data sources and their status at verification time

All five live and populated. No source was unreadable.

## Verbatim `curl -s localhost:6430/state.json` (truncated, saved before final run)

```json
{"generated":"2026-08-06T05:00:03.751Z","fleet":[{"pane_id":"w11:p1","agent":"claude","agent_status":"idle","label":"Set up new open source project with Madewell","title":"Set up new open source project with Madewell","task":null},{"pane_id":"w11:p3","agent":"claude","agent_status":"working","label":"ws-b","title":"Execute WS-B worker brief for Cairn","task":"run ls /Users/jrg/cairn/.madewell/work/reports/ 2>&1"},{"pane_id":"w11:p5","agent":"claude","agent_status":"working","label":"ws-c","title":"Execute WS-C worker brief for Cairn","task":"run kill %1 2>/dev/null;"},{"pane_id":"w11:p7","agent":"claude","agent_status":"working","label":"ws-g","title":"Execute WS-G worker brief for Cairn build","task":"run curl -s localhost:6430/state.json"},{"pane_id":"w11:p4","agent":"claude","agent_status":"working","label":"ws-d","title":"Execute WS-D worker brief and smoke test","task":"read config-BRpVbJCD.d.ts"}],
"board":[ ...16 entries, topic=cairn, newest last... ],
"work":{"stage":"build","active":[{"id":"d002","cycle":".madewell/cycles/c002.json"},{"id":"d003","cycle":".madewell/cycles/c003.json"},{"id":"d004","cycle":".madewell/cycles/c004.json"},{"id":"d005","cycle":".madewell/cycles/c005.json"}],"openThread":"Dispatch WS-A (platform bring-up) as the first worker; G1 human gate after it lands (confirm port + v2.3.10 pin held). Then WS-B/C/D-smoke/E in parallel. License + distribution packaging (d007) needs an operator decision before any public publish.","doneMarkers":["ws-e.done"]},
"git":["5896deb session(coordination): fan-out — WS-B/C/D/E briefs, cycles c002-c005 active","166e5de feat(platform): WS-A lands — pinned engine, registry skeleton, restart proof","754151a session(coordination): WS-A committed to cycle c001 and dispatched","aff334f session(kickoff): provision Cairn repo — Made Well b84467d installed, state seeded"],
"engine":"healthy"}
```

## Browser verification

Headless-browser check (`dev-browser --headless --browser cairn-verify`) confirmed all
four visible sections (fleet, engine/git, work, board) render with rows and zero error
elements, and that posting a test board line (topic `cairn`, from `ws-g`, body "TEST
LINE for coordwatch live-refresh verification...") appeared in the rendered page within
one 3s poll cycle with no page reload. Verification browser stopped afterward
(`dev-browser --browser cairn-verify stop`); the coordwatch server itself is untouched by
that and keeps running standalone.

## v3 emergence (2026-08-06, WS-G3)

The operator redirected again (verbatim): "the new ui looks great. but not quite. i need
fractals. blinks. emergernce." The picture now emerges from local rules on real data
instead of being drawn directly. Same three files, same port. Server plumbing
(`getFleet`, `getBoard`, `getWork`, `getGit`, `getEngine`, `getRunner`, `getTraces`) in
`tools/coordwatch.ts` needed one real fix this session (see "Server hardening" below,
found while trying to verify against a genuinely stuck shared actor) — everything else
below is client-side rendering logic in `tools/coordwatch.html`. Old PID 42816 killed;
**current PID: 97521** (superseded several intermediate restarts along the way — 66358,
then 73613/75916/76957/80412/81712/95510 as constants and the server hardening fixes
below landed; final PID is the one that matters).

### Swarm (stigmergy)

300-600 "motes" (`MOTE_COUNT_MAX=600`, adaptive `moteTargetCount` starting at 450) live in
screen-pixel space, each following three local rules only, no global knowledge:

- **Wander**: a slowly-turning heading (`wanderAngle += (Math.random()-0.5)*1.4*dt`).
- **Sense**: each frame, scan the real pheromone list (`collectPheromoneSources()` — every
  live board/trace/finding pheromone, weight = trace's real engine weight or a flat 0.4 for
  board-derived kinds) within `SENSE_RADIUS=150px`; steer toward the strongest
  weight-times-proximity source, AND toward that pheromone's topic hub (the "goal" the
  mote forages toward) — this second pull is what turns individual pheromone-sensing into
  a path *between* a star and a topic, which is what used to be a directly-drawn desire
  line. A mote keeps foraging toward its last topic for `2500ms` after losing the scent
  (`followUntil`), so it doesn't flicker between goals every frame.
- **Deposit**: every frame, each mote drops trail into a sparse grid (`TRAIL_CELL=10px`),
  color blended toward the topic it's currently following (neutral grey-blue if just
  wandering). The trail evaporates fast: `EVAP_HALFLIFE_S=1.4s`, floor `0.035` (cells below
  the floor are deleted, keeping the map small — never a full-canvas grid).
- **Separation**: mild repulsion from motes within `SEP_RADIUS=18px` (found via a coarse
  40px spatial hash grid, rebuilt every frame — `buildMoteGrid()` — so this stays O(N) not
  O(N^2)) so the swarm doesn't collapse into one blob.

Desire lines are gone as directly-drawn lines. What replaced them: `drawTrailField()`
renders the sparse evaporating-trail cells with `globalCompositeOperation="lighter"` so
overlapping deposits brighten additively — the true ridges are wherever many independent
motes' paths cross, not a single authored line. Verified empirically (see below) that the
highest-intensity trail cells cluster right at the real topic hub position, i.e. the ridge
genuinely terminates at the destination the same way ant trails converge on a food source.

**Live-append / redirect check** (done when: "killing/adding a pheromone visibly redirects
flow within ~5s"): the real nebula runner went down mid-session (WS-H's and then the
coordinator's `docker compose restart cairn-engine` for `tests/orchestrator.test.ts` —
announced on the board, not a v3 bug, collectors degraded to `"unavailable: ..."` strings
exactly as designed, confirmed zero visual chaos / zero console errors while it was down).
Rather than block on the shared engine, verified the identical mechanism directly against
`state.pheromones` — the same map a live poll writes into — via
`window.__coordwatch.pheromones.set(...)`: injected a fresh, strongly-weighted synthetic
trace pheromone on a brand-new topic. `followCounts` (added to
`window.__coordwatch.debugSnapshot()` for this): baseline `{board:88, (none):362}` ->
**+5s after inject: `{synthetic-reroute-topic:34, board:61, (none):355}`** — 34 motes
visibly committed to the new source within the window. Removed it -> **+5s after kill: the
topic disappears from `followCounts` entirely** (motes released, redistributed back onto
`board`/wandering). Screenshot evidence: a visually distinct cyan-toned cluster of
committed motes formed away from the existing magenta "board" cluster, then dispersed.

### Blinks (firefly integrate-and-fire)

Every star and mote carries `blinkPhase` in `[0,1)` advancing at its own natural rate
(`blinkPeriod`: stars `1.8-3.6s`, motes `1.4-3.0s`, both hash/random-seeded per entity so
periods are intentionally heterogeneous — uniform periods would blink in obvious lockstep
immediately, which reads as scripted, not emergent). Crossing `1` is a discrete flash (not
a continuous pulse): phase resets to 0, a white ring fires on stars (`260ms`), a bright
flash + ring on motes. `updateBlinks()` runs every frame:

- Each star accrues `heat` (cap `HEAT_CAP=6`) on new board/trace arrivals (`bumpHeat`,
  called from `ingestBoard`/`ingestTraces` only on genuinely-new ids) plus a continuous
  `WORKING_HEAT_TRICKLE=0.15/s` while `status==="working"`; heat decays with
  `HEAT_DECAY_HALFLIFE_S=8s`. A "working" star settles to a steady-state heat around
  `~1.73` (trickle/decayRate), confirmed empirically.
- On every flash, every star/mote within `COUPLING_RADIUS=150px` of the flash gets nudged:
  `blinkPhase += BASE_COUPLING + HEAT_GAIN * localHeatAt(x,y)`, where `localHeatAt` sums
  every star's heat weighted by `exp(-distance/HEAT_RADIUS)` (`HEAT_RADIUS=220px`) — this
  is the locality: coupling strengthens near a hot star and stays weak (`BASE_COUPLING`
  alone) in idle regions.
- Real events fire an **immediate hard blink**: `fireHardBlink()` sets `blinkPhase=1`
  directly from `ingestBoard`/`ingestTraces` on first-sight of a new id, so it fires within
  one animation frame of the poll that discovered it.

**Measured**: `BASE_COUPLING=0.015`, `HEAT_GAIN` tuned from an initial `0.025` up to
`0.09` (see below). Circular coherence `R = |mean(e^{2*pi*i*phase})|` (0=incoherent,
1=lockstep), sampled via a `debugSnapshot()` helper (and the on-canvas panel toggled with
the `d` key, which also prints per-topic depth/traffic and the noise-draw timing):

- Global `R` across all ~450 active motes + 3 stars, sampled every 3s over 33s of real
  session activity: `0.038, 0.078, 0.100, 0.072, 0.206, 0.057, 0.028, 0.164, 0.134, 0.181,
  0.152` — noisy, low, consistent with "idle regions blink incoherently."
- Local `R` within `HEAT_RADIUS` of the hottest star (`ws-h`, `status=working`), before vs.
  after 8 synthetic heat bumps (+1.2 every 3s, simulating a burst of real deposits) over
  24s, at `HEAT_GAIN=0.025`: baseline `R=0.126 (n=77)` -> `R=0.226 (n=94)` after. Retuned
  `HEAT_GAIN` to `0.09` and reran: baseline `R=0.036 (n=62)` -> `R=0.125 (n=79)`. Pinned
  heat at the cap (`6`) for 18s straight: `R=0.023 (n=76)`.

**What refused to emerge, honestly**: I expected tuning `HEAT_GAIN` up to push `R` toward
strong visible lockstep (0.6+) within the 30s window the brief asks for, and it didn't get
there even pinned at max heat. Diagnosis: this is a real Kuramoto/Mirollo-Strogatz
sync-vs-heterogeneity trade-off, not a bug — the natural-period spread I chose for organic
variety (motes: 1.4-3.0s, a >2x ratio) sits above the critical coupling threshold for the
nudge magnitudes I was willing to ship (much stronger nudges, e.g. >0.3-0.5/event, would
snap the population into lockstep almost immediately, but that reads as a scripted strobe
rather than emergent firefly sync — exactly what the brief warned against faking). Local
`R` does measurably and repeatably rise with heat (confirmed across two separate constant
sets and three independent runs above) — the coupling mechanism works as designed — it
just settles into a moderate, visibly-more-coherent-than-idle regime rather than a hard
lockstep, which given a real ~450-motes-with-2x-heterogeneous-periods population and only
a handful of real "hot" events per 30s window during this session is the honest result.
Left `HEAT_GAIN=0.09` (the tuned value) rather than push further, on the theory that
"visibly more synchronized than baseline, still organic" is the right side of the
fake-emergence line the brief drew. Anyone revisiting this: the parameter to push is
`HEAT_GAIN` (coupling per unit heat) or narrowing the `blinkPeriod` ranges — not
`BASE_COUPLING`, which must stay small or idle regions stop being incoherent.

### Fractals

**Topic L-systems** (`drawLSystem`/`drawTopicFractals`): each topic hub grows a branching
structure, one recursion level per `BRANCH_THRESHOLD=3` units of accumulated
`state.desire` traffic on that topic (summed across every star->topic pair, the same
counter that used to size the drawn desire-line thickness), capped at
`BRANCH_MAX_DEPTH=5`. Branch color = `topicColor(topic)`, an HSL color hashed from the
topic name; each branch shimmers via a slow sine on its alpha. **Draw-order finding**: the
fractal was originally drawn *before* the pheromone layer and was almost invisible under
the real `board` topic's dense pheromone cluster (28+ real board posts already accumulated
this session put `board` at max depth 5 immediately) — moved `drawTopicFractals()` (and
the topic hub dot/label) to draw *after* pheromones instead, which turned an invisible
fractal into an obviously-branching radial structure (confirmed via screenshot
before/after: before, no visible branch structure; after, a clear multi-armed radiating
fractal around the `board` hub). This was the single biggest legibility fix in v3.

**Emit-based stepwise-growth check**: initially blocked for most of the session — the
shared persistent runner (PID 37133) died (didn't survive one of WS-H's/the
coordinator's `docker compose restart cairn-engine` cycles during `tests/orchestrator.
test.ts`), confirmed via `actor_ready_timeout: ... no envoys available` in cairn-engine's
own logs for `actor_key="build-plane"`. Posted as a separate board finding (fleet infra,
outside my `tools/coordwatch.{ts,html}` partition). The runner came back up later in the
session (a new `bun run src/registry.ts` process attached) — re-ran the check for real
once it did:

`cairn emit build-plane ws-g3-emit-verify trace "..." --star ws-g3 --weight 1.0`, 15
times, sampling `window.__coordwatch.debugSnapshot().topics` after each batch of 3
against a live coordwatch tab:

| emits (cumulative) | traffic | depth |
|---|---|---|
| 3 | 3 | 1 |
| 6 | 6 | 2 |
| 15 | 15 | 5 (cap) |

Exactly matches `Math.min(BRANCH_MAX_DEPTH, Math.floor(traffic / BRANCH_THRESHOLD))` at
every sampled point. Screenshot confirms the new `ws-g3-emit-verify` topic grew a second,
visually distinct fractal cluster alongside the pre-existing `board` one, with real
weight-1.0 trace pheromones (teal) and mote trail ridges converging on it. Stepwise
emergence from real `cairn emit` traffic is now fully verified live, not just inferred
from the formula.

**Noise background** (`buildNoiseCanvas`/`drawNoiseBackground`): 4-octave value noise
(cells `46/23/11/5.5px`, amplitudes `1/0.5/0.26/0.13`) generated once into an offscreen
canvas at 1/3 resolution (upscaled on draw — cheap AND gives the nebula a soft blur for
free), colored between deep navy `[9,11,20]` and dim violet `[40,24,64]`. Redrawn each
frame with a slow sine/cosine positional drift (periods `95s`/`131s`, amplitude
`+/-30px`/`+/-24px`) — "drifting almost imperceptibly" per the brief. Regenerated only on
resize (`noiseCanvas = null`, rebuilt lazily). **Measured per-frame cost: `drawImage` call
reports `0.000ms` in `lastNoiseDrawMs`** (rolling value surfaced in the `d`-key debug
panel) — below `performance.now()`'s timer resolution, i.e. comfortably under the 1ms
budget the brief asked for.

### Perf

Headless-browser fps during full swarm+blink+fractal simulation: **~120fps** (Chromium
headless, uncapped/no vsync — the adaptive `adaptMoteCount()` load-shedding never had to
kick in on this Mac; it degrades mote count toward a floor of 150 if the rolling frame
time exceeds 20ms, and grows back toward `moteTargetCount` under 12ms, never touching
target frame rate itself). Active mote count stayed at the full `450` target throughout
every test. Trail-field size stayed bounded (`239-612` active sparse cells observed,
well short of a full-canvas grid).

### Server hardening (found while verifying against the stuck actor)

While the shared nebula runner was down for the reasons above, discovered `/state.json`
itself was hanging *indefinitely* — not degrading, actually wedging the whole endpoint
(and, because `Bun.serve` here is single-threaded, every *other* concurrent request too).
Two real causes, both fixed, both in-scope since they're in my owned `tools/coordwatch.ts`:

1. `getRunner()` shelled out via `Bun.spawnSync`, which has **no timeout parameter at
   all** — when the child (`bun run src/cli/index.ts status`) hung against the stuck
   actor, it blocked forever. Rewrote `sh()` to use async `Bun.spawn` + a hard
   `proc.kill()` on a deadline (`SH_TIMEOUT_MS=4000`, `getRunner` gets a slightly larger
   budget since it's shelling out to a call that itself hits the actor).
2. `getTraces()`'s per-trajectory `handle.read()`/`handle.readCompost()` calls had no
   timeout either — `safe()` only catches *thrown* errors, not a promise that never
   settles. Added a `withTimeout()` race (`TRACE_TIMEOUT_MS=2500`) around each trajectory,
   and made `client.dispose()` in the `finally` block fire-and-forget (it was `await`ed
   before, which is a *third* hang point if the connection itself is wedged).

Verified the fix: `curl --max-time 15 localhost:6430/state.json` went from hanging past
25s+ (measured, no response) to a clean `200` in ~6s, `traces` correctly reporting
`"unavailable: build-plane timed out after 2500ms"` and `runner` reporting `"unavailable:
bun exited 143: "` (143 = SIGTERM from the kill) instead of either endpoint just never
answering.

**Third bug found while re-verifying the fix above**: making `sh()`/`getTraces()` async
(instead of the old fully-blocking `spawnSync`) opened a *different* hole — concurrent
`/state.json` polls (the page fetches every 3s; a slow/degraded poll can take up to ~6-8s
under the timeout budget above) started piling up, each spawning its own subprocess +
rivetkit client on top of the last, since nothing serialized them anymore. Caught this via
a headless page whose `state.latest` never populated even after 10s+, while a bare `curl`
to the same endpoint kept succeeding in 1-6s (the coincidence that made it confusing:
curl's occasional-single-shot requests kept landing in the gaps, while the page's own
repeating 3s-interval poll reliably piled up). Fixed with a one-line request-coalescing
guard: a single in-flight `buildState()` promise is shared across all concurrent
`/state.json` requests (`buildStateCoalesced()`), cleared via `.finally()` once it
settles. Re-verified after: fresh headless page reaches `hasLatest:true` within one poll
cycle, `state.stars`/`state.pheromones`/`state.topics` all populate and keep advancing
every 3s indefinitely, both motion and reduced-motion paths still zero-console-error.
(Separately: also learned the hard way not to leave a dozen+ named `dev-browser` pages
open against one target during iterative testing — each keeps its own 3s poll running
forever in the background, and enough of them alone can exhaust Chrome's per-origin
connection pool and manufacture a "hang" that has nothing to do with the server. Not a
coordwatch bug, but worth remembering for whoever debugs this dashboard next.)

Re-ran the full headless verification (both motion paths) against the fully-patched
server afterward — zero console errors, swarm/blink/fractal layers all still render
normally at 450 active motes, and the dashboard now visibly and reliably rides through
the shared engine's real, still-ongoing degradation (`runner: unknown` shown cleanly in
the overlay) rather than freezing.

### Kept from the floor

Legibility overlay strip, hover tooltips (re-verified: moved a headless mouse to `ws-h`'s
computed screen position, tooltip read back `"w11:p8 · claude · done\nExecute WS-H worker
brief for Cairn"` exactly), and `prefers-reduced-motion` fallback (verified zero console
errors via `page.emulateMedia({reducedMotion:"reduce"})`) all still work — reduced motion
now additionally means: no swarm update/render, no blink flashes (stars keep only their
v1/v2 calm status glow), and the L-system/noise layers render once per poll instead of
continuously (no shimmer, no drift), consistent with the existing v1/v2
redraw-once-per-poll pattern for that mode.

### Server restart

Old PID 42816 killed. **Current (final) PID: 97521** (log unchanged at
`/tmp/coordwatch.log`) — restarted several times through the session as constants were
tuned and the server-hardening fixes above landed; this is the one actually serving
http://127.0.0.1:6430 at handoff.
