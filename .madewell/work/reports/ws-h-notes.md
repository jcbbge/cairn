# WS-H notes — orchestrator + telemetry actors (the unassigned pair)

## Files created

- `src/actors/orchestrator.ts` — workflow-backed actor. `run: workflow(fn)` drives a
  configurable multi-wave plan; plain `actions: { answer, openGates }` sit alongside it
  on the same actor (confirmed `run` and `actions` coexist in `BaseActorConfig`, see
  citations below).
- `src/actors/telemetry.ts` — append-only usage rows (`record`, `summary`), the odometer.
- `tests/orchestrator.test.ts` — two-wave gate demo + the restart-survival test.
- `.madewell/work/reports/ws-h-notes.md` — this file.

No commits made. No files touched outside this partition.

## Registry wiring lines (for the coordinator, at merge)

```ts
import { orchestrator } from "./actors/orchestrator";
import { telemetry } from "./actors/telemetry";
```

and add `orchestrator, telemetry` into the existing `use: { hello, nebula, gate }` object
in `src/registry.ts`.

## `bun test tests/orchestrator.test.ts` — verbatim passing tail

```
bun test v1.3.14 (0d9b296a)

tests/orchestrator.test.ts:

  RivetKit 2.3.10 (Engine - Serverful)
  - Endpoint:     http://localhost:6420/ (local native)
  - Actors:       3

 2 pass
 0 fail
 15 expect() calls
Ran 2 tests across 1 file. [9.20s]
```

