# WS-G notes — coordwatch dashboard

## What it is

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

**Currently running PID: 18054** (started 2026-08-06, log at `/tmp/coordwatch.log`).
Verified live from an independent shell after this session's shell exits.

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
