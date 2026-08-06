# WS-E — CLI + observability (emit/read/watch/lines/status) + README quickstart

Model tier: sonnet

You are the WS-E worker for **Cairn** (`/Users/jrg/cairn/`), an open-source stigmergic
coordination substrate on Rivet Actors. You build the human/agent surface: the `cairn`
CLI (five verbs now; two more — ask/answer — arrive from WS-C at merge) and the draft
README quickstart that a stranger will later use to bring the system up cold. The CLI
must work identically from Claude Code, pi, and a plain shell — cross-harness by
construction, via env alone. Read
`/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` FIRST: trace schema,
partition map, the verb-module contract you share with WS-C, hard laws. Do NOT use
emojis anywhere.

## Pre-Verified Facts (lead verified all of these personally, 2026-08-06)

- Engine RUNNING: `cairn-engine` (`rivetdev/engine:2.3.10`) healthy on
  `http://localhost:6420`; `RIVET_ENDPOINT` + token in `/Users/jrg/cairn/.env` (bun
  auto-loads `.env` on `bun run`; a plain shell needs the env exported — your README
  section must say so). Client exemplar: `scripts/restart-proof-client.ts`
  (`createClient(process.env.RIVET_ENDPOINT)` then
  `client.<type>.getOrCreate([key]).<action>()`). `rivetkit@2.3.10` installed.
- Bring-up notes with every doc URL and the cold-start sequence:
  `.madewell/work/reports/ws-a-notes.md` — this is your README raw material. Key facts
  recorded there: the runner (`bun run src/registry.ts`) is a host process outside
  compose and must be running for actions to be servable; engine health is only on the
  internal `:6421` (public `:6420` root 308-redirects to `/ui/`, which is a usable
  liveness signal).
- rivetkit broadcasts events to subscribed connections (`c.broadcast()`; kickoff
  research, pass-2 verified). The lead did NOT verify the client-side subscription API
  shape in 2.3.10 — resolve from https://rivet.dev/docs (actors → events/clients pages)
  or the `rivet-dev/rivet` monorepo (`rivetkit-typescript/`; NEVER the
  `rivet-dev/rivetkit` repo name — it redirects somewhere unrelated). Record URLs used.

## Parallel Work Notice

THREE sibling workers run concurrently: WS-B (nebula actor — your verbs call it by key
`["nebula", <trajectory>]`; if its actions aren't live yet, build and test your verbs
against a self-contained dev registry hosting a minimal nebula stand-in that honors the
shared schema, and flag the seam in your report — coordinator swaps wiring at merge;
never import WS-B's files; name the stand-in actor TYPE `nebula_dev_e`, never `nebula`,
so your dev runner cannot collide with WS-B's real actor type on the shared engine), WS-C (gate + your two sibling verbs, same contract), WS-D
(adapter; sole owner of `package.json`/`bun.lock`). You own ONLY: `src/cli/index.ts`,
`src/cli/verbs/emit.ts`, `read.ts`, `watch.ts`, `lines.ts`, `status.ts`,
`.madewell/work/reports/ws-e-notes.md`. README.md is COORDINATOR-owned — you deliver its
draft content inside your notes file, not at the repo root. New deps: note in report; do
not edit `package.json`. Ignore uncommitted changes elsewhere. Read the board, then
CLAIM (type=claim, from=`ws-e`, list files + pane id).

## Tower (mid-run communication)

- Verbatim results: `mcp__tower__send_to_user` (kind=deliverable, from=`ws-e`); urgent:
  kind=alert; numeric checkpoints: kind=progress.
- Decisions only the coordinator/user can make: `mcp__tower__ask_user`, poll
  `mcp__tower__check_inbox` while continuing.
- Self-report: `/Users/jrg/herdr-spine/bin/spine-report task|verdict "..."` per unit.
- First action: `/Users/jrg/herdr-spine/bin/spine-claim claim "cairn:ws-e-files" --ttl 30`,
  heartbeat ~10s, release when done.

## Tasks

1. **CLI skeleton** — `src/cli/index.ts`: parses `cairn <verb> [args...]`, dispatches to
   verb modules (your five statically; structure so the coordinator can add WS-C's
   ask/answer with a one-line import each), prints usage on unknown verbs, propagates
   exit codes. Runnable as `bun run src/cli/index.ts <verb> ...`; the bin entry in
   package.json is added by the coordinator at merge (note the exact line you want in
   your report). Done when: `bun run src/cli/index.ts status` works from a plain shell
   with exported env.
2. **Verbs** — one file each under `src/cli/verbs/`, per the shared verb-module contract:
   - `emit <trajectory> <topic> <kind> <body> [--star s] [--weight w]` → appends a trace.
   - `read <trajectory> [--topic t] [--kind k] [--since ts] [--limit n]` → prints traces,
     newest last, one JSON line each.
   - `watch <trajectory> [--topic t]` → subscribes to the nebula's broadcast and streams
     traces live as they land (push — NOT a read loop). Ctrl-C exits clean.
   - `lines <trajectory> <topic>` → desire-line ranking, most-walked first.
   - `status` → engine reachable? (use the `/ui/` 308 signal or a real health surface
     you find documented), runner registry reachable?, trajectory count/summary if
     cheaply available. Exits non-zero if the engine is down.
   Done when: each verb runs standalone (`import.meta.main`) and through `index.ts`,
   honoring `RIVET_ENDPOINT`/`RIVET_TOKEN`/`RIVET_NAMESPACE`.
3. **Cross-harness proof** — run `emit` + `read` from (a) this Claude Code session's
   shell, (b) `pi -p "run: bun run /Users/jrg/cairn/src/cli/index.ts emit ..."` or an
   equivalent pi invocation, (c) a bare `zsh -c` with only the env exported. Same
   trajectory, three stars — then `read` shows all three traces. Done when: the
   three-way transcript is captured verbatim for your report.
4. **README draft** — in `.madewell/work/reports/ws-e-notes.md`: a complete quickstart
   (cold bring-up from clean checkout: env setup from `.env.example`, compose up, bun
   install, runner start, first emit/read/watch), synthesized from ws-a-notes.md + your
   own verification — every command actually run by you, none aspirational. Done when:
   it answers "bring it up cold and see a trace flow" with zero unstated steps.

## Constraints

- Touch ONLY your seven files. Do not commit. Do not push. README.md at root is not yours.
- `watch` must be push-based (subscription). If the client subscription API cannot
  stream, STOP and `mcp__tower__ask_user` with evidence — do not ship a poll loop
  dressed as watch (the no-polling law is grep-gated at acceptance).
- Output discipline: verbs print data to stdout (JSON lines where structured),
  diagnostics to stderr; exit codes are meaningful. No color unless a TTY.
- NO MOCKS: everything against the real engine. Match existing code style.

## Report back with

Board finding (topic `cairn`, from=`ws-e`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-e`):
1. Every file created/modified, one line each.
2. Verbatim three-way cross-harness transcript (CC shell, pi, bare zsh).
3. A `watch` session transcript showing a live-pushed trace (with the emitting command
   beside it).
4. The bin-entry line you want in package.json; deps needed; subscription-API doc URLs.
5. Deviations with reasons; anything you could not verify; seams left for merge.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-e.done`