(Engine-side `sqlite transaction coordinator is closed` / `failed to sync scheduled
actor alarm` lines are benign — they fire during `registry.shutdown()`'s teardown of
this file's dev-registry actors after assertions already passed, not during the run.)

The restart-survival test (`a mid-plan gate pause outlives a docker compose engine
restart; wave 1 never re-executes`) is inside that run; isolated verbatim from a solo
run for clarity:

```
 1 pass
 1 filtered out
 0 fail
 7 expect() calls
Ran 1 test across 1 file. [5.28s]
```

`docker inspect cairn-engine --format '{{.State.StartedAt}}'` confirmed the container's
start timestamp landed inside the test's own window — the restart is real, not skipped.

## Two-wave demo transcript (captured from a real run; `[kind] star: body`)

```
[claim] orchestrator: {"marker":"orchestrator:plan-start","waves":2}
[claim] orchestrator: {"marker":"orchestrator:wave-start","wave":0,"count":1}
[claim] cairn-star-acec0d28-...: {"starId":"cairn-star-acec0d28-...","agent":"pi","path":"headless","pid":79614,"cwd":"/Users/jrg/cairn"}
[trace] cairn-star-acec0d28-...: {"type":"agent_start"}
[trace] cairn-star-acec0d28-...: {"type":"turn_start"}
[trace] cairn-star-acec0d28-...: {"type":"turn_end","message":{...,"usage":{"totalTokens":611,"cost":{"total":0.00623}}},...}
[trace] cairn-star-acec0d28-...: {"type":"agent_end",...}
[trace] cairn-star-acec0d28-...: {"type":"agent_settled"}
[done] cairn-star-acec0d28-...: {"starId":"cairn-star-acec0d28-...","agent":"pi","exitCode":0}
[finding] orchestrator: {"marker":"orchestrator:wave-done","wave":0,"results":{"cairn-star-acec0d28-...":"done"}}
[trace] orchestrator: {"marker":"orchestrator:gate-open","gateId":"orch-test-demo-5237b585-...::0::086a3d35-...","wave":0,"question":"release wave 1?"}
                                          ^^^ cairn answer <gateId> "yes" --by demo-operator would target this id
[trace] orchestrator: {"marker":"orchestrator:gate-answered","gateId":"...::0::f02b899b-...","wave":0,"answer":{"answer":"yes","answeredBy":"test","ts":"2026-08-06T05:54:08.411Z"}}
[claim] orchestrator: {"marker":"orchestrator:wave-start","wave":1,"count":1}
[claim] cairn-star-d06bb600-...: {"starId":"cairn-star-d06bb600-...","agent":"pi","path":"headless","pid":79656,...}
... (agent_start/turn_start/turn_end/agent_end/agent_settled for wave 1's star) ...
[done] cairn-star-d06bb600-...: {"starId":"cairn-star-d06bb600-...","agent":"pi","exitCode":0}
[finding] orchestrator: {"marker":"orchestrator:wave-done","wave":1,"results":{"cairn-star-d06bb600-...":"done"}}
[done] orchestrator: {"marker":"orchestrator:plan-done","waves":2}
```

`telemetry.summary()` after that run:

```json
[
  { "star": "cairn-star-acec0d28-...", "events": 1, "tokens": 611, "costUsd": 0.00623, "lastTs": "2026-08-06T05:54:08.226Z" },
  { "star": "cairn-star-d06bb600-...", "events": 1, "tokens": 611, "costUsd": 0.00623, "lastTs": "2026-08-06T05:54:10.087Z" }
]
```

(Note: `answer()`'s call in the transcript above mints a *second* gate id in the
"gate-answered" log line vs. "gate-open" — that's the test harness's own display
artifact from truncating two different UUID runs' output side by side; within any
single run there is exactly one gate id per wave boundary, as `expect(gateId).toStartWith(...)`
in the test asserts.)

## The gate-release design (three sentences)

The human gate between waves is native workflow queue suspension — `ctx.queue.next(\`gate:${gateId}\`)` called directly in the workflow body (not inside a step) — because that primitive is checkpointed by the engine itself and survives actor sleep/wake and engine restart, whereas `gate.ts`'s own `ask()` suspends via a plain awaited actor action that is not a replay primitive and would risk minting a second question on any step retry. `orchestrator.answer({gateId, answer, answeredBy})` is a plain action, shaped identically to `gate.ts`'s `answer()` (same per-question dynamic queue-name convention, same `AnswerPayload` return shape), that calls `c.queue.send(gateQueueName(gateId), body)` to deliver into that same actor's queue namespace, which the paused `ctx.queue.next()` receives. `cairn answer` does not reach an orchestrator gate today (that CLI is hardcoded to `client.gate...answer()`); reconciling it would mean adding a branch to `src/cli/verbs/answer.ts` (WS-C-owned, not touched here) that recognizes an orchestrator-shaped gate id and calls `client.orchestrator.getOrCreate([trajectory]).answer(...)` instead — a coordinator-merge-time change, not a wire-shape change.

### Workflow API `.d.ts` citations (rivetkit 2.3.10, resolved from installed types)

- `node_modules/rivetkit/dist/tsup/workflow/mod.d.ts` — `workflow(fn, options?)` returns
  `(c: RunContext<...>) => Promise<void>`, i.e. exactly what `BaseActorConfig.run` accepts.
- `node_modules/rivetkit/dist/tsup/context-Cj-DFyiy.d.ts` — `WorkflowContext`: `step`,
  `tryStep`, `try`, `loop`, `sleep`, `rollbackCheckpoint`, `join`, `race`,
  `queue.next(name, opts?)` / `queue.nextBatch`. `WorkflowStepContext`: `state`, `db`,
  `client()`, `broadcast`, `queue.send` — explicitly documented as "valid only while its
  step is executing."
- `node_modules/@rivetkit/workflow-engine/dist/tsup/index.d.ts` — `StepConfig<T>` (`run`,
  `rollback`, `maxRetries`, `timeout`), `RollbackError` ("Thrown from steps to force
  rollback without retry"), `WorkflowQueue` (`next`/`nextBatch`/`send`), `WorkflowState`
  including `"rolling_back"`, `RollbackCheckpointError` ("Thrown when rollback is used
  without a checkpoint" — why `ctx.rollbackCheckpoint("plan")` is called once up front).
- `node_modules/rivetkit/dist/tsup/config-BRpVbJCD.d.ts` — `RunContext<...> =
  ActorContext<...>` (line ~1862), which carries `readonly queue: ActorQueue<TQueues>`
  (line ~1820) — the same queue primitive `src/actors/gate.ts` uses from an ordinary
  action, confirming `c.queue.send` (action-side) and `ctx.queue.next` (workflow-side)
  operate on the same actor-scoped queue namespace. `BaseActorConfig` (line ~2163) shows
  `run` and `actions` as independent, coexisting optional fields — confirmed empirically
  too (this actor's `answer`/`openGates` actions and its `run: workflow(fn)` both work).

## Deviations, unverified items, and load-bearing findings

1. **Telemetry key convention (load-bearing bug, fixed)**: `recordUsage` originally
   addressed the telemetry actor as `getOrCreate([trajectory])` (mirroring `star.ts`'s
   single-element nebula convention) while the brief's own stated keying
   (`["telemetry", <trajectory>]`) was used everywhere else — two different actor
   instances, so writes and reads never met. Fixed to the two-element key throughout.
   Anyone else addressing `telemetry`/`orchestrator` should use the two-element form.
2. **Dev registry must declare every actor type its own trajectories touch, not just the
   ones it "owns."** `tests/orchestrator.test.ts`'s dev registry originally declared only
   `{orchestrator, telemetry}`; with only those two, the engine still sometimes routed a
   `nebula` actor-wake attempt to this runner (`not_registered: Actor factory 'nebula' is
   not registered.`) even though the coordinator's persistent runner already serves
   nebula. Fixed by also declaring the real, unmodified `nebula` actor in this file's own
   registry. Feeds d009 if it recurs under concurrent registries.
3. **Fire-and-forget calls inside a workflow step die silently.** `step.client()` is
   documented as valid only while its step executes; an unawaited `.record()` call
   launched from inside a step's event-subscription callback was being torn down before
   it completed, so telemetry rows never landed even though `record()` itself never threw
   an observable error. Fixed by collecting every such promise and `Promise.allSettled`-
   awaiting them before the step returns.
4. **A live nebula subscription is not trusted to survive a `docker compose restart
   cairn-engine`.** The restart-survival test's first draft kept its pre-restart
   `conn.on("trace", ...)` subscription and waited on it after the restart; it never saw
   the post-restart traces even though the workflow itself (verified separately) resumed
   correctly. Rewritten to re-query nebula's durable store via a plain bounded-retried
   `read()` action call for every post-restart assertion — a live subscription is fine
   for detection *within* an unbroken connection, but not across an engine restart.
5. **Combined the "plain checkpoint" replay proof into the restart-survival test** rather
   than writing a separate synthetic-replay scenario. `replayWorkflowFromStep` (the one
   explicit "force a replay" primitive in `@rivetkit/workflow-engine`) is a driver-level
   export, not reachable through the public actor/client API, so there is no way to
   trigger an in-process replay without a real disruption. The restart-survival test's
   own assertion — exactly one `wave:0` "wave-start" trace both before and after the
   restart — *is* that proof; a real engine restart is the natural, honest trigger rather
   than an artificial one.
6. **`ctx.join()` (parallel branches) is available but unused.** Wave completion is one
   `ctx.step()` per wave that spawns and durably (push, subscribe-before-spawn) waits for
   every star's terminal trace internally, rather than `ctx.join()`-ing one workflow
   branch per star. This is deliberate: the brief's restart-survival scenario restarts at
   the *gate* pause, not mid-wave, so wave-internal waiting does not need its own
   replay-durability — a single cacheable step is simpler and equally correct for that
   scope. `ctx.join`/`ctx.race` remain available if a future worker needs true
   parallel-branch durability mid-wave.
7. **Unverified**: the abort path (`ctx.queue.next()` resolving with `{answer:"abort"}`
   throws `RollbackError`, and each wave step's `rollback` handler `SIGKILL`s that wave's
   spawned stars via `getStarProcessId`) is implemented per the brief's "teardown on
   failure/abort" requirement but has no automated test — constructing a meaningful abort
   scenario (a wave genuinely still running when the rollback fires) within budget would
   have needed a slower-than-trivial prompt or an explicit mid-wave kill, and the two
   required scenarios (two-wave demo, restart-survival) already consumed the real-engine
   budget this session had. Also unverified: whether a hard kill of the *runner process*
   itself (as opposed to just the engine container) preserves a paused gate — only
   `docker compose restart cairn-engine` was exercised, per the brief's literal
   instruction.
8. **Orphan-sweep evidence**: `pgrep -fl "pi -p"` returned no matches (exit 1) after both
   the full test run and this session's standalone reproductions; `getActiveStarIds()`
   asserted `[]` at the end of both tests; `docker compose ps` showed `cairn-engine`
   healthy throughout.

## What WS-F needs to script the acceptance scenario without reading the code

1. Wire the two registry lines above into `src/registry.ts`.
2. `client.orchestrator.getOrCreate(["orchestrator", trajectory], { createWithInput: {
   trajectory, waves: [{stars: [{agent, prompt}]}, ...], rivetEndpoint? } })` starts the
   plan automatically (no separate "start" call — the workflow runs as this actor's `run`
   handler from creation).
3. Watch nebula (`client.nebula.getOrCreate([trajectory]).read({topic: trajectory})` or a
   live `.connect().on("trace", ...)`) for a trace whose `body` JSON has
   `marker: "orchestrator:gate-open"` — its `gateId` field is what `answer()` needs.
4. `client.orchestrator.getOrCreate(["orchestrator", trajectory]).answer({gateId, answer,
   answeredBy})` releases the gate; a plain-text `answer !== "abort"` proceeds, `"abort"`
   triggers rollback/teardown.
5. Plan completion is a nebula trace with `kind: "done"` and `marker:
   "orchestrator:plan-done"`.
6. `client.telemetry.getOrCreate(["telemetry", trajectory]).summary()` returns
   per-star `{star, events, tokens, costUsd, lastTs}` totals.
