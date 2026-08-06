# WS-C — Gate actor (nQ) + complete Herdr integration + ask/answer verbs

Model tier: sonnet

You are the WS-C worker for **Cairn** (`/Users/jrg/cairn/`), an open-source stigmergic
coordination substrate on Rivet Actors. You build the question desk: the `gate` actor
implementing nQ (a star asks and SUSPENDS until answered — no polling anywhere), the
complete Herdr surface (notification within 1s + pane token on the asking star's pane,
cleared on answer), and the `ask`/`answer` CLI verbs. Read
`/Users/jrg/cairn/.madewell/work/packages/_shared-contract.md` FIRST: trace schema,
partition map, CLI verb-module contract, hard laws. Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified all of these personally, 2026-08-06)

- Engine RUNNING: `cairn-engine` (`rivetdev/engine:2.3.10`) healthy on
  `http://localhost:6420`; `RIVET_ENDPOINT` + token in `/Users/jrg/cairn/.env` (bun
  auto-loads it). Exemplars: `src/actors/hello.ts` (actor shape), `src/registry.ts`
  (runner shape), `scripts/restart-proof-client.ts` (client calls). `rivetkit@2.3.10`
  installed. Bring-up notes + doc URLs: `.madewell/work/reports/ws-a-notes.md`.
- Durable per-actor queues support request/reply (`wait:true`), and inside workflow
  actors `ctx.queue.next()` pauses indefinitely for external events (kickoff research,
  pass-2 verified). The lead did NOT verify the exact queue API shape in rivetkit
  2.3.10 — resolve from https://rivet.dev/docs or the `rivet-dev/rivet` monorepo
  (`rivetkit-typescript/`; NEVER the `rivet-dev/rivetkit` repo — it redirects to
  something unrelated) and record the URLs.
- Herdr notification verb WORKS, verified this session:
  `herdr notification show "cairn: G1 gate" --body "..." --sound request` returned
  `{"shown":true}`. Herdr CLI is on PATH; server socket live at
  `~/.config/herdr/herdr.sock`. Syntax authority: `herdr --help` (never bare `herdr`).
- Pane-token prior art (READ, never modify): `~/.tower/hooks/ask-bridge.mjs` (maps open
  questions onto Herdr pane tokens against the Tower ledger — you mirror the pattern
  against the gate actor instead) and `~/herdr-spine/docs/spine-tokens.md` (the token
  surface herdr-spine uses). Known Herdr API constraints are recorded there: closed
  agent enum, send-text/enter recipe, zoom focus-theft.
- Requirement 6 fallback is PRE-AUTHORIZED (kickoff §11): if pane tokens cannot be set
  from an external process, deliver notifications fully and DOCUMENT the pane-token
  limitation in your notes — do not fake it, do not stall on it.

## Parallel Work Notice

THREE sibling workers run concurrently: WS-B (nebula actor — owns `src/schema.ts`; if you
need the Trace type before WS-B lands, define a local `type Trace` in `src/actors/gate.ts`
matching the shared contract EXACTLY; the coordinator unifies imports at merge), WS-D
(adapter, sole owner of `package.json`/`bun.lock`), WS-E (CLI framework, owns
`src/cli/index.ts` + emit/read/watch/lines/status verbs; your two verbs follow the same
verb-module contract and get wired in at merge). You own ONLY: `src/actors/gate.ts`,
`src/herdr/**`, `src/cli/verbs/ask.ts`, `src/cli/verbs/answer.ts`, `tests/gate.test.ts`,
`.madewell/work/reports/ws-c-notes.md`. Ignore uncommitted changes elsewhere. New deps:
note in report, do not edit `package.json`. Read the board, then CLAIM (type=claim,
from=`ws-c`, list files + pane id).

## Tower (mid-run communication)

- Verbatim results: `mcp__tower__send_to_user` (kind=deliverable, from=`ws-c`); urgent:
  kind=alert; numeric checkpoints: kind=progress.
- Decisions above your pay grade: `mcp__tower__ask_user`, poll `mcp__tower__check_inbox`
  while continuing other work.
