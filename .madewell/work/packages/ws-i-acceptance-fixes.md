# WS-I — Acceptance-failure fixes: one gate surface, a runner that survives

Model tier: sonnet

You are the WS-I worker for **Cairn** (`/Users/jrg/cairn/`). The WS-F acceptance run
(fresh agent, clean checkout) returned 5 PASS / 2 FAIL plus four smaller bugs — all with
root causes already confirmed by source-reading, quoted below. You fix them. Read the
full acceptance report FIRST: it is the spec for this workstream —
`~/.tower/deliverables/t-mshoi23v-ulqn-ws-f-acceptance-run-cairn-clean-clone-re.md`.
Also read `/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` (hard laws).
Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified personally, 2026-08-06)

- The dev engine is DOWN (torn down for acceptance; port 6420 free). Bring it up yourself:
  `docker compose up -d`, wait healthy, run the runner when you need it. `.env` exists.
- FAIL 3b root cause (confirmed by WS-F reading source): `src/cli/verbs/answer.ts` only
  addresses the `gate` actor (2-part questionId `<traj>::<uuid>`); the orchestrator's
  human-gate (`src/actors/orchestrator.ts`) uses a 3-part gateId
  (`<traj>::<wave>::<uuid>`) and its own `answer({gateId,...})` action that no CLI verb
  reaches; `src/herdr/doorbell.ts` hardwires `client.gate.getOrCreate([trajectory])` and
  subscribes to nothing on the orchestrator, so orchestrator gates ring no doorbell and
  set no pane token. A working release helper exists: `scripts/release-orchestrator-gate.ts`
  (ported from the acceptance clone) — study it.
- FAIL 3c root causes: (1) the long-lived `bun run src/registry.ts` runner process DIED
  silently during `docker compose restart cairn-engine` in WS-F's run (pgrep-confirmed;
  no crash trace) — engine-side actor state was fully durable, but nothing resumed until
  a human restarted the runner; (2) `src/registry.ts` has no SIGTERM handler (teardown
  needed SIGKILL); (3) even a surviving runner took >1 minute of envoy exponential
  backoff (`no_envoys` / `actor_ready_timeout`) before serving again. NOTE: WS-A
  observed a runner surviving engine restarts and WS-H's test passed restart-survival —
  the death is intermittent or environment-shaped; treat "runner may die on engine
  restart" as the design assumption rather than chasing a deterministic repro forever.
- Small bugs (all source-confirmed by WS-F): `src/cli/verbs/read.ts` sends `{since}` but
  nebula's ReadQuery expects `sinceTs` (silent no-op filter); `src/adapter/star.ts`'s
  sandbox-agent teardown (dispose()/killByPort) left a real orphaned sandbox-agent
  server after a normal session (WS-F killed PID 56118 by hand).
- Empirical laws from prior workstreams (DECISIONS.md, binding): queue checkout is
  one-outstanding-per-queue-name; `.dispose()` not `.disconnect()`; dev registries
  declare every touched actor type; await async work before a workflow step returns;
  post-restart assertions re-query the durable store.

## Parallel Work Notice

You are alone; no siblings. You own: `src/cli/verbs/answer.ts`, `src/cli/verbs/read.ts`,
`src/herdr/doorbell.ts`, `src/actors/orchestrator.ts` (minimally — only what gate-surface
unification requires), `src/adapter/star.ts` (teardown fix only), `src/registry.ts`
(signal handling + reconnect logging only), `scripts/run-runner.sh` (new, if you choose
supervision), `tests/**` additions, `README.md` runner section (update to match reality),
`.madewell/work/reports/ws-i-notes.md`. You MAY restart the engine for tests (announce on
board first). Read the board, then CLAIM (from=`ws-i`, files + pane id).

## Tower (mid-run communication)

Standard Cairn protocol: board claim/progress/finding (from=`ws-i`), deliverable via
`mcp__tower__send_to_user`, `mcp__tower__ask_user` for blocking decisions, spine-report +
spine-claim (`cairn:ws-i-files`) with heartbeats.

## Tasks

1. **One answer surface (fixes 3b)** — make `cairn answer` address BOTH gate kinds:
   parse the id shape (2-part → gate actor, 3-part → orchestrator's answer action);
   identical UX otherwise. Make the doorbell cover orchestrator gates: subscribe to the
   orchestrator's `gateOpened` (same bridge process or a sibling — keep the
   no-orphans/clean-exit discipline doorbell.ts already has), fire the same `cairn:`
   notification ≤1s and the same pane `$q` token set/clear where a pane id is available.
   Done when: a real orchestrator plan's gate rings the doorbell, sets+clears the token,
   and is released by plain `cairn answer <3-part-id> "<text>"` — demonstrated end-to-end.
2. **Runner resilience (fixes 3c operationally)** — (a) SIGTERM/SIGINT handlers in
   registry.ts (clean dispose + exit 0); (b) supervise the runner: either an in-process
   watchdog that detects engine-connection death and re-registers, or a
   `scripts/run-runner.sh` restart-on-exit loop that README's quickstart adopts — your
   call, justify it in notes; (c) surface reconnect state: log lines when the engine
   connection drops/recovers so a dead-vs-reconnecting runner is distinguishable; (d)
   README: document the restart behavior honestly, including the observed >1min envoy
   backoff after engine restarts (operators must know resume is not instant).
   Done when: `docker compose restart cairn-engine` with your runner setup ends with the
   runner serving actors again with NO human intervention, proven in a test or scripted
   check that runs the real restart (bounded retries allowed; capture how long recovery
   took).
3. **Small fixes** — read.ts `since`→`sinceTs` (and make `--since` actually filter,
   covered by a quick test); star.ts sandbox-agent teardown actually terminates the
   server (kill verified by `kill -0` probe on its real pid, not port heuristics alone).
   Done when: each has a test or captured proof.
4. **Regression suite** — extend tests minimally to lock the fixes: an orchestrator-gate
   answer-via-CLI test, a read-since test, an adapter-teardown orphan check. Full
   existing suite (`bun test`) still green. Done when: verbatim passing tail captured.
5. **Notes** — `.madewell/work/reports/ws-i-notes.md`: what you chose for supervision and
   why, recovery timing numbers, anything still fragile (honest). The acceptance re-run
   (WS-F2, a fresh agent) follows you — write for them.

## Constraints

- Fix surgically: no redesigns of gate.ts's nQ or the orchestrator's workflow shape; the
  two mechanisms stay distinct internally, they just share the operator surface.
- No polling loops (the watchdog, if in-process, must be event/exit-driven or a bounded
  supervised restart — not a sleep-check loop in product code; a restart-on-exit shell
  loop is acceptable and is not a polling loop).
- NO MOCKS; real engine; announce restarts on the board. Zero orphans after every test.
- Do not commit. Do not push. package.json only if strictly needed (justify).

## Report back with

Board finding + `mcp__tower__send_to_user` (kind=deliverable, from=`ws-i`):
1. Files changed, one line each; 2. the end-to-end orchestrator-gate doorbell+answer
transcript; 3. the unattended restart-recovery proof with timing; 4. full `bun test`
tail; 5. deviations/anything unverified. Then, literal final action:
`touch /Users/jrg/cairn/.madewell/work/reports/ws-i.done`
