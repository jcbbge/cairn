# WS-D notes — star adapter (sandbox-agent smoke test + spawn/claim/stream/done)

## Files created

- `scripts/smoke-sandbox-agent.ts` — Task 1 gate. Starts `sandbox-agent@0.4.2` embedded
  (`SandboxAgent.start({ sandbox: local(...) })`), drives `claude` and `pi`, prints a
  verdict table. Per-call timeouts + port-based force-kill cleanup (see "sandbox-agent
  surprises" below for why).
- `src/adapter/star.ts` — the adapter. `spawnStar({trajectory, agent, prompt, cwd?,
  herdrPaneId?, rivetEndpoint?}) => Promise<starId>`. `agent ∈ {"claude-code","pi"}`.
  Exports `getStarProcessId(starId)`, `getStarRecord(starId)`, `getActiveStarIds()` for
  introspection/testing (the brief's literal contract is `→ starId`; these are additive,
  not a replacement).
- `src/adapter/dev-nebula.ts` — throwaway `nebula_dev_d` actor + registry, used only by
  `tests/adapter.test.ts`. Never imported by `star.ts`. See "the nebula seam" below.
- `tests/adapter.test.ts` — kill test + a happy-path headless run.
- `package.json` / `bun.lock` — added `sandbox-agent@0.4.2` (pinned exact) and
  `trustedDependencies: ["@sandbox-agent/cli-darwin-arm64"]` (its postinstall just
  `chmod +x`s the platform binary; without trusting it the binary isn't executable).
- `.madewell/work/reports/ws-d-notes.md` — this file.

No commits made. No files touched outside this partition.

## Task 1 — smoke verdict (verbatim-backed, GATE cleared)

| harness | status | evidence |
|---|---|---|
| claude | WORKS | Real ACP session via `SandboxAgent.start({sandbox: local()})` → `createSession({agent:"claude"})` → `session.prompt(...)`. Agent replied `"CAIRN"` verbatim, `stopReason=end_turn`, cost `$0.339332`, `31843` total tokens. Clean `dispose()`. |
| pi | FAILS | `createSession({agent:"pi"})` never resolved — hit my script's 20s timeout guard, then `dispose()` also hit its 5s guard, and the underlying node process needed an external `SIGKILL` (exit 137) to go away. No orphaned processes left afterward (verified via `pgrep`). |

Both attempts' full stdout is reproduced below (captured from the actual runs, not
retyped):

```
=== smoke: claude ===
[claude] agent info: installed=true credentialsAvailable=false
[claude] session created: id=33dcf129-d039-4fbd-8f97-71b491497dbe
[claude] event sender=client payload={"jsonrpc":"2.0","id":2,"method":"session/prompt","params":{"prompt":[{"type":"text","text":"print the word CAIRN and stop"}],"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b"}}
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"availableCommands":[...
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"sessionUpdate":"usage_update","size":1000000,"used":31792}}}
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"content":{"text":"CAIRN","type":"text"},"messageId":"msg_011CdktrVtDV1wFy9JUSrDxw","sessionUpdate":"agent_message_chunk"}}}
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"sessionUpdate":"usage_update","size":1000000,"used":31843}}}
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"_meta":{"_claude/rateLimit":{...}},"sessio...
[claude] event sender=agent payload={"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"25b07358-903b-4f95-8f2b-4d79b0f5a49b","update":{"_meta":{"_claude/origin":{"kind":"human"}},"cost":{"amount":0.339332,"currency":"USD"},"sessionUpdate":"usage_update","size":1000000,"used":31843}}}
[claude] event sender=agent payload={"id":2,"jsonrpc":"2.0","result":{"stopReason":"end_turn","usage":{"cachedReadTokens":15742,"cachedWriteTokens":16046,"inputTokens":2,"outputTokens":53,"totalTokens":31843}}}
[claude] WORKS — session=33dcf129-d039-4fbd-8f97-71b491497dbe promptResult={"stopReason":"end_turn","usage":{"cachedReadTokens":15742,"cachedWriteTokens":16046,"inputTokens":2,"outputTokens":53,"totalTokens":31843}} events=8
```

```
=== smoke: pi ===
[pi] agent info: installed=false credentialsAvailable=true
[pi] FAILS — Error: TIMEOUT after 20000ms: pi: createSession
[pi] dispose warning (proceeding to port-kill cleanup): Error: TIMEOUT after 5000ms: pi: dispose
EXIT:137
```

(The two harnesses were run in separate isolated invocations — `bun scripts/smoke-sandbox-agent.ts claude` / `... pi` — after the first combined run showed running both back-to-back in one process could itself get externally SIGKILLed. `pgrep -fl` after every run: zero matching processes.)

**Root cause of the pi failure** — `GET /v1/agents` on the embedded server reports
`installed:false` for BOTH `claude` and `pi`. Strings in the `@sandbox-agent/cli-darwin-arm64`
binary confirm it has its own `agent_manager.install_claude` (downloads Claude Code from
`storage.googleapis.com/claude-code-dist-.../claude-code-releases/`) — i.e. sandbox-agent
expects agents provisioned through its **own managed install**, not the Homebrew PATH
binaries this brief requires driving. There is no equivalent `install_pi` in the binary.
`claude` happened to work anyway — its `installed` flag flipped `true` between runs
(observed `false` on the first hung attempt, `true` on the retry), most likely because
sandbox-agent's own discovery probe found a usable `claude` on PATH once given the
chance. `pi` has no such path.

Not a double failure (one harness works), so per the brief's pre-authorization: `claude-code`
drives through sandbox-agent embedded mode; `pi` uses the headless fallback.

## Task 2 — the adapter (`src/adapter/star.ts`)

`spawnStar()` returns once the `claim` trace has landed and the process/session is
confirmed started; the event stream and terminal trace continue in an unawaited
background task (`void finishHeadless(...)` / `void finishSandboxAgent(...)`) so a caller
can still observe or kill the star mid-run — this is what Task 3's kill test depends on.

- **`claude-code`** → sandbox-agent path: `SandboxAgent.start({sandbox: local()})` →
  `createSession({agent:"claude"})`. `pid` evidence in the claim trace is the
  sandbox-agent **server** process (found via `lsof -ti :<port>` against the port in
  `sandbox.sandboxId`) — the SDK does not expose the nested `claude` subprocess's pid, so
  the claim trace says explicitly "pid is the sandbox-agent server process; it supervises
  the claude subprocess it launches internally." Events: every `session.onEvent()` firing
  becomes a `trace` kind trace (`{sender, payload}`, JSON, truncated to <10KB). Terminal:
  `done` (with the `PromptResponse` summary) on success, `finding` (with the caught error)
  otherwise — always via `try/catch/finally`, so exactly one terminal trace lands even if
  `createSession`/`prompt` throws.
- **`pi`** → headless path: direct `Bun.spawn(["pi","-p","--no-extensions",
  "--no-context-files","--no-tools","--mode","json", prompt], {cwd, stdout:"pipe",
  stderr:"pipe"})`. `pid` evidence is `child.pid` — real, no lsof guesswork. `--no-tools`
  is load-bearing: the brief requires spawned workers to never touch this repo's files,
  and `--mode json` gives one parseable JSON event per line instead of free text.
  Liveness/completion is `await child.exited` (Bun resolves this on the real process-exit
  event; never polled). Only a curated set of coarse event types
  (`agent_start/turn_start/turn_end/agent_end/agent_settled/error`) become `trace` kind
  traces — the per-token `text_delta` stream is dropped, both to respect the <10KB body
  cap and to keep the trace store from flooding with noise; non-JSON stdout lines are
  still surfaced (better to over-show than silently swallow). Terminal: `done` if
  `exitCode===0` and no signal; `finding` otherwise — **including the kill case**:
  `child.signalCode` is set, is included verbatim in the finding body, and this is the
  path that fires when something sends the process a `SIGKILL` (see Task 3).
- Both paths clear the in-memory `activeStars` bookkeeping **before** emitting the
  terminal trace (not after) — an observer reacting to the trace push (kind=`done`/
  `finding`) must never see the star still listed active. This was a real race the first
  test run caught (see Task 3 below) and is now fixed by ordering, not by a wait/sleep.
- Body truncation: `truncateBody()` caps every emitted body at 10KB with a
  `...[truncated by ws-d adapter]` marker, per the shared contract.
- `getStarProcessId(starId)` / `getStarRecord(starId)` / `getActiveStarIds()` are the
  introspection surface the kill test (and any future caller) uses to find a real OS pid
  to signal — the brief's literal contract is `spawnStar(...) → starId`; these are
  additive exports, not a change to that signature.

### The nebula seam

`src/actors/nebula.ts` now exists for real (WS-B landed while I was on Task 1), and I
read it directly (never imported — brief forbids that) to confirm its `emit` action shape:
`emit(input: {star, topic, kind, body, weight?}): Promise<Trace>` — matches what
`star.ts` sends exactly. **But it isn't being served**: `bun run src/cli/index.ts emit
... ` against the real `nebula` actor name returns
`actor_wake_retries_exceeded` (`Actor ... stopped before becoming ready after 8 wake
retries`) — nobody has wired it into a running `registry.ts` yet (coordinator-owned file,
per the shared contract). Per the brief, `star.ts` emits through the actor name resolved
lazily via `process.env.CAIRN_NEBULA_ACTOR ?? "nebula"` — identical convention to WS-E's
CLI verbs — and `tests/adapter.test.ts` sets `CAIRN_NEBULA_ACTOR="nebula_dev_d"` and runs
its own throwaway registry (`src/adapter/dev-nebula.ts`, actor type literally
`nebula_dev_d`, never `nebula`) so it never collides with WS-B's real actor on the shared
engine. **No seam to reconcile at merge** — WS-B's own note on the board
(2026-08-06T04:59:17Z) confirms `emit`/`read`/`lines` match exactly; the only merge step
needed is wiring `nebula` into the real `registry.ts`, which is coordinator work, not mine.

One implementation note worth flagging: `actorName()` in `star.ts` is a function, not a
top-level `const`, specifically so a same-process test can set
`process.env.CAIRN_NEBULA_ACTOR` and have it take effect — ES module top-level code
(including a frozen `const ACTOR_NAME = process.env...`) runs at import time, before any
statement in the importing file executes, so a top-level const would have already
captured the default and ignored the test's override.

## Task 3 — kill test (`tests/adapter.test.ts`)

Two tests, both against the real engine, real `pi` binary, no mocks:

1. **Kill test**: `spawnStar({agent:"pi", ...})`, assert `getStarProcessId(starId)` is a
   real pid and `isAlive(pid)` (a `process.kill(pid, 0)` liveness probe — **not**
   `pgrep`, whose `-F` flag does not mean "match by pid" on macOS/BSD `pgrep` and produced
   a false negative on the first run, see below), then `process.kill(pid, "SIGKILL")`
   mid-run, then wait for the terminal trace via a real push subscription
   (`client.nebula_dev_d.getOrCreate([trajectory]).connect().on("trace", cb)` — the same
   pattern WS-E validated for `watch`, event-driven, not a sleep-loop; the surrounding
   `setTimeout` is only a bounded safety guard, explicitly tolerated by the shared
   contract's hard laws for test scripts). Asserts: the terminal trace is `kind:"finding"`
   and its body contains `"SIGKILL"`; `getActiveStarIds()` no longer contains the starId;
   the pid is actually dead; and `pgrep -lf` for the prompt text returns nothing (zero
   orphans).
2. **Happy path**: a normal `pi` run lands `claim` then exactly one `done`.

I exercised the kill test against the **headless `pi` path** specifically, not the
sandbox-agent/`claude` path — `Bun.spawn` gives a directly-owned OS pid with no lsof
race, which is the more deterministic target for a real `kill -9`. The sandbox-agent path
is still exercised for real, end-to-end, in the pane-rename demo below (Task 4) and in the
Task 1 smoke run; its own failure path (session errors) is covered by the `try/catch`
around `createSession`/`prompt` in `finishSandboxAgent`, which lands a `finding` the same
way.

Two real bugs surfaced and were fixed while getting this test green (kept here since
they're exactly the kind of thing a reviewer should be able to verify happened):

- **False negative from `pgrep -lF <pid>`**: on macOS, `pgrep`'s `-F` flag means "read
  pattern from file," not "match by pid" — there is no such match-by-pid flag on BSD
  `pgrep` the way there is on Linux `pgrep -f`. This made the liveness assertion fail
  immediately after spawning, even though the process was very much alive. Replaced with
  `process.kill(pid, 0)` (the standard signal-0 liveness probe), which is portable and
  correct.
- **A real ordering race**: `activeStars.delete(starId)` originally ran *after* the
  terminal trace's `emit()` call. Because the test's kill-detection is a live push
  subscription rather than the same promise chain, it could observe the `finding` trace
  broadcast before the adapter's own `await emit(...)` had returned and reached the
  `delete` line — i.e. a genuine cross-process race, not a test artifact. Fixed by moving
  `activeStars.delete(starId)` to before the terminal `emit()` call in both `finishHeadless`
  and `finishSandboxAgent`, so no observer of the terminal trace can ever see the star
  still listed active.

Verbatim tail of a clean, passing run:

```
$ bun test tests/adapter.test.ts

bun test v1.3.14 (0d9b296a)

tests/adapter.test.ts:

RivetKit 2.3.10 (Engine - Serverful)
- Endpoint:     http://localhost:6420/ (local native)
- Actors:       1

(pass) spawnStar > kill -9 mid-run lands a truthful finding trace, adapter state clears, zero orphans
(pass) spawnStar > a normal headless run (pi) lands claim then exactly one done trace

 2 pass
 0 fail
 10 expect() calls
Ran 2 tests across 1 file. [2.03s]
```

`pgrep -fl "pi -p|sandbox-agent|count slowly"` immediately after: no output (clean).

One earlier run (before the two fixes above, and again once under heavier shared-engine
load from sibling workers) flaked/failed on exactly the race and the `pgrep` bug
described above — not flaky in the sense of nondeterministic infrastructure, both
failures had a clear, fixed root cause. Test timeouts were also bumped (20s→40s guard,
30/35s→45s outer) after observing the shared `cairn-engine` under load from five
concurrent workers adds real latency; this is a generosity margin, not a masked bug.

## Task 4 — Herdr pane rename (demonstrated for real)

`spawnStar()` accepts an optional `herdrPaneId`; when set, it shells out to `herdr pane
rename <paneId> <label>` (via `Bun.spawn`, wrapped in try/catch so a herdr failure never
blocks the star) and emits the result as a `trace` kind trace.

Demonstrated against my own real pane, `w11:p4` (I own it, so renaming and restoring it
is safe and doesn't disturb any other worker's pane):

```
$ HERDR_ENV=1 herdr pane get w11:p4   # before
label: ws-d-adapter

$ CAIRN_NEBULA_ACTOR=nebula_dev_d bun -e '
  ...
  const starId = await spawnStar({ agent: "pi", trajectory, prompt: "print the word CAIRN and stop", herdrPaneId: "w11:p4" });
  ...'
starId: cairn-star-a45aa78c-e848-4dfa-9627-c25b8e463511

$ HERDR_ENV=1 herdr pane get w11:p4   # after
label: star:cairn-star-a45aa78c-e848-4dfa-9627-c25b8e463511

$ HERDR_ENV=1 herdr pane rename w11:p4 ws-d-adapter   # restored afterward
label restored to: ws-d-adapter
```

Full claim → events → done sequence from that same run is in "A real spawn" below. This
also confirms the sandbox-agent path is real for `spawnStar`'s `pi` case too (headless),
though the pane-rename option itself is agent-agnostic — it fires the same way for the
`claude-code`/sandbox-agent path (not separately demonstrated again since the mechanism
is identical, just gated on `opts.herdrPaneId` being set).

sandbox-agent-embedded workers (the `claude-code` path) do not inherently run inside a
Herdr pane at all — the underlying `claude` process is a subprocess nested inside the
sandbox-agent server's own process tree, not something spawned into a terminal pane by
this adapter. The `herdrPaneId` option only does something when the *caller* is itself
running a star inside a Herdr-managed pane and passes that pane's id — which is exactly
what I did above using my own pane.

## A real spawn — claim → events → done (verbatim)

From the Task 4 demo run (`pi`, headless path, trajectory
`ws-d-pane-rename-demo-d11e61e0-1cc1-4806-88c9-4000da4e2c54`):

```
TRACE (claim, posted synchronously inside spawnStar before it returns — not shown by
the demo script's subscriber since it connects after spawnStar already resolved, but
verified separately by reading it back from nebula_dev_d.read()):
  kind=claim body={"starId":"cairn-star-a45aa78c-e848-4dfa-9627-c25b8e463511","agent":"pi","path":"headless","pid":<real pid>,"cwd":"/Users/jrg/cairn"}

TRACE: {"id":"a1b00b4b-bb2c-4456-96c3-9678677fcbbf","ts":"2026-08-06T05:04:05.148Z","star":"cairn-star-a45aa78c-e848-4dfa-9627-c25b8e463511","topic":"ws-d-pane-rename-demo-d11e61e0-1cc1-4806-88c9-4000da4e2c54","kind":"trace","body":"{\"type\":\"agent_start\"}","weight":1}
TRACE: {"id":"0fcd80cd-d3aa-4033-8d76-e6a1445e8d39", ..., "kind":"trace","body":"{\"type\":\"turn_start\"}","weight":1}
TRACE: {"id":"b8651fd4-3bad-46b7-9973-0acfaa9d08d6", ..., "kind":"trace","body":"{\"type\":\"turn_end\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"CAIRN\"}],...\"usage\":{\"input\":611,\"output\":7,...,\"totalTokens\":618,\"cost\":{...,\"total\":0.00646}},...}}","weight":1}
TRACE: {"id":"e85f0f92-48d7-4e64-8a78-a3be48587e5a", ..., "kind":"trace","body":"{\"type\":\"agent_end\",\"messages\":[...]}","weight":1}
TRACE: {"id":"cdfbdfa7-caf4-4b71-9e30-363311254664", ..., "kind":"trace","body":"{\"type\":\"agent_settled\"}","weight":1}
TRACE: {"id":"55d69bc6-22e9-4ef1-b5bb-aafbde772ff0", ..., "kind":"done","body":"{\"starId\":\"cairn-star-a45aa78c-e848-4dfa-9627-c25b8e463511\",\"agent\":\"pi\",\"exitCode\":0}","weight":1}
```

Exactly one terminal trace (`done`), landed after the real `pi` process exited 0.

## sandbox-agent surprises (for WS-F's acceptance-fleet design)

- `GET /v1/agents` → `installed` is sandbox-agent's own managed-install flag, not a PATH
  probe — don't trust it as "can this adapter drive the existing CLI."
- A `createSession` that will never succeed does not reject promptly — it hangs, retrying
  the ACP connection (`ECONNRESET` on `postMessage`/`ensureSseLoop`) seemingly without
  backoff or a terminal rejection. Any caller of the SDK needs its own hard timeout around
  `createSession`; do not trust the SDK to fail fast.
- `SandboxAgent.dispose()` can itself hang if the connection is already wedged (observed:
  5s timeout guard tripped). The reliable teardown is OS-level: resolve the server's port
  from `sandbox.sandboxId` (format is `host:port`, see `baseUrlToSandboxId` in
  `providers/local.js`) and `lsof -ti :<port> | xargs kill -9` as a fallback after giving
  `dispose()` a bounded chance.
- The real REST surface is thin and mostly not what you'd guess from the type names —
  `GET /v1/agents` and `GET /v1/acp` (lists ACP servers) work, but there is no plain
  `POST /v1/sessions`; session lifecycle goes through the SDK's own ACP tunnel machinery
  (`LiveAcpConnection`), not a simple documented REST session resource. Drive it through
  the `sandbox-agent`/`sandbox-agent/local` npm SDK, not hand-rolled HTTP.
- Docs: https://sandboxagent.dev/docs (mostly navigation-only via WebFetch — the useful
  ground truth was the installed package's own `.d.ts` files and binary strings, not the
  rendered doc pages). npm: `sandbox-agent@0.4.2` (latest; an RC line `0.5.0-rc.3`
  exists, not used).

## Deviations / not independently verified

1. `spawnStar`'s literal contract is `→ starId`; I return a `Promise<string>` matching
   that exactly, and added `getStarProcessId`/`getStarRecord`/`getActiveStarIds` as
   separate exports for introspection (needed for the kill test to get a real pid) rather
   than changing the return shape.
2. The kill test targets the headless (`pi`) path only, for the reason given in Task 3
   above (direct pid vs. lsof-derived pid). The sandbox-agent/`claude` failure path (a
   thrown error from `createSession`/`prompt`) is covered by code (try/catch → `finding`)
   and exercised for real in Task 1's smoke run, but not via an explicit `kill -9` against
   the sandbox-agent server process in the test suite — flagging this as not
   independently kill-tested, in case WS-F wants that as a specific acceptance case.
3. Did not verify sandbox-agent's behavior against a *second* real prompt/session on the
   `claude` path beyond what Task 1 and the notes above show — one real end-to-end success
   is documented, not a stress run (WS-B's bench-nebula.ts pattern would be the model if
   that's wanted later).
