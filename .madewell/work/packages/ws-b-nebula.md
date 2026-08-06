# WS-B — Nebula core (trace store, broadcast, decay, desire lines)

Model tier: sonnet

You are the WS-B worker for **Cairn** (`/Users/jrg/cairn/`), an open-source stigmergic
coordination substrate on Rivet Actors. You build the heart: the `nebula` actor — an
append-only pheromone store with push broadcast, weight decay into a compost stream, and
a desire-line query — plus its unit tests and a throughput micro-bench. Read
`/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` FIRST: it carries the trace
schema (the one contract every workstream shares), the partition map, the CLI/actor
conventions, and the hard laws. Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified all of these personally, 2026-08-06)

- Engine is RUNNING: container `cairn-engine` (`rivetdev/engine:2.3.10`) healthy on
  `http://localhost:6420`; auth token + `RIVET_ENDPOINT` already in `/Users/jrg/cairn/.env`
  (bun auto-loads `.env` on `bun run`). Do not touch `compose.yaml`.
- Working exemplar actor: `src/actors/hello.ts` (shape: `actor({ state, actions })` from
  `rivetkit`); working registry exemplar: `src/registry.ts` (`setup({ use }).start()` —
  runner banner reads `RivetKit 2.3.10 (Engine - Serverful)`). `rivetkit@2.3.10` is
  installed (`bun.lock`). A restart-proof client exemplar lives at
  `scripts/restart-proof-client.ts`.
- Bring-up notes with every doc URL WS-A used: `.madewell/work/reports/ws-a-notes.md`.
  Trap recorded there: rivetkit's source lives INSIDE the `rivet-dev/rivet` monorepo
  (`rivetkit-typescript/`); the repo named `rivet-dev/rivetkit` redirects to something
  unrelated — never use it.
- Per-actor SQLite is exposed as `c.db` and actor alarms/schedules survive sleep/crash
  (kickoff research, pass-2 verified). The lead did NOT verify the exact `c.db` query API
  or the alarm-scheduling API shape — resolve both from https://rivet.dev/docs (actors →
  state/database/schedule pages) or the monorepo source, and record the URLs you used.
- Trace schema: in the shared contract file. It is frozen; deviations need the
  coordinator (ask via Tower, do not decide alone).

## Parallel Work Notice

THREE sibling workers run concurrently: WS-C (gate actor + Herdr, owns `src/actors/gate.ts`,
`src/herdr/**`, `src/cli/verbs/ask.ts|answer.ts`), WS-D (star adapter, owns `src/adapter/**`
and is the SOLE owner of `package.json`/`bun.lock` dep changes), WS-E (CLI, owns
`src/cli/index.ts` + five verb files). You own ONLY: `src/schema.ts`, `src/actors/nebula.ts`,
`tests/nebula.test.ts`, `scripts/bench-nebula.ts`, `.madewell/work/reports/ws-b-notes.md`.
Ignore uncommitted changes to any other path — do not investigate, revert, or fix them.
If you need a new dependency, note it in your report; do NOT edit `package.json`.
Read the board before claiming (`mcp__tower__board_read`, topic `cairn`), then post your
CLAIM (`mcp__tower__board_post`, type=claim, from=`ws-b`, listing your files + pane id).

## Tower (mid-run communication)

- Results the user must see verbatim: `mcp__tower__send_to_user` (kind=deliverable,
  from=`ws-b`). Urgent/load-bearing: kind=alert.
- Progress with specific numbers at checkpoints (actor answering, decay demonstrated,
  bench result): kind=progress.
- A decision only the coordinator/user can make: `mcp__tower__ask_user`, then poll
  `mcp__tower__check_inbox` while continuing other work.
- Self-report on this Herdr host: `/Users/jrg/herdr-spine/bin/spine-report task "<unit>"`
  at each unit start, `spine-report verdict "<result>"` when done.
- First action: `/Users/jrg/herdr-spine/bin/spine-claim claim "cairn:ws-b-files" --ttl 30`,
  heartbeat every ~10s, release when done.

## Tasks

1. **Schema module** — `src/schema.ts`: the `Trace` type exactly as the shared contract
   states, plus kind constants and a `newTrace()` helper (id + ts generation). Done when:
   imported by your actor and tests; type-checks under `bun x tsc --noEmit` scoped to your
   files.
2. **Nebula actor** — `src/actors/nebula.ts`: keyed `["nebula", <trajectory>]`.
   - `emit(input)` appends a Trace row to an append-only table in `c.db` (never UPDATE
     or DELETE on the traces table) and broadcasts the trace to subscribed connections
     (push — subscribers get it without polling).
   - `read({topic?, kind?, sinceTs?, limit?})` returns traces (newest last).
   - Decay: a drift-free recurring alarm (interval configurable via actor input, default
     60s) multiplies every live trace's weight by a configurable factor (default 0.9);
     traces falling below a floor (default 0.1) MOVE to a `compost` table — retained and
     queryable via `readCompost()`, never deleted.
   - `lines(topic)` — desire lines: aggregation of trace frequency per topic/star path,
     most-walked first.
   Done when: all actions callable through a client against the real engine.
3. **Unit tests** — `tests/nebula.test.ts` (`bun test`, self-contained dev registry per
   the shared contract, real engine, NO mocks): append-only enforcement, broadcast
   delivery to a subscriber, decay moving a below-floor trace to compost (use a short
   alarm interval), isolation (a trace emitted on trajectory A is invisible to
   `["nebula","B"]`), desire-line ordering. Done when: `bun test tests/nebula.test.ts`
   exits 0 against the running engine.
4. **Micro-bench** — `scripts/bench-nebula.ts`: sustained 1,000 emits/minute for 3
   minutes against one nebula actor; report achieved rate, p50/p95 emit latency, and
   whether reads stay responsive during the run. This answers a kickoff risk (`c.db`
   append throughput unknown). Done when: the script prints a summary table and exits 0;
   numbers go in your report verbatim.
5. **Notes** — `.madewell/work/reports/ws-b-notes.md`: doc URLs used, `c.db` API
   findings, alarm semantics (does the docs' scheduling survive engine restart? test it),
   and anything WS-F's acceptance scenario should know. Done when: a stranger could
   re-derive your design decisions from it.

## Constraints

- Touch ONLY your five files. Do not commit. Do not push.
- If the actor-hosted store proves painful (throughput, API limitations), SURFACE it via
  `mcp__tower__ask_user` with evidence — the file-based hybrid fallback is a coordinator
  decision, never yours to make silently (kickoff §10).
- No polling loops; the decay alarm is engine-scheduled, not a sleep loop. Bounded waits
  in tests are tolerated.
- NO MOCKS. Real engine, real runner, real SQLite.
- Match surrounding code style (see `src/actors/hello.ts`); comments state constraints,
  not narration.

## Report back with

Board finding (topic `cairn`, from=`ws-b`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-b`):
1. Every file created/modified — including dotfiles/config — one line each.
2. Verbatim tail of a passing `bun test tests/nebula.test.ts` run.
3. The bench summary table verbatim + your read on whether c.db holds at fleet scale.
4. Doc URLs for c.db and alarms APIs; any deviation from the trace schema (should be none).
5. Deps you need added to package.json (coordinator will add at merge).
6. Deviations from this brief, with reasons; anything you could not verify.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-b.done`
