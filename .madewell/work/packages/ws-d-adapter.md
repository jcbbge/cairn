# WS-D — Star adapter (sandbox-agent smoke test + spawn/claim/stream/done lifecycle)

Model tier: sonnet

You are the WS-D worker for **Cairn** (`/Users/jrg/cairn/`), an open-source stigmergic
coordination substrate on Rivet Actors. You build the star-runtime adapter: the piece that
spawns a worker agent (Claude Code or pi) via sandbox-agent, posts its `claim` trace on
start, streams its events, and posts a durable terminal trace (`done`, or a `finding`
describing failure) — so "finished" is a fact in the store, never an inference from
process liveness. FIRST task is a smoke test of sandbox-agent itself; everything else
depends on what it proves. Read
`/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` FIRST: trace schema,
partition map, hard laws. Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified all of these personally, 2026-08-06)

- Engine RUNNING: `cairn-engine` (`rivetdev/engine:2.3.10`) healthy on
  `http://localhost:6420`; `RIVET_ENDPOINT` + token in `/Users/jrg/cairn/.env`.
  Exemplars: `src/actors/hello.ts`, `src/registry.ts`, `scripts/restart-proof-client.ts`.
  `rivetkit@2.3.10` installed. Bring-up notes: `.madewell/work/reports/ws-a-notes.md`.
