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
bun run src/registry.ts    # or: bun run start   (bun --watch src/registry.ts to iterate)
```
This is **not** started by `docker compose` — it's a separate, long-lived host process
that registers actor code with the engine. Nothing is servable until it's running.
Skipping it is the classic "why is nothing responding" trap: a healthy engine only means
the HTTP server is up, not that any actor code is being served.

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
bun test                       # real engine, no mocks — engine must be up
bun scripts/bench-nebula.ts    # nebula throughput micro-bench
./scripts/restart-proof.sh     # proves actor state survives docker compose restart
```

Engine pinned to `rivetdev/engine:2.3.10` (`rivetkit@2.3.10` matches). Engine data lives
in `./.data/` — `rm -rf` the checkout and the whole installation is gone. The engine
runs with `RIVET__AUTH__ADMIN_TOKEN` set from day one.

Hard laws of this codebase: no star-to-star RPC (coordination is traces only), no
polling loops anywhere (suspension and push, never sleep-loops), no mocks in tests.

## Status

Experimental. Built as a self-hosted proof of the stigmergic coordination pattern on
actors; single node, no production hardening. License: TBD before first public release.
