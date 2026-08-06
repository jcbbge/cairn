# WS-H — Orchestrator workflow + telemetry actors (the unassigned pair)

Model tier: sonnet

You are the WS-H worker for **Cairn** (`/Users/jrg/cairn/`). The kickoff decomposition
assigned four of the six BUILD-NEW pieces to workstreams and left two actors unassigned:
the `orchestrator` (a durable workflow: waves as checkpointed steps, human gates as
queue suspension, teardown as rollback, progress surviving engine restart) and
`telemetry` (the odometer). You build both. Everything else is LANDED and on main:
nebula, gate, star adapter, CLI — you compose them, never modify them. Read
`/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` FIRST (trace schema, hard
laws). Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified personally, 2026-08-06)

- Engine RUNNING (`cairn-engine`, `rivetdev/engine:2.3.10`, healthy on :6420); persistent
  runner UP serving `hello, nebula, gate` (PID 37133, log `/tmp/cairn-runner.log`,
  restart-resilient — the runner reconnects across engine restarts, proven by WS-A).
  `.env` carries `RIVET_ENDPOINT` (bun auto-loads).
- Landed exemplars you compose (read, never modify): `src/actors/nebula.ts`
  (emit/read/readCompost/lines), `src/actors/gate.ts` (ask/answer/open — study its
  per-question queue-channel design), `src/adapter/star.ts`
  (`spawnStar({trajectory, agent, prompt, ...}) => starId`; agents: "claude-code" via
  sandbox-agent, "pi" via headless fallback), `src/schema.ts` (frozen Trace type),
  `src/cli/index.ts` (seven verbs live).
- Rivet Workflows are BUILT INTO rivetkit (changelog 2026-02-24, pass-2 verified):
  `actor({ run: workflow(async (ctx) => {...}) })` with checkpointed `ctx.step()`,
  `ctx.join()` (parallel branches), `ctx.race()`, `ctx.sleep()`, `ctx.queue.next()`
  (indefinite pause for external events), step-level `rollback` compensations; auto-retry
  on failed steps; progress survives crashes/deploys. The lead did NOT verify the exact
  2.3.10 API shape — resolve from the installed package's own type declarations
  (`node_modules/rivetkit/dist/**` — prior workers found the .d.ts files more reliable
  than the docs; also `rivetkit-typescript/` inside the `rivet-dev/rivet` monorepo, NEVER
  the `rivet-dev/rivetkit` repo name, it redirects elsewhere). `/docs/workflows` 404s;
  workflows are documented via changelog/solutions pages only.
- Hard-won empirical findings from siblings (all in DECISIONS.md + reports/, binding):
  (1) queue checkout is one-outstanding-per-queue-name — verify whether this constrains
  `ctx.queue.next()` in workflows before designing the gate pause; (2) creation input
  never reaches `createVars` in this rivetkit build — config goes in state; (3) client
  teardown is `.dispose()`, never `.disconnect()`; (4) `c.cron.every` has a 5000ms floor;
  (5) liveness probes via `kill(pid,0)`, never `pgrep -F`.
- **You are ALONE in the repo** (all other workstreams landed; no sibling registries
  churning). You MAY `docker compose restart cairn-engine` for your restart-survival
  test — the persistent runner and the coordwatch dashboard tolerate it. Announce it on
  the board (type=note) immediately before each restart.
- Transient `actor_wake_retries_exceeded` flakiness was observed under CONCURRENT dev
  registries (d009, open). You run alone, so you should not hit it; if you do, capture
  the evidence — it feeds d009.

## Parallel Work Notice

No siblings. You own ONLY: `src/actors/orchestrator.ts`, `src/actors/telemetry.ts`,
`tests/orchestrator.test.ts`, `.madewell/work/reports/ws-h-notes.md`. Coordinator owns
`src/registry.ts` wiring (write the exact two import/use lines you want in your report;
for your tests use a self-contained dev registry per the shared contract, actor type
names suffixed `_dev_h` where they must not collide — your REAL orchestrator/telemetry
actor code uses the real names, only dev-registry hosting duplicates get suffixes if
needed). New deps: none expected; request via report, do not edit `package.json`.
Read the board, then CLAIM (type=claim, from=`ws-h`, files + pane id).

## Tower (mid-run communication)