- **sandbox-agent corrected facts** (the kickoff doc's "Rust, needs cargo" was WRONG):
  GitHub `rivet-dev/sandbox-agent` exists (primary language TypeScript, last push
  2026-06-19); it is on npm as `sandbox-agent`, latest **0.4.2** (an RC line v0.5.0-rc.3
  exists; releases carry NO binary assets). Docs: https://sandboxagent.dev/docs and
  /docs/api-reference. README: "A server that runs inside your sandbox... controls
  Claude Code, Codex, OpenCode, Cursor, Amp, or Pi — streaming events, handling
  permissions, managing sessions"; supports embedded mode (local subprocesses) vs server
  mode; SSE streaming with offset support; debug Inspector at `/ui/`; explicitly not
  self-persisting (consumer streams events to external storage — in Cairn, that's traces).
- Local harnesses both installed and authenticated: `claude` (Claude Code) and `pi` are
  on PATH — the adapter drives EXISTING installs, never reimplements or re-auths them.
- Maturity is a known unknown (kickoff §11): no version of sandbox-agent was exercised
  on this machine before. That is exactly why Task 1 exists. Pre-authorized fallback: if
  a harness fails under sandbox-agent, that harness falls back to headless spawn driven
  by the adapter with trace-based (never stdout-based) liveness — document which path
  each harness took.
- You are the SOLE owner of `package.json`/`bun.lock` during the fan-out: pin exactly
  `sandbox-agent@0.4.2` when you add it. Siblings will request their deps via reports.

## Parallel Work Notice

THREE sibling workers run concurrently: WS-B (nebula, owns `src/schema.ts` — if you need
the Trace type now, define a local `type Trace` matching the shared contract EXACTLY;
coordinator unifies at merge), WS-C (gate + Herdr), WS-E (CLI). You own ONLY:
`src/adapter/**`, `scripts/smoke-sandbox-agent.ts`, `tests/adapter.test.ts`,
`package.json` + `bun.lock` (dep adds only), `.madewell/work/reports/ws-d-notes.md`.
Ignore uncommitted changes elsewhere — do not investigate, revert, or fix them. Read the
board, then CLAIM (type=claim, from=`ws-d`, list files + pane id).

## Tower (mid-run communication)

- Verbatim results: `mcp__tower__send_to_user` (kind=deliverable, from=`ws-d`); urgent:
  kind=alert; numeric checkpoints (smoke pass/fail per harness, first spawn, first done
  trace): kind=progress.
- Decisions only the coordinator/user can make: `mcp__tower__ask_user`, poll
  `mcp__tower__check_inbox` while continuing.
- Self-report: `/Users/jrg/herdr-spine/bin/spine-report task|verdict "..."` per unit.
- First action: `/Users/jrg/herdr-spine/bin/spine-claim claim "cairn:ws-d-files" --ttl 30`,
  heartbeat ~10s, release when done.

## Tasks

1. **Smoke test (GATE for everything else)** — `scripts/smoke-sandbox-agent.ts`: add
   `sandbox-agent@0.4.2`, bring it up in embedded mode, open one session driving
   `claude` and one driving `pi`; each session gets a trivial prompt ("print the word
   CAIRN and stop"), events streamed to stdout. Record per harness: WORKS / FAILS, with
   verbatim evidence. Post the outcome to the board as a finding BEFORE continuing
   (the coordinator may re-scope WS-D on a double failure — if both harnesses fail,
   STOP and ask via `mcp__tower__ask_user`). Done when: the script runs both attempts
   and prints a two-line verdict table.
2. **Adapter** — `src/adapter/star.ts`:
   `spawnStar({trajectory, agent, prompt}) → starId` where `agent ∈ {"claude-code","pi"}`.
   Guarantees, in order: exactly one `claim` trace at spawn (star id, agent, pane/PID
   evidence), event stream wired (each meaningful sandbox-agent event may emit a `trace`
   kind on the star's topic — keep bodies <10KB), and EXACTLY ONE terminal trace:
   `done` (with result summary) on success, or a `finding` describing the failure —
   including when the worker process is killed. No silent deaths. For any harness that
   failed smoke, implement the pre-authorized headless fallback path instead. Done when:
   a real spawn of each viable harness produces claim → events → done in the trace store.
3. **Kill test** — in `tests/adapter.test.ts`: spawn a star, `kill -9` its underlying
   process mid-run, assert the adapter still lands a truthful terminal `finding` trace
   and that adapter health reflects the death (engine/adapter-level, not stdout-watching).
   Also assert zero orphaned processes after teardown (`pgrep -fl` evidence). Done when:
   `bun test tests/adapter.test.ts` exits 0 against the real engine.
4. **Pane rename wiring** — where a spawned star runs in a context with a Herdr pane
   (option field on spawnStar), rename that pane to the star's role via `herdr pane
   rename` so the sidebar reflects the Cairn fleet truthfully. Done when: demonstrated
   once for real (or documented why not applicable for sandbox-agent-embedded workers —
   evidence, not hand-waving).
5. **Notes** — `.madewell/work/reports/ws-d-notes.md`: smoke results verbatim, which
   path each harness took (sandbox-agent vs fallback), sandbox-agent API surprises, doc
   URLs, teardown evidence. Done when: WS-F could design the acceptance fleet from it.

## Constraints

- Touch ONLY your five paths (+ the single dep add). Do not commit. Do not push.
- Trace emission: write against the shared-contract schema via your local type; target
  the nebula actor keying `["nebula", <trajectory>]` — if WS-B's actor isn't ready when
  you need it, emit through a minimal stand-in actor INSIDE `tests/`/`src/adapter/`
  that honors the same schema, and flag the seam in your report (coordinator swaps the
  wiring at merge). Never import WS-B's files; name any stand-in actor TYPE
  `nebula_dev_d`, never `nebula`, so your dev runner cannot collide with WS-B's real
  actor type on the shared engine.
- NO polling loops; SSE/event streams and process exit hooks, not sleep-loops. NO MOCKS.
- Workers you spawn never commit and never touch this repo's files — their prompts must
  say so (a test prompt that only prints a word is ideal).
- Zero orphans at teardown: every test run ends with `pgrep -fl` proof.

## Report back with

Board finding (topic `cairn`, from=`ws-d`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-d`):
1. Every file created/modified INCLUDING package.json/bun.lock, one line each.
2. Smoke verdict table verbatim (CC and pi, works/fails, evidence).
3. Verbatim tail of passing `bun test tests/adapter.test.ts`.
4. A real claim→events→done trace sequence for one spawned star (verbatim).
5. Which path each harness uses (sandbox-agent vs headless fallback) and why.
6. Deviations with reasons; anything you could not verify.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-d.done`
