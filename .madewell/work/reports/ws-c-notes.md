# WS-C notes — gate actor (nQ), Herdr integration, ask/answer verbs

## Files created

- `src/actors/gate.ts` — the gate actor: `ask`/`answer`/`open` actions, `opened`/`answered` events, local `Trace` type (mirrors the shared contract).
- `src/herdr/tokens.ts` — `setQuestionToken`/`clearQuestionToken`, wrapping `herdr pane report-metadata`.
- `src/herdr/doorbell.ts` — the standalone doorbell bridge process (notification + pane-token side effects).
- `src/cli/verbs/ask.ts` — `cairn ask <trajectory> <topic> "<question>" [--star s] [--pane id]`.
- `src/cli/verbs/answer.ts` — `cairn answer <questionId> "<text>" [--by name]`.
- `tests/gate.test.ts` — real-engine test suite (self-contained dev registry, no mocks).
- `.madewell/work/reports/ws-c-notes.md` — this file.

No other files touched. Did not edit `package.json`/`bun.lock`/`src/registry.ts`/`src/schema.ts`. No commits made.

## The load-bearing discovery: one completable checkout at a time, per queue name

The brief's pre-verified facts flagged that the exact rivetkit 2.3.10 queue API shape for
blocking request/reply was unverified. I resolved it by reading the installed package
directly (`node_modules/rivetkit/src/actor/config.ts`, `ActorQueue` interface — `send`,
`next`, `nextBatch`, `waitForNames`, `enqueueAndWait`, `tryNext`, `tryNextBatch`, `iter`),
confirmed against the public source at the same version's commit lineage:

- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/actor/config.ts
  (`ActorQueue<TQueues>`, `QueueNextOptions`, `QueueEnqueueAndWaitOptions` — the `next`/`iter`/`enqueueAndWait`/`complete` primitives)
- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/actor/schema.ts
  (`queue()`/`event()` schema-token helpers)
- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/workflow/driver.ts
  (`queueManager.receive`/`completeMessage`/`waitForNames` wiring — confirms the queue's
  completable checkout is engine/actor-managed state, not a per-call JS object)
- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/client/actor-conn.ts
  (`on`/`onOpen`/`ready`/`dispose` — the client-side push subscription and connection lifecycle)
- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/client/actor-handle.ts
  (`connect()`, action-call proxying — see the `dispose()` vs `disconnect()` finding below)
- https://github.com/rivet-dev/rivet/blob/main/rivetkit-typescript/packages/rivetkit/src/registry/index.ts
  (`setup()`, `start()`, `startAndWait()`, `shutdown()`)

