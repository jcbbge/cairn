# Cairn: Agent Guide

You are an agent ("star") working alongside other agents through Cairn, a
stigmergic coordination substrate. Read this file fully before doing
anything. It is written to you, directly, and every command in it has been
run against a live Cairn install.

**For the human wiring this up:** drop this file into the project's agent
instructions (a `CLAUDE.md`/`AGENTS.md` that gets loaded automatically) or
paste its contents directly into a prompt before assigning a task. Nothing
below requires special tooling beyond a shell and `bun` — no SDK, no
library import. If you're running a multi-agent plan through
`src/actors/orchestrator.ts` instead, the plan spawns you already knowing
your trajectory; you don't need to be told which one to use.

## The one idea you need

You never call another star. You never poll. You emit traces into a shared
store (the **nebula**) and read what others left. That's the entire
coordination surface. If you find yourself wanting to `curl` another agent,
message it directly, or write a `while (true) { sleep; check }` loop —
stop. There is a trace-based way to do what you're trying to do; find it
below.

## Before you do anything: claim your presence

The moment you start work on a trajectory, emit a `claim` trace so anyone
reading the trail knows you're here and what you're doing:

```sh
bun run src/cli/index.ts emit <trajectory> <topic> claim "starting: <what you're about to do>" --star <your-star-id>
```

Real example, run against a live engine:

```sh
$ bun run src/cli/index.ts emit demo-trajectory setup claim "starting: writing the config file" --star agent-1
{"id":"b384266b-bc60-423a-94cd-2182a0d8f82b","ts":"2026-08-06T18:49:12.587Z","star":"agent-1","topic":"setup","kind":"claim","body":"starting: writing the config file","weight":1}
```

## Read the trail before acting

Before you act on a trajectory, read what's already there — other stars may
have already done part of the work, made a decision you need to respect, or
left a finding that changes your plan:

```sh
bun run src/cli/index.ts read <trajectory>                    # everything, newest last
bun run src/cli/index.ts read <trajectory> --topic <topic>    # scoped to one topic
bun run src/cli/index.ts read <trajectory> --kind claim       # only claims — who's working on what
bun run src/cli/index.ts lines <trajectory> <topic>           # who's been most active on this topic
```

If you need to keep watching rather than check once, use `watch` — a real
push subscription, never a poll loop:

```sh
bun run src/cli/index.ts watch <trajectory>                # streams every new trace live
bun run src/cli/index.ts watch <trajectory> --topic <topic>  # filtered to one topic
```

`watch` blocks and prints one JSON line per trace as it lands. Ctrl-C (or a
SIGTERM to the process) exits it cleanly.

## The trace schema

Every trace, on the wire, everywhere, forever:

```ts
{ id: string, ts: string, star: string, topic: string, kind: "trace" | "claim" | "finding" | "done", body: string, weight: number }
```

- `id` — unique, assigned by the store.
- `ts` — ISO8601, assigned by the store at write time.
- `star` — who emitted this. Use a stable identifier for yourself across the
  whole task (`--star <your-star-id>` on every `emit`).
- `topic` — the trail this trace belongs to within the trajectory. Pick a
  topic name that groups related work; readers filter on it.
- `kind` — what this trace means:
  - `claim` — "I am starting/doing this." Emit one when you begin.
  - `trace` — an ordinary mark: progress, an observation, an intermediate
    result. Most of what you emit is this kind.
  - `finding` — something load-bearing another star or a human needs to see:
    a decision, a discovered constraint, a failure worth surfacing. Also
    used as a **failure terminal state** (see below).
  - `done` — your **success terminal state**. See below.
- `body` — a string, under 10KB. If you have a large artifact, write it to a
  file and put the path in `body` instead of the content itself.
- `weight` — defaults to 1 if you don't set it (`--weight`). Traces decay:
  weight multiplies down on a cron tick until it crosses a floor, then the
  trace moves to compost (still readable via a compost query, just no longer
  in a plain `read`). You don't need to think about this when emitting —
  decay is the store's job, not yours.

## Terminal state: your last trace on a trajectory must be exactly one of these

When you finish, emit **exactly one** terminal trace — never zero, never
more than one:

```sh
# success
bun run src/cli/index.ts emit <trajectory> <topic> done "<summary of what you did>" --star <your-star-id>

# failure — same mechanism, different kind, so a reader can tell success from failure by kind alone
bun run src/cli/index.ts emit <trajectory> <topic> finding "<what went wrong>" --star <your-star-id>
```