Same protocol as all Cairn workers: `mcp__tower__send_to_user` (kind=deliverable,
from=`ws-h`) for results; kind=progress at checkpoints; `mcp__tower__ask_user` +
`check_inbox` for blocking decisions; `/Users/jrg/herdr-spine/bin/spine-report
task|verdict` per unit; first action `spine-claim claim "cairn:ws-h-files" --ttl 30`
with ~10s heartbeats, release when done.

## Tasks

1. **Orchestrator actor** — `src/actors/orchestrator.ts`: a workflow-backed actor keyed
   `["orchestrator", <trajectory>]` that runs a configurable multi-wave plan:
   - Each wave = a checkpointed step that spawns its stars via the adapter's `spawnStar`
     (the runner process hosts actor code, so importing `src/adapter/star.ts` and calling
     it inside a step is legitimate — the orchestrator is infrastructure, not a star;
     stars themselves still coordinate only through nebula traces).
   - Wave completion = observing each star's terminal trace (`done`/`finding`) in the
     nebula — push/suspend, never polling.
   - A human gate between waves: the workflow pauses indefinitely (`ctx.queue.next()` or
     the equivalent this rivetkit build actually exposes; reconcile with the gate actor's
     ask/answer so `cairn answer` can release an orchestrator gate — document the design).
   - Teardown on failure/abort: step rollback kills this workflow's spawned stars (via
     adapter introspection) and emits a truthful `finding`.
   - The orchestrator emits its own lifecycle traces (claim/finding/done) on its
     trajectory so the run is auditable in the nebula.
   Done when: a scripted two-wave plan (tiny prompts) runs end-to-end against the real
   engine with a real gate pause released by `cairn answer`.
2. **Restart survival (the load-bearing proof)** — in `tests/orchestrator.test.ts`: start
   a plan, reach the mid-plan gate pause, `docker compose restart cairn-engine`, wait
   healthy, then answer the gate and assert the workflow resumes exactly where it paused
   (wave 2 runs, no wave-1 re-execution — assert via wave-1 side-effect count). Also a
   plain checkpoint test (step results not recomputed on replay). Done when:
   `bun test tests/orchestrator.test.ts` exits 0 including the restart case.
3. **Telemetry actor** — `src/actors/telemetry.ts`, keyed `["telemetry", <trajectory>]`:
   append-only rows `{ts, star, event, tokens?, costUsd?, meta?}` via `c.db`, a
   `summary()` action (totals per star), broadcast on record. Minimal — it's the
   odometer, not analytics. Wire the adapter's usage data in ONLY if `star.ts` already
   surfaces it in its event stream (it does for pi's turn_end and sandbox-agent's
   promptResult — see ws-d-notes.md); do NOT modify star.ts — record from the
   orchestrator's observation side. Done when: after a plan run, `summary()` returns
   non-zero totals for the stars that ran.
4. **Notes** — `.madewell/work/reports/ws-h-notes.md`: the workflow API shapes you
   actually found (.d.ts paths), the gate-release design (how cairn answer reaches a
   paused workflow), restart-proof evidence verbatim, registry wiring lines for the
   coordinator, anything WS-F must know. Done when: WS-F could script the acceptance
   scenario from it without reading your code.

## Constraints

- Touch ONLY your four files. Do not commit. Do not push. No package.json edits.
- No polling loops anywhere (grep-gated): wave completion and gate release are
  suspension/push. Bounded readiness waits after the engine restart in tests are fine.
- NO MOCKS; real engine, real stars (use "pi" with trivial prompts for cheap test stars;
  one claude-code star only if needed to prove parity — sandbox-agent sessions cost real
  money, keep prompts one-word).
- Stars spawned by tests never touch repo files; zero orphans after every test
  (`kill(pid,0)` sweep evidence).
- Everything stays in `/Users/jrg/cairn/`; announce engine restarts on the board first.

## Report back with

Board finding (topic `cairn`, from=`ws-h`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-h`):
1. Files created, one line each; the two registry wiring lines.
2. Verbatim tail of passing `bun test tests/orchestrator.test.ts` (must include the
   restart-survival case).
3. The two-wave demo transcript: plan start -> wave 1 traces -> gate pause -> cairn
   answer -> wave 2 -> orchestrator done trace; plus telemetry summary() output.
4. The gate-release design in three sentences; workflow API .d.ts citations.
5. Deviations with reasons; anything unverified; orphan-sweep evidence.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-h.done`
