# WS-E notes — CLI + observability

## Files created

- `src/cli/index.ts` — verb dispatcher (`cairn <verb> [args...]`), usage on unknown verb,
  propagates exit codes. Comment marks the one-line-per-verb spot where WS-C's
  ask/answer get wired in at merge.
- `src/cli/verbs/emit.ts` — `emit <trajectory> <topic> <kind> <body> [--star s] [--weight w]`
- `src/cli/verbs/read.ts` — `read <trajectory> [--topic t] [--kind k] [--since ts] [--limit n]`
- `src/cli/verbs/watch.ts` — `watch <trajectory> [--topic t]` (push subscription, not polling)
- `src/cli/verbs/lines.ts` — `lines <trajectory> <topic>` (desire-line ranking)
- `src/cli/verbs/status.ts` — `status` (engine + runner reachability)
- `.madewell/work/reports/ws-e-notes.md` — this file

No other files touched. No commits made. No `package.json` edits.

## The dev seam: `CAIRN_NEBULA_ACTOR`

`src/actors/nebula.ts` (WS-B) had not landed when this work started (only `src/schema.ts`
existed — its `Trace`/`TraceKind` shape matches what I hand-rolled in each verb file
exactly, confirming the schema is stable). Per the brief, I built a self-contained dev
registry to test against instead of importing WS-B's files:

- Location (NOT in the repo, disposable): a scratchpad directory outside `/Users/jrg/cairn`
  — `ws-e-dev-registry/{nebula_dev_e.ts,registry.ts}`. `bun` resolved `rivetkit@2.3.10`
  for it from bun's own global install cache even though it sits outside the repo tree
  (verified: `require.resolve("rivetkit")` from that directory pointed at
  `~/.bun/install/cache/rivetkit@2.3.10@@@1`, the identical pinned version) — so nothing
  needed to be written inside the repo, and your partition stayed exactly seven files.
- Actor type name: `nebula_dev_e` (never `nebula`), run as a second, independent runner
  process alongside whatever WS-B/the real registry runs — per the brief, so the two
  can never collide on the shared engine.
- Actions it implements: `emit(trace)`, `read(filter?)`, `lines(topic)`, broadcasting
  event `"trace"` on emit. This is my **assumption of nebula's action-name contract** —
  the shared contract document pins the `Trace` schema and the `["nebula", trajectory]`
  key shape, but does not pin nebula's action names. **Seam for merge:** confirm
  `nebula.ts` exposes `emit`/`read`/`lines` with these signatures, or update the verb
  files's action-call names to match whatever WS-B actually shipped.
- Every verb resolves the actor name via `process.env.CAIRN_NEBULA_ACTOR ?? "nebula"`.
  Production default is `"nebula"` — completely unaffected unless the env var is set.
  This is the only non-obvious code in the delivered files; it exists solely to make the
  dev stand-in swappable without touching verb logic, and is dead weight once `nebula`
  is live (fine to leave — the fallback is transparent).

## Cross-harness proof (verbatim)