- Self-report: `/Users/jrg/herdr-spine/bin/spine-report task|verdict "..."` per unit.
- First action: `/Users/jrg/herdr-spine/bin/spine-claim claim "cairn:ws-c-files" --ttl 30`,
  heartbeat ~10s, release when done.

## Tasks

1. **Gate actor** — `src/actors/gate.ts`, keyed `["gate", <trajectory>]`:
   - `ask({star, topic, question, options?})` → suspends the caller via queue
     request/reply until an answer arrives; returns `{answer, answeredBy, ts}`.
   - `answer({questionId, answer, answeredBy})` → resolves the waiting ask.
   - `open()` → list of currently unanswered questions (id, star, topic, question, ts).
   - Question and answer are each mirrored as traces (shared-contract shape, kinds
     `trace` with bodies marking `nq:question` / `nq:answer` — or a cleaner encoding you
     document) so the exchange is auditable. Store them in the gate's own `c.db`; the
     coordinator wires cross-posting to the nebula at merge if needed.
   Done when: two concurrent client processes demonstrate ask-suspend/answer-resume
   against the real engine with NO polling in either.
2. **Herdr doorbell** — `src/herdr/doorbell.ts`: on every new open question, fire
   `herdr notification show "cairn: question from <star>" --body "<question, truncated>"
   --sound request` within 1s of the ask reaching the actor. Trigger mechanism must be
   push-shaped (subscription/event from the actor to a small host-side bridge process you
   own — document its lifecycle), not a poll loop. Done when: a stopwatch test in
   `tests/gate.test.ts` shows notification fired ≤1s after ask (assert on the bridge's
   log line timing; the visual notification itself you verify once manually and note).
3. **Pane tokens** — `src/herdr/tokens.ts`: when an ask arrives carrying a pane id
   (option field), set a token on that pane per the spine-tokens surface; clear it when
   the answer lands. If externally impossible, implement cleanly up to the wall, then
   document the limitation with evidence (exact command tried, exact error) in your
   notes. Done when: token set+cleared demonstrably, OR the limitation is documented
   per the pre-authorized fallback.
4. **CLI verbs** — `src/cli/verbs/ask.ts` (`cairn ask <trajectory> <topic> "<question>"
   [--star s] [--pane id]` — blocks until answered, prints the answer, exits 0) and
   `src/cli/verbs/answer.ts` (`cairn answer <questionId> "<text>"`). Both follow the
   shared verb-module contract (default export {name, description, run}, directly
   executable via import.meta.main, honor RIVET_* env). Done when: an end-to-end
   ask→doorbell→answer→resume round-trip works from two plain shells.
5. **Tests + notes** — `tests/gate.test.ts` (real engine, no mocks: suspend/resume,
   isolation between trajectories, open() bookkeeping, doorbell timing) and
   `.madewell/work/reports/ws-c-notes.md` (queue API doc URLs, bridge lifecycle, token
   findings or limitation evidence). Done when: `bun test tests/gate.test.ts` exits 0.

## Constraints

- Touch ONLY your six paths. Do not commit. Do not push.
- NO polling loops anywhere — the whole point of nQ is suspend/resume. If the rivetkit
  queue API cannot express blocking request/reply, STOP and `mcp__tower__ask_user` with
  the evidence; do not ship a poll-shaped imitation.
- The bridge process must die cleanly with its parent and leave no orphans (`pgrep`
  evidence in your notes).
- Notification titles prefixed `cairn:` — never confusable with Tower's.
- NO MOCKS. Match `src/actors/hello.ts` style.

## Report back with

Board finding (topic `cairn`, from=`ws-c`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-c`):
1. Every file created/modified, one line each.
2. Verbatim tail of passing `bun test tests/gate.test.ts`.
3. Transcript of the two-shell ask/answer round-trip (commands + output).
4. Pane-token outcome: working demo OR documented limitation with evidence.
5. Queue API doc URLs; deps needed; deviations with reasons; anything unverified.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-c.done`