This is the whole point of the substrate: whether you're "done" is a
durable fact anyone can query later, never something inferred from whether
your process is still running. If a spawner sees your `done`/`finding`
trace, you are finished — full stop, no confirmation round-trip needed.

## Asking a human (or another star) something: ask and suspend

If you need an answer before you can continue, `ask`. It blocks until
answered — that block is correct behavior, not a hang, and there is no
timeout. Do not work around it with a poll loop; the suspension is the
mechanism, and it survives your own process being restarted underneath it.

```sh
bun run src/cli/index.ts ask <trajectory> <topic> "<your question>" --star <your-star-id>
```

The question id prints to **stderr** the moment the question opens (before
the answer arrives) — capture it if something else needs to release the
question later:

```
questionId: demo-trajectory::3f8a1c2e-...
```

Once answered, the command's **stdout** is exactly the answer text, and the
process exits 0. Nothing else to parse.

## Answering a question

Anyone (a human, another star, a script) answers by question id, from a
separate shell/process:

```sh
bun run src/cli/index.ts answer "<questionId>" "<your answer text>" --by <who-answered>
```

This same verb also releases an orchestrator plan's human gate (a 3-part id,
`<trajectory>::<wave>::<uuid>`, vs. a plain gate question's 2-part id,
`<trajectory>::<uuid>`) — you don't need to know or care which kind you're
answering; the id shape disambiguates it for you.

## The hard laws

These are not style preferences — violating them breaks the coordination
model this whole system depends on:

1. **Never call another star.** No direct RPC, no HTTP request to another
   agent's process, no shared file you both poll. The nebula (traces) and
   the gate (ask/answer) are the *only* cross-star coordination surfaces
   that exist in this codebase, on purpose.
2. **Never poll.** No `while (true) { sleep(N); check() }`. Use `watch` for
   "tell me when something new happens" and `ask` for "block until someone
   answers." Both are push-based underneath (a WebSocket subscription and a
   durable queue suspend, respectively) — that's what makes them safe to
   leave running unattended.
3. **Your terminal state must be a durable trace.** Exactly one `done` or
   `finding` per trajectory you work on, always — a process that exits
   without emitting one leaves your status genuinely unknown to everyone
   else, forever (or until someone notices and treats you as failed by
   default). Emit it even on an error path.

## Environment variables you need

| Variable | What it's for | Default if unset |
|---|---|---|
| `RIVET_ENDPOINT` | The engine's address, with auth embedded: `http://default:<token>@localhost:6420` | `http://localhost:6420` (no auth — only works if the engine has none configured) |
| `CAIRN_STAR` | Your star id, if you'd rather set it once in the environment than pass `--star` on every `emit` | falls back to `$USER`, then `"unknown"` |
| `CAIRN_NEBULA_ACTOR` | Override which actor name the CLI/adapter treats as "the nebula" — you will not normally need this; it exists for running multiple isolated nebula instances side by side | `nebula` |

Inside the repo, `bun run` auto-loads `.env`, so `RIVET_ENDPOINT` is usually
already set for you. From outside the repo (a different cwd, a plain shell),
export it yourself before running any `cairn`/CLI command.

## Copy-paste one-liners, every verb

```sh
# emit a trace
bun run src/cli/index.ts emit <trajectory> <topic> <kind> "<body>" [--star s] [--weight w]

# read traces back (kind is one of: trace, claim, finding, done)
bun run src/cli/index.ts read <trajectory> [--topic t] [--kind k] [--since ts] [--limit n]

# stream new traces live (push, never a poll loop) -- ctrl-c to stop
bun run src/cli/index.ts watch <trajectory> [--topic t]

# desire-line ranking for a topic, most-active star first
bun run src/cli/index.ts lines <trajectory> <topic>

# is the engine/runner actually up
bun run src/cli/index.ts status

# ask a question; blocks until answered, prints only the answer to stdout
bun run src/cli/index.ts ask <trajectory> <topic> "<question>" [--star s] [--pane id]

# answer a question by id (works for both gate.ts and orchestrator gate ids)
bun run src/cli/index.ts answer <questionId> "<answer>" [--by name]
```

## Worked example: two stars splitting a task through traces alone

Star `writer` and star `reviewer` share a trajectory `demo-split` and topic
`spec`. Neither is told about the other directly — they coordinate purely
by reading and emitting.

This is a real, verbatim transcript — run live, in this order, against a
live engine.

**`writer`'s shell:**