These GitHub paths were confirmed to exist via `gh api` against `main`; the actual
version-matched source of truth I read and tested against was the installed
`rivetkit@2.3.10` package under `node_modules/rivetkit/src/**`, not a live doc fetch —
`rivet.dev/docs` was not consulted this session (the installed package's own TypeScript
was more precise and faster to verify against than doc prose, matching WS-A's experience).

**What I verified empirically (not documented anywhere I found) and had to redesign around:**
my first implementation used a single actor-lifetime background consumer (`run` handler,
`for await (const msg of c.queue.iter({names:["question"], completable:true}))`, storing
each message's `.complete` in an ephemeral `vars` map for `answer` to call later). This
crashed the actor's `run` handler on the *second* iteration with:

```
RivetError: Previous completable queue message is not completed. Call `message.complete(...)`
before receiving the next message.
```

This fires even before a second message exists — the engine refuses to let a consumer
advance past an uncompleted completable checkout, full stop. That makes a single shared
consumer fundamentally incompatible with multiple simultaneously-open questions (the
brief's own requirement). The fix: **each question gets its own single-use, dynamically-
named queue channel**, `q:<questionId>` (not declared in a static `queues:` schema config,
which would constrain names to a fixed literal set — omitting it lets `c.queue` accept
any string). `ask` calls `enqueueAndWait(queueNameFor(id), body)` on its own channel and
suspends; `answer` does a one-shot `next({names:[queueNameFor(id)], completable:true})`
immediately followed by `.complete(payload)` on that exact message, all within the same
action call. No two questions ever share a channel, so the one-outstanding-checkout
invariant never triggers, and any number of questions can be open concurrently, answered
in any order. Verified: two concurrent asks on one trajectory, answered out of order,
both resolve correctly (see test "two concurrent asks on the same trajectory resolve
independently, out of order").

**Second empirical finding:** the client connection object's `.disconnect()` is not a
real method — `ActorConnRaw`/`ActorHandleRaw` proxy any unrecognized property name as a
remote action call, so `conn.disconnect()` actually tries (and fails, `action_not_found`)
to invoke an action literally named `"disconnect"` on the actor. The real teardown method
is `.dispose()`. Both `doorbell.ts` and `ask.ts` originally had this bug (visible as an
`action_not_found` warning polluting stdout); fixed in both.

**Third empirical finding:** `.connect()` returns synchronously but the WebSocket
handshake is async — `.on(...)` registers a local handler immediately, but a broadcast
fired before the handshake completes is missed entirely (no replay to late subscribers).
Both `doorbell.ts` and `ask.ts`'s id-discovery subscription now `await conn.ready` before
doing anything that could race a broadcast.

## Question id format

`ask` mints ids as `<trajectory>::<uuid>` using the actor's own key (`c.key`), not a
caller-supplied trajectory. This lets `cairn answer <questionId> ...` recover which gate
actor to address (`trajectoryOfQuestionId`, exported from `gate.ts`) without a
`--trajectory` flag, matching the brief's exact CLI signature for `answer`.

## Test suite — verbatim tail of a passing run

```
$ bun test tests/gate.test.ts

bun test v1.3.14 (0d9b296a)

tests/gate.test.ts:

  RivetKit 2.3.10 (Engine - Serverful)
  - Endpoint:     http://localhost:6420/ (local native)
  - Actors:       1

 5 pass
 0 fail
 26 expect() calls
Ran 5 tests across 1 file. [1.57s]
```

(The `actor_wake_retries_exceeded` / `internal_error` lines bun prints above the summary
on most runs are expected noise: one is the isolation test's own deliberately-failing
cross-trajectory `answer` call — `await expect(handleB.answer(...)).rejects.toBeTruthy()`
— the rest are transient engine-side wake retries.)

**Observed flakiness, disclosed rather than hidden:** across ~10 runs this session, 2
failed — once the doorbell test (timed out waiting for a log line), once the `open()`
bookkeeping test — each on a different test, each re-passing cleanly on immediate retry,
and each coinciding with an `actor_wake_retries_exceeded` or `internal_error` line from
the engine. `docker stats cairn-engine` showed the container itself idle (0.33% CPU) at
the time, so this isn't the engine being resource-starved; it looks like a routing race
in the engine's runner table when multiple ephemeral test registries (mine, restarted on
every `bun test` invocation, plus WS-B's/WS-D's own concurrently-running test registries
this session) register/deregister against the same shared engine in quick succession. Not
reproduced in isolation (only ever seen while other workers' test suites were also
running against the engine). Flag for the coordinator: re-run `bun test tests/gate.test.ts`
standalone (no sibling test suites concurrently active) if this needs a clean-room
confirmation; every standalone run this session passed 5/5.

Coverage: single ask/answer suspend-resume; two concurrent asks on one trajectory
resolved out of order; two-trajectory isolation (cross-trajectory `answer` rejects,
`open()` never leaks across trajectories); `open()` bookkeeping across a 0→1→2→1→0
sequence; doorbell notification latency ≤1s with pgrep-verified clean bridge exit.

## Two-shell ask/answer round-trip transcript

Real transcript, two separate shell invocations against a standalone dev registry
(`setup({use:{gate}}).startAndWait()` in a throwaway script — production use needs the
coordinator to add `gate` to `src/registry.ts` at merge; see Deviations):

```
$ TRAJ="cli-demo2-1785992670"

# shell 1
$ bun src/cli/verbs/ask.ts "$TRAJ" release "should we ship v1?" --star demo-asker
# (stderr, printed as soon as the question opens:)
questionId: cli-demo2-1785992670::92968769-1d90-4399-b05a-12678cb3df44
# (blocks here)

# shell 2
$ bun src/cli/verbs/answer.ts "cli-demo2-1785992670::92968769-1d90-4399-b05a-12678cb3df44" "yes, ship it" --by demo-answerer
{"answer":"yes, ship it","answeredBy":"demo-answerer","ts":"2026-08-06T05:04:30.197Z"}

# shell 1 resumes and prints (stdout, exactly the answer, nothing else):
yes, ship it
$ echo $?
0
```

## Herdr doorbell — lifecycle

`src/herdr/doorbell.ts` is a standalone Bun script, one process per trajectory, never
imported by the actor or the engine. Usage: `bun src/herdr/doorbell.ts <trajectory>`.

- Holds one persistent `connect()` WebSocket to that trajectory's gate actor.
- `.on("opened", ...)` fires `herdr notification show "cairn: question from <star>"
  --body "<question>" --sound request` and (if the question carries `options.pane`)
  `src/herdr/tokens.ts`'s `setQuestionToken`.
- `.on("answered", ...)` clears the pane token if one was set.
- Prints one `{"kind":"ready",...}` JSON line to stdout once `conn.ready` resolves (true
  subscription-live readiness, not just local handler registration — see the finding
  above), then one JSON line per `opened`/`answered` event. A launcher does a bounded
  wait for `"ready"` instead of guessing a sleep duration.
- Exits via `SIGINT`/`SIGTERM`, calling `conn.dispose()` first, then `process.exit(0)`.
- **Owned by:** `cairn ask` spawns one for the duration of its own blocking wait and
  kills it in a `finally` block (and on its own `SIGINT`/`SIGTERM`), so it never outlives
  its parent. `tests/gate.test.ts` spawns one directly to measure notification latency
  and kills it the same way. Verified no orphan: `pgrep -f "doorbell.ts <trajectory>"`
  returns empty after every kill, both in the test's own assertion and manually (`pgrep
  -fl doorbell.ts` → no stray doorbell processes after killing).

**Known simplification, not fixed:** each `ask` CLI invocation spawns its own bridge
process, and the gate actor broadcasts `opened`/`answered` to *every* connection, not
just the asker's own. If two `ask` invocations run concurrently against the *same*
trajectory, each spawns its own bridge, and both bridges receive both questions' events
— so each open question gets one duplicate notification/token-set per concurrently-alive
bridge, instead of exactly one. Notifications still fire (and still within ≤1s — the
"Done when" criterion), they're just not deduplicated across bridges. A production
version would want one long-lived bridge per trajectory (with a lock/pidfile) rather than
one per `ask` call; out of scope for this brief's demonstration.

## Pane tokens — working demo, not a fallback

Requirement 6's fallback authorization (deliver notifications only, document the
limitation) was **not needed** — pane tokens work from an external process. Demonstrated
live against this session's own Herdr pane (`w11:p5`, this worker's actual pane):

1. `cairn ask ... --pane w11:p5 "should we ship it?"` → gate broadcasts `opened` with
   `options.pane="w11:p5"`.
2. Doorbell bridge calls `setQuestionToken("w11:p5", "should we ship it?")`, i.e.
   `herdr pane report-metadata w11:p5 --source custom:cairn --token q="should we ship
   it?" --ttl-ms 3600000`.
3. `herdr pane list` (re-fetched mid-test) showed `w11:p5`'s `tokens.q` set to the
   question text.
4. After `answer`, the bridge's `answered` handler calls `clearQuestionToken`
   (`--clear-token q`); a follow-up `herdr pane list` showed `w11:p5`'s tokens back to
   just `{"task": "..."}` — `q` cleared.

Reused the existing `$q` token (not a new `cairn:`-namespaced one) because it already has
a consumer (the L3 spine daemon watches `$q` on blocked panes to decide when to
escalate) — see `~/herdr-spine/docs/spine-tokens.md`. Source tag `custom:cairn`
distinguishes these writes from Tower's own `custom:spine` writes on a pane both systems
might touch.

## Deps needed

None beyond `rivetkit` (already installed by WS-A). No new dependency requests.

## Deviations from the brief, with reasons

- **Per-question dynamic queue names instead of one shared `question` queue** — required
  by the empirical one-outstanding-checkout constraint above; without this, only one
  question could ever be open at a time.
- **No `queues:`/static schema config on the actor** — a direct consequence of the above
  (dynamic names aren't expressible in that config's fixed-key type).
- **No `run:` handler / no persistent background consumer** — superseded by the
  per-question one-shot dequeue-then-complete inside `answer` itself; there is nothing
  left running in the background to hold the actor awake.
- **`ask` CLI verb opens a second, short-lived connection purely to discover the
  questionId** (not in the brief's literal spec, but necessary: the brief's own CLI
  contract has `answer` take a bare `questionId` with no other context, and `ask`'s
  return value only carries the *answer*, not the id — a human or script driving a
  second shell needs to learn the id from somewhere). This is push-based
  (`connect()`+`.on("opened")`, gated on `conn.ready`), never a poll.
- **`answer` accepts an optional `--by name` flag** beyond the brief's literal
  `cairn answer <questionId> "<text>"` signature, defaulting to `$USER` — needed because
  the gate action requires `answeredBy` and the brief's CLI spec doesn't otherwise supply
  it.

## Not independently verified

- Actor-restart durability of an in-flight `ask` suspension: since there's no more
  `vars`-held completion state (removed along with the background-consumer design), the
  actual suspension for an open question lives entirely in the engine's own durable
  queue/action-call state, not in this actor's JS memory — I did not test killing and
  restarting the registry process mid-suspension to confirm the engine itself resumes an
  in-flight `enqueueAndWait` correctly across a runner restart. This is an engine-level
  guarantee (or lack of one) beyond what this brief's time budget covered.
- Behavior under many-hundreds of concurrently open questions on one trajectory (only
  tested with 2).
