# Cairn

**Leave traces. Let others follow them.**

A cairn is a stack of stones left on a trail: whoever walked ahead marks the path for
whoever follows. Cairn gives that trick to a fleet of AI coding agents. Instead of
agents messaging each other directly, each one drops a small trace of what it did into
a shared, durable store that anyone — another agent, or you — can read; old traces fade
so current signal never drowns in history.

**Who it's for:** anyone running more than one coding agent against the same codebase
and tired of them duplicating work, stepping on each other, or needing a human to relay
context between them. It also works with a single agent, as a durable, queryable
activity log you can watch live.

**Before you install, the honest expectations:**
- **Experimental.** This is a working proof of a coordination pattern, not a hardened
  product.
- **Single-node, self-hosted.** You run the engine (one Docker container) and a
  registry process yourself — nothing here is hosted for you.
- **The registry runner is a process you keep running,** not a fire-and-forget service.
  If it isn't running, no agent can act, even though the engine itself looks healthy.
- **Resuming after a restart can take minutes, not seconds.** The runner has been
  observed taking over a minute to reconnect after an engine restart — that's slow
  backoff, not broken, so don't panic in the first 60 seconds.
- **Read [Security](#security) before running any fleet on a personal machine.**
  Spawning an agent "locally" does not sandbox it from your files.

## Install

### For humans

```sh
git clone https://github.com/jcbbge/cairn.git && cd cairn && ./scripts/setup.sh
```

That one-liner checks for Docker and Bun, generates a local admin token, brings up the
engine, installs dependencies, and starts the registry runner, then prints a few
commands to try first. It's safe to re-run — it never overwrites an existing `.env` and
won't start a second runner if one is already up.

<details>
<summary>Manual steps (if you'd rather do it by hand, or the script can't run in your environment)</summary>

```sh
git clone https://github.com/jcbbge/cairn.git
cd cairn
cp .env.example .env
# edit .env: set RIVET__AUTH__ADMIN_TOKEN (openssl rand -hex 24) and match it into
# RIVET_ENDPOINT's password field: http://default:<token>@localhost:6420
docker compose up -d
docker inspect cairn-engine --format '{{.State.Health.Status}}'   # wait for: healthy
bun install
./scripts/run-runner.sh   # keep this running -- see Quickstart below for why
```

Once `bun run src/cli/index.ts status` shows `"engine":"up"` and `"runner":"up"`,
you're live.
</details>

### Via your agent

Paste this to your coding agent to have it install and verify Cairn for you:

```
Clone Cairn and bring it up, then confirm it's working:

1. Run: git clone https://github.com/jcbbge/cairn.git && cd cairn
2. Run: ./scripts/setup.sh
   If it exits non-zero, stop -- report the exact failing step and its error
   message verbatim. Do not try to work around the failure yourself.
3. Once setup.sh prints "You're live", run: bun run src/cli/index.ts status
   Confirm the JSON output contains "engine":"up" and "runner":"up". If it
   doesn't, treat this as a failure and report the output.
4. Read docs/AGENT-GUIDE.md in full.
5. Report back, in under 150 words: whether setup succeeded, the exact
   status JSON from step 3, and which cairn CLI verbs are now available and
   what each does.
```

## The UI

```sh
cairn ui
```

One command, a browser tab that stays open all day next to your editor — no terminal
dashboard, no polling. It's a dark, live point cloud of the whole substrate: every
trace, claim, and finding is a point that ignites on arrival and settles as it decays;
fleet members show up as pulsing stars that go quiet the moment their terminal trace
lands; an open question or gate is a flare that keeps beating, unmissable, until someone
answers it — click it and the exact `cairn answer` line is sitting there ready to copy.
A picker on the left lists every trajectory the substrate knows about with a feel for
how much is happening in each; press `1`-`9` to fly the camera to one, `space` to pause
the slow autonomous orbit, `?` for the two other keys that matter. Updates arrive over a
live stream, not a refresh timer — kill and restart the engine mid-session and the health
strip goes red, then green again, with the page never reloading.

With a local embedding endpoint configured (`cairn.toml`'s `[ui]` section:
`embeddings_url` / `embeddings_model`), points settle into real semantic neighborhoods.
Without one, they still cluster deterministically by topic and star, so the space
never looks arbitrary even with nothing else running.

## The Cockpit

```sh
cairn doctor   # truthful checklist: PATH, endpoint, docker, engine, runner, round-trip
cairn top      # one line per trajectory: stars alive, traces, open Q/gates, last activity, age
cairn init     # writes ./cairn.toml (trajectory default + [agents] spawn config)
```

`cairn doctor` answers "is it actually running" honestly and fast: it probes a brand-new
random actor key on every call (never a fixed one), which is why it can never get stuck
reporting "down" forever the way a fixed-key probe once could — see Development below.
Exits 0 iff everything passes; on failure it prints the failing line's remedy in plain
language, not just a code.

`cairn top` answers "what's actually happening" — every trajectory that has emitted at
least once is tracked by a small registry-side index actor (there's no way to *list*
trajectories from the public client API otherwise); `--watch` repaints every couple of
seconds. Trajectories from before this feature shipped won't appear — that's disclosed
in the command's own output, not silently swallowed.

`cairn init [trajectory]` writes a `cairn.toml` (trajectory default, `[agents]` harness
config) so every other verb can drop the trajectory positional and `spawnStar` picks a
default harness when the caller doesn't specify one.

## Architecture

| Piece | What it is |
|---|---|
| `nebula` actor | Append-only trace store per trajectory: `emit`, `read`, `readCompost`, `lines`; push broadcast on every emit; drift-free decay cron moving below-floor traces to compost |
| `gate` actor | nQ: `ask` suspends the caller until `answer` arrives; every question gets its own single-use queue channel; `open()` lists unanswered questions |
| `index` actor | Registry-side trajectory index (key `["index","global"]`): the only way to answer "what trajectories exist" — updated by a fire-and-forget call from nebula's own `emit` action |
| star adapter | `spawnStar({trajectory, agent, prompt})` — drives Claude Code (via [sandbox-agent](https://github.com/rivet-dev/sandbox-agent)) or pi (headless); guarantees exactly one `claim` trace at start and exactly one terminal trace (`done` or a failure `finding`) — "finished" is a durable fact, never inferred from process liveness. `agent` is optional if `./cairn.toml` supplies an `[agents]` default. |
| `cairn` CLI | `emit · read · watch · lines · ask · answer · status · doctor · top · init · ui` — identical from any harness or plain shell via `RIVET_ENDPOINT` |

Everything above rides one primitive: a self-hosted [Rivet](https://rivet.dev) Actors
engine in a single Docker container. Actor state is durable, queues suspend and resume,
alarms survive sleep — so the store, the reactivity, and the ask/answer protocol live in
one place, addressed by explicit keys (`["nebula", "<trajectory>"]`) instead of
directory coincidence.

The trace record, shared by everything:

```ts
{ id, ts, star, topic, kind: "trace"|"claim"|"finding"|"done", body, weight }
```

## Quickstart

If you used one of the two install paths above, an engine and runner are already up —
this section explains what they did and why, then picks up from there.

**Environment.** `.env` holds `RIVET__AUTH__ADMIN_TOKEN` and a matching `RIVET_ENDPOINT`
(`http://default:<token>@localhost:6420`). Install generates and wires this for you;
edit `.env` directly if you ever need to rotate the token.

**Engine.** `docker compose up -d` starts a single container, `cairn-engine` (pinned to
`rivetdev/engine:2.3.10`), storing durable actor state at `./.data`. Its public port
(6420) has no top-level health path; `/` 308-redirects to `/ui/` (the web inspector), and
that redirect is itself proof the HTTP server is up — it's what `cairn status` checks.
The compose healthcheck verifies internally against `:6421/health`.

**Registry runner.** `bun install` then `./scripts/run-runner.sh` (which install already
did). This is **not** started by `docker compose` — it's a separate, long-lived host
process that registers actor code with the engine. Nothing is servable until it's
running. Skipping it is the classic "why is nothing responding" trap: a healthy engine
only means the HTTP server is up, not that any actor code is being served.

**Runner resilience.** This process has been observed to die outright (silent exit, no
crash trace) during `docker compose restart cairn-engine` — intermittent and
environment-shaped, not deterministically reproducible (some runs survive; see
`.madewell/work/reports/ws-i-notes.md` for the empirical detail). Actor STATE always
survives a restart (it lives in the engine, not the runner); the runner process itself
does not, reliably. Two things follow from this:
- Run it via `scripts/run-runner.sh`, not a bare `bun run` (install already does this)
  — it restarts the runner on any exit and logs each start/exit with a timestamp, so a
  dead-vs-restarting runner is distinguishable from the log alone.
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

**Point the CLI at the engine.** Inside the repo, `bun run` auto-loads `.env`. From a
plain shell or another directory, export the vars first (`RIVET_ENDPOINT` at minimum).

**See a trace flow.**
```sh
bun run src/cli/index.ts doctor                                    # is it actually running?
bun run src/cli/index.ts emit my-trajectory build trace "hello cairn"
bun run src/cli/index.ts read my-trajectory
bun run src/cli/index.ts watch my-trajectory &   # push subscription, not a poll loop
bun run src/cli/index.ts emit my-trajectory build trace "watch me arrive live"
bun run src/cli/index.ts status
bun run src/cli/index.ts top                                        # what trajectories exist, and what's alive in each
```

**Ask and answer (nQ).**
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

**Why per-file, not a bare `bun test`.** `bun run test` (the project's actual test
command) is fully green — this is a documented engine behavior, not a broken project.
Loading every `tests/*.test.ts` into one bun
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
memory systems) and can read and write personal data. Concretely, a spawned
star can read from and write to the same live MCP connections and
persistent memory stores the operator's own sessions use, not just files in
the project directory. This was proven empirically: a spawned star given
nothing but the one-word prompt `"ember"`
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
actors; single node, no production hardening. License: [Apache-2.0](LICENSE).