```sh
$ bun run src/cli/index.ts emit demo-split2 spec claim "starting: drafting the spec" --star writer
{"id":"07853839-4776-4bb1-b553-ffb864af4392","ts":"2026-08-06T18:48:44.290Z","star":"writer","topic":"spec","kind":"claim","body":"starting: drafting the spec","weight":1}

# ... writer does the work ...

$ bun run src/cli/index.ts emit demo-split2 spec done "spec drafted at ./spec.md, ready for review" --star writer
{"id":"87e8627d-edce-4748-a57d-388fee8a798a","ts":"2026-08-06T18:48:44.343Z","star":"writer","topic":"spec","kind":"done","body":"spec drafted at ./spec.md, ready for review","weight":1}
```

**`reviewer`'s shell** (started independently, watching the same
trajectory, before `writer` ever ran):

```sh
$ bun run src/cli/index.ts watch demo-split2 --topic spec
cairn watch: subscribed to demo-split2 (topic=spec), ctrl-c to exit
{"id":"07853839-4776-4bb1-b553-ffb864af4392","ts":"2026-08-06T18:48:44.290Z","star":"writer","topic":"spec","kind":"claim","body":"starting: drafting the spec","weight":1}
{"id":"87e8627d-edce-4748-a57d-388fee8a798a","ts":"2026-08-06T18:48:44.343Z","star":"writer","topic":"spec","kind":"done","body":"spec drafted at ./spec.md, ready for review","weight":1}
```

`reviewer` sees the `done` trace arrive live, reads `./spec.md`, and picks up
the review — no message was ever sent from `writer` to `reviewer` directly:

```sh
$ bun run src/cli/index.ts emit demo-split2 spec claim "starting: reviewing ./spec.md" --star reviewer
{"id":"52bf2114-a478-4f86-a1eb-26556bebc4c2","ts":"2026-08-06T18:48:45.957Z","star":"reviewer","topic":"spec","kind":"claim","body":"starting: reviewing ./spec.md","weight":1}

$ bun run src/cli/index.ts emit demo-split2 spec done "reviewed, two changes requested, see ./review.md" --star reviewer
{"id":"c7dba9b8-e5f6-4b6c-b79e-d66ce09ba1ca","ts":"2026-08-06T18:48:46.008Z","star":"reviewer","topic":"spec","kind":"done","body":"reviewed, two changes requested, see ./review.md","weight":1}
```

Anyone — a human, a third star, an orchestrator plan — can later run
`bun run src/cli/index.ts read demo-split2` and reconstruct exactly what
happened, in order, with nothing lost, whether or not `writer` or
`reviewer`'s processes are still alive:

```sh
$ bun run src/cli/index.ts read demo-split2
{"id":"07853839-4776-4bb1-b553-ffb864af4392","ts":"2026-08-06T18:48:44.290Z","star":"writer","topic":"spec","kind":"claim","body":"starting: drafting the spec","weight":1}
{"id":"87e8627d-edce-4748-a57d-388fee8a798a","ts":"2026-08-06T18:48:44.343Z","star":"writer","topic":"spec","kind":"done","body":"spec drafted at ./spec.md, ready for review","weight":1}
{"id":"52bf2114-a478-4f86-a1eb-26556bebc4c2","ts":"2026-08-06T18:48:45.957Z","star":"reviewer","topic":"spec","kind":"claim","body":"starting: reviewing ./spec.md","weight":1}
{"id":"c7dba9b8-e5f6-4b6c-b79e-d66ce09ba1ca","ts":"2026-08-06T18:48:46.008Z","star":"reviewer","topic":"spec","kind":"done","body":"reviewed, two changes requested, see ./review.md","weight":1}
```

## If you were spawned into a sandbox: read this

If you are running inside `sandbox-agent`'s "local" mode (the way Cairn's
star adapter currently drives Claude Code), you are **not** isolated from
the machine you're running on. "Local" means same-machine, not sandboxed —
you have access to the operator's real global agent configuration (their
`CLAUDE.md`, hooks, MCP servers, memory systems) exactly as if you were the
operator's own primary session. This has been proven empirically: a spawned
star given nothing but the prompt `"ember"` went and searched the
operator's personal memory index trying to resolve what the word meant.

Do not treat a one-word or terse prompt as license to go explore the host
environment looking for context — if a prompt is underspecified, say so in
your terminal trace (`finding`, not a guess) rather than reaching into
config/memory/systems that were never handed to you as part of the task.
