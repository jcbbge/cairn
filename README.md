# Cairn

**Stigmergic coordination for AI agent fleets, on Rivet Actors.**

A cairn is a stack of stones left on a trail: whoever walked ahead marks the path for
whoever follows. Cairn gives coding-agent fleets the same medium. Agents ("stars") never
call each other — they emit weighted **traces** (pheromones) into a shared, durable store
(the **nebula**) and read what others left. Traces **decay**; stale ones sink into a
queryable **compost** stream instead of shouting forever. Well-walked paths surface as
**desire lines**. When an agent needs a human (or peer) answer, it **asks and suspends**
— resuming in place when the answer lands, surviving restarts, never polling.

Everything rides one primitive: a self-hosted [Rivet](https://rivet.dev) Actors engine in
a single Docker container. Actor state is durable, queues suspend and resume, alarms
survive sleep — so the store, the reactivity, and the ask/answer protocol live in one
place, addressed by explicit keys (`["nebula", "<trajectory>"]`) instead of directory
coincidence.

## Architecture

| Piece | What it is |
|---|---|
| `nebula` actor | Append-only trace store per trajectory: `emit`, `read`, `readCompost`, `lines`; push broadcast on every emit; drift-free decay cron moving below-floor traces to compost |
| `gate` actor | nQ: `ask` suspends the caller until `answer` arrives; every question gets its own single-use queue channel; `open()` lists unanswered questions |
| star adapter | `spawnStar({trajectory, agent, prompt})` — drives Claude Code (via [sandbox-agent](https://github.com/rivet-dev/sandbox-agent)) or pi (headless); guarantees exactly one `claim` trace at start and exactly one terminal trace (`done` or a failure `finding`) — "finished" is a durable fact, never inferred from process liveness |
| `cairn` CLI | `emit · read · watch · lines · ask · answer · status` — identical from any harness or plain shell via `RIVET_ENDPOINT` |

The trace record, shared by everything:

```ts
{ id, ts, star, topic, kind: "trace"|"claim"|"finding"|"done", body, weight }
```

## Quickstart

**1. Configure the environment.**
```sh
cp .env.example .env
# edit .env: set RIVET__AUTH__ADMIN_TOKEN (openssl rand -hex 24) and match it into
# RIVET_ENDPOINT's password field: http://default:<token>@localhost:6420
```

**2. Bring up the engine.**
```sh
docker compose up -d
docker inspect cairn-engine --format '{{.State.Health.Status}}'   # wait for: healthy
```
The engine's public port (6420) has no top-level health path; `/` 308-redirects to
`/ui/` (the web inspector), and that redirect is itself proof the HTTP server is up —
it's what `cairn status` checks. The compose healthcheck verifies internally against
`:6421/health`.

**3. Install dependencies and start the registry runner.**
```sh
bun install
./scripts/run-runner.sh    # supervised: restarts src/registry.ts if it exits
# or, for local iteration without supervision:
bun run src/registry.ts    # or: bun run start   (bun --watch src/registry.ts to iterate)
```
This is **not** started by `docker compose` — it's a separate, long-lived host process
that registers actor code with the engine. Nothing is servable until it's running.
Skipping it is the classic "why is nothing responding" trap: a healthy engine only means
the HTTP server is up, not that any actor code is being served.

**Runner resilience.** This process has been observed to die outright (silent exit, no
crash trace) during `docker compose restart cairn-engine` — intermittent and
environment-shaped, not deterministically reproducible (some runs survive; see
`.madewell/work/reports/ws-i-notes.md` for the empirical detail). Actor STATE always
survives a restart (it lives in the engine, not the runner); the runner process itself
does not, reliably. Two things follow from this:
- Run it via `scripts/run-runner.sh`, not a bare `bun run`, in anything other than local
  iteration — it restarts the runner on any exit and logs each start/exit with a
  timestamp, so a dead-vs-restarting runner is distinguishable from the log alone.
- Even a runner that *does* survive a restart is not instantly useful again: envoy
  reconnection to the engine has been measured taking **over a minute** (up to ~2.5
  minutes observed) of exponential backoff before actors are servable — `cairn status`
  reports `"runner":"down"` / `no_envoys` / `actor_ready_timeout` the whole time. This is
  not a hang; it is the real, if slow, backoff. Don't assume the runner is broken just
  because it isn't serving in the first 60s after an engine restart.
- `src/registry.ts` handles `SIGTERM`/`SIGINT` with a bounded 5s shutdown grace period
  (rivetkit's own signal handling, just with an explicit bound instead of its default —
  which falls back to the engine's actor-stop-threshold or 30 minutes) and logs any
  `uncaughtException`/`unhandledRejection` before exiting, so a crash always leaves a
  trace in its stderr going forward.

**4. Point the CLI at the engine.**
Inside the repo, `bun run` auto-loads `.env`. From a plain shell or another directory,
export the vars first (`RIVET_ENDPOINT` at minimum).

**5. See a trace flow.**
```sh
bun run src/cli/index.ts emit my-trajectory build trace "hello cairn"
bun run src/cli/index.ts read my-trajectory
bun run src/cli/index.ts watch my-trajectory &   # push subscription, not a poll loop
bun run src/cli/index.ts emit my-trajectory build trace "watch me arrive live"
bun run src/cli/index.ts status
```

**6. Ask and answer (nQ).**
```sh
bun run src/cli/index.ts ask my-trajectory release "ship it?" --star me   # suspends
# ...questionId prints to stderr; from any other shell:
bun run src/cli/index.ts answer "<questionId>" "yes" --by you
# the suspended ask resumes and prints: yes
```

**Cold-start order that must be respected:** compose up → engine healthy →
`bun install` → registry runner (kept running) → CLI.

## Development

```sh
bun run test                    # per-file, one bun process each — the CI contract, see below
./scripts/test.sh                # same thing, directly
bun test tests/gate.test.ts      # or run a single file straight through bun's own runner
bun scripts/bench-nebula.ts     # nebula throughput micro-bench
./scripts/restart-proof.sh      # proves actor state survives docker compose restart
```

**Why per-file, not a bare `bun test`.** Loading every `tests/*.test.ts` into one bun
process reliably fails 2-4 late-running tests (confirmed on a freshly wiped engine, with
bun's test concurrency forced to 1, and on an otherwise quiet host — so it isn't
accumulated data, test scheduling, or host load). Root cause, confirmed in the
self-hosted engine's own container logs: its websockets reset under sustained
single-process connection churn (`level=error message="websocket failed" err="WebSocket
protocol error: Connection reset without closing handshake"`) once enough dev registries
have started/stopped and enough actors have woken/slept within one long-lived process.
This is engine-level, not a test bug — `scripts/test.sh` runs each file in its own bun
process (a standard CI sharding model) so no file's connection churn ever accumulates
into another's, and stops on the first failing file. A single-process `bun test` run is
still fine for iterating on one file; just don't expect the full bare invocation to stay
green.

Engine pinned to `rivetdev/engine:2.3.10` (`rivetkit@2.3.10` matches). Engine data lives
in `./.data/` — `rm -rf` the checkout and the whole installation is gone. The engine
runs with `RIVET__AUTH__ADMIN_TOKEN` set from day one.

Hard laws of this codebase: no star-to-star RPC (coordination is traces only), no
polling loops anywhere (suspension and push, never sleep-loops), no mocks in tests.

## Security

**"Local" is not "sandboxed."** Spawning a Claude Code star through
`sandbox-agent`'s local embedded mode does not isolate it from the machine it
runs on — it is a full, unrestricted Claude Code session that inherits the
operator's real global agent configuration (`CLAUDE.md`, hooks, MCP servers,
memory systems) and can read and write personal data. This was proven
empirically: a spawned star given nothing but the one-word prompt `"ember"`
searched the operator's personal memory index trying to resolve what it
meant, and persisted an episode about it into that memory store.

If you run Cairn fleets and don't want a spawned agent touching your
personal environment: run fleets in a devcontainer or VM, or under an
account with no personal agent config to inherit. See `docs/AGENT-GUIDE.md`
and `docs/ONBOARDING.md` for the full detail.

## Documentation

- [`docs/ONBOARDING.md`](docs/ONBOARDING.md) — the human guide: what this is,
  why it exists, who it's for, and a guided first hour with every command
  verified live.
- [`docs/AGENT-GUIDE.md`](docs/AGENT-GUIDE.md) — the agent-facing guide, the
  one that matters most: hand it to a coding agent (drop it into its project
  instructions or paste it into a prompt) and it has everything needed to
  participate correctly.

## Status

Experimental. Built as a self-hosted proof of the stigmergic coordination pattern on
actors; single node, no production hardening. License: TBD before first public release.