Trajectory `ws-e-cross-harness`, topic `harness`, three stars, `CAIRN_NEBULA_ACTOR=nebula_dev_e`
in every invocation (since `nebula` itself wasn't being served by anyone during this run).

**(a) This Claude Code session's shell:**
```
$ bun run src/cli/index.ts emit ws-e-cross-harness harness trace "emitted from claude-code shell" --star cc
{"id":"cfd6088a-7ef4-4002-a372-e3bf47e61c75","ts":"2026-08-06T04:48:49.554Z","star":"cc","topic":"harness","kind":"trace","body":"emitted from claude-code shell","weight":1}
```

**(b) pi, non-interactive (`pi -p`):**
```
$ pi -p --no-extensions --no-context-files "Run this exact shell command and show me its raw stdout: CAIRN_NEBULA_ACTOR=nebula_dev_e bun run src/cli/index.ts emit ws-e-cross-harness harness trace 'emitted from pi' --star pi"
Raw stdout:

{"id":"a8206ae5-180b-419d-adae-ee17ea5e6225","ts":"2026-08-06T04:48:55.842Z","star":"pi","topic":"harness","kind":"trace","body":"emitted from pi","weight":1}
```

**(c) Bare zsh, cwd `/tmp` (no `.env` present — env exported by hand, proving the CLI
does not secretly depend on bun's `.env` autoload):**
```
$ zsh -c '
cd /tmp
export RIVET_ENDPOINT="http://default:<token>@localhost:6420"
export CAIRN_NEBULA_ACTOR=nebula_dev_e
bun run /Users/jrg/cairn/src/cli/index.ts emit ws-e-cross-harness harness trace "emitted from bare zsh with exported env" --star zsh
'
{"id":"3e3cbe5f-fb37-4a37-ad8b-662f8ee3061e","ts":"2026-08-06T04:49:03.834Z","star":"zsh","topic":"harness","kind":"trace","body":"emitted from bare zsh with exported env","weight":1}
```

**`read` shows all three, newest last:**
```
$ bun run src/cli/index.ts read ws-e-cross-harness --topic harness
{"id":"cfd6088a-7ef4-4002-a372-e3bf47e61c75","ts":"2026-08-06T04:48:49.554Z","star":"cc","topic":"harness","kind":"trace","body":"emitted from claude-code shell","weight":1}
{"id":"a8206ae5-180b-419d-adae-ee17ea5e6225","ts":"2026-08-06T04:48:55.842Z","star":"pi","topic":"harness","kind":"trace","body":"emitted from pi","weight":1}
{"id":"3e3cbe5f-fb37-4a37-ad8b-662f8ee3061e","ts":"2026-08-06T04:49:03.834Z","star":"zsh","topic":"harness","kind":"trace","body":"emitted from bare zsh with exported env","weight":1}
```

## `watch` — live push transcript

```
$ bun run src/cli/index.ts watch ws-e-watch-verify &
cairn watch: subscribed to ws-e-watch-verify, ctrl-c to exit

# in another shell, while watch is still running:
$ bun run src/cli/index.ts emit ws-e-watch-verify live trace "pushed while watching" --star ws-e
{"id":"a5571172-a0db-4f16-8b9e-60912c30656a","ts":"2026-08-06T04:48:20.281Z","star":"ws-e","topic":"live","kind":"trace","body":"pushed while watching","weight":1}

# watch's own stdout, updated the instant the emit landed (no poll delay observed):
cairn watch: subscribed to ws-e-watch-verify, ctrl-c to exit
{"id":"a5571172-a0db-4f16-8b9e-60912c30656a","ts":"2026-08-06T04:48:20.281Z","star":"ws-e","topic":"live","kind":"trace","body":"pushed while watching","weight":1}

# ctrl-c:
$ kill -INT <watch-pid>
# process exits 0, no hang, no orphaned socket
```

`watch` is implemented via `client.<actor>.getOrCreate([trajectory]).connect()` then
`conn.on("trace", cb)` — a real persistent connection with server push
(`c.broadcast("trace", trace)` on the actor side), never a read-loop. `SIGINT` calls the
unsubscribe function returned by `.on()`, then `conn.dispose()`, then resolves the verb's
promise with exit code 0 — no `while true … sleep`.

## Subscription API — how I resolved it

The brief flagged that the client-side subscription shape for rivetkit 2.3.10 hadn't
been verified. I read it directly out of the **installed package's own type
declarations** (ground truth for the exact pinned version, no doc-drift risk):
`node_modules/rivetkit/dist/browser/client.d.ts` (`ActorConnRaw.on()`/`.once()`, lines
~540-560; `ClientRaw`/`ActorAccessor.getOrCreate().connect()`) and
`node_modules/rivetkit/dist/tsup/context-Cj-DFyiy.d.ts` (`broadcast()` on the actor-side
context, line 49). Cross-checked against the live doc page, which confirms the same
shape:
- https://rivet.dev/docs/clients/javascript — "subscribe... `.connect()` first, then
  `.on(eventName, callback)`", with the same method names and pattern I built against.

Both sources agree; I ran the actual code against the real engine (see the `watch`
transcript above) rather than trusting either source blind.

## Bin entry (for the coordinator to add at merge)

```json
"bin": { "cairn": "./src/cli/index.ts" }
```

`index.ts` already carries `#!/usr/bin/env bun` and an `import.meta.main` guard, so this
is a drop-in addition to `package.json` — no other change needed.

## New deps

None. Everything is built on `rivetkit`, already a dependency (`rivetkit/client` is a
subpath export of the same package). No `package.json` edit requested.

## Deviations / seams / not independently verified

1. **Nebula action names are an assumption** (`emit`/`read`/`lines`) — see "The dev seam"
   above. This is the one thing that must be reconciled against WS-B's real `nebula.ts`
   at merge; if the names differ, only the four `client[ACTOR_NAME].getOrCreate([...]).X(...)`
   call sites need updating, not the CLI structure.
2. **`status`'s "trajectory count/summary"** — the brief said "if cheaply available." It
   is not: the public `Client`/`ActorAccessor` surface (`get`/`getOrCreate`/`getForId`/
   `create`) has no list method; only the internal `EngineControlClient` driver
   (not exposed to CLI-facing clients) has `listActors`. `status` reports this
   explicitly rather than faking a count (`"trajectories": "unavailable via public
   client API..."`).
3. **`status`'s runner-reachability check is not `resolve()`.** I initially tried
   `getOrCreate(key).resolve()` and found empirically that it succeeds even when zero
   runners are registered for that actor type — `resolve()`/`getOrCreate()` only create
   the engine-side actor record; the wake-to-a-runner step happens lazily on the first
   real action call. Confirmed by running `read` against `nebula` (no runner) and
   watching it fail after 8 s with `group=guard code=actor_wake_retries_exceeded,
   message="...stopped before becoming ready after 8 wake retries..."`. `status` now
   sends a real (deliberately unknown) action name and reads the error `code`:
   `actor_wake_retries_exceeded` = no runner (down); `action_not_found` = a runner
   answered (up, regardless of whether that exact action exists). Verified both
   branches against `nebula` (down, real, nobody has a runner for it yet) and
   `nebula_dev_e` (up, my dev runner).
4. **Did not verify the engine-down branch of `status` by stopping `cairn-engine`** —
   the engine is a shared resource three sibling workers depend on; stopping it would
   have broken their runs. The `engine: down` path (`fetch` throwing/timing out →
   `up:false` → exit 1) is a direct, simple catch and I'm confident in it, but flagging
   that it wasn't exercised against the real container per the "verify, don't assume"
   standard.
5. **`emit`'s `<body>` is a single positional argument** (must be shell-quoted if it
   contains spaces) rather than "join the rest of argv" — matches the brief's literal
   `<body>` singular in the usage line; flagging in case the intent was "everything
   after `<kind>`."
6. Each verb file duplicates ~10 lines (the `Trace` type, `ACTOR_NAME` resolution, the
   flag parser) rather than sharing a helper module, because the partition grants me
   exactly five verb files plus `index.ts` — no eighth file to hold shared code, and the
   verb-module contract requires each file to be independently `import.meta.main`-
   runnable anyway.

## README quickstart draft (for the coordinator to fold into root `README.md`)

### Quickstart

**1. Configure the environment.**
```
cp .env.example .env
# edit .env: set RIVET__AUTH__ADMIN_TOKEN (openssl rand -hex 24) and match it into
# RIVET_ENDPOINT's password field: http://default:<token>@localhost:6420
```

**2. Bring up the engine.**
```
docker compose up -d
# wait for healthy:
docker inspect cairn-engine --format '{{.State.Health.Status}}'
```
The engine's public port (6420) has no documented top-level health path; hitting `/`
308-redirects to `/ui/` (the web inspector) and that redirect is itself proof the HTTP
server is up — this is what `cairn status` checks, and what the compose healthcheck
verifies internally against `:6421/health`.

**3. Install dependencies and start the registry runner.**
```
bun install
bun run src/registry.ts   # or: bun run start
```
This process is **not** started by `docker compose` — it's a separate, long-lived host
process that registers actor code with the engine as a runner. Nothing is servable
until it's running, and it must be kept running (use `bun --watch src/registry.ts` /
`bun run dev` while iterating).

**4. Point the CLI at the engine.**
- From `bun run` inside this repo: nothing extra — bun auto-loads `.env`.
- From a plain shell, or any process outside this repo's cwd: export the vars by hand
  first (`.env`'s `RIVET_ENDPOINT`, and `RIVET_TOKEN`/`RIVET_NAMESPACE` if you're using
  those instead of the URL-embedded form). Verified working this way from a bare `zsh -c`
  with only `RIVET_ENDPOINT` exported and cwd outside the repo — see the cross-harness
  transcript in `.madewell/work/reports/ws-e-notes.md`.

**5. See a trace flow.**
```
cairn emit my-trajectory build trace "hello cairn"
cairn read my-trajectory
cairn watch my-trajectory &     # leave this running
cairn emit my-trajectory build trace "watch me arrive live"
# the watch process prints the new trace immediately -- it's a push subscription,
# not a polling loop
cairn status                    # engine + runner reachability, non-zero exit if down
```

**Cold-start order that must be respected:** `docker compose up -d` → wait for engine
healthy → `bun install` → `bun run src/registry.ts` (kept running) → CLI calls. Skipping
the registry step is the most common "why is nothing responding" trap — the engine
being healthy only means the HTTP server is up, not that any actor code is being served.
