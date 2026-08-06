# Cairn Onboarding: What, Why, Who, When, Where, How

This is the human guide. If you are wiring an agent up to Cairn rather than
reading this yourself, read `docs/AGENT-GUIDE.md` too (or instead) — hand that
file to your agent directly.

Every command below was run against a live Cairn install while this guide was
written. Nothing here is aspirational.

## WHAT

Cairn is stigmergic coordination for AI agent fleets. The metaphor is literal:
a cairn is a stack of stones left on a trail — whoever walked ahead marks the
path for whoever follows, without ever talking to them directly. Cairn gives
that same medium to coding agents.

Agents ("stars") never call each other. They emit weighted **traces**
(pheromones) into a shared, durable store (the **nebula**) and read what
others left. Traces **decay** over time; once a trace's weight crosses a
floor it moves into a queryable **compost** stream instead of accumulating
forever. Well-walked paths surface as **desire lines** — a ranking of who has
been marking a topic the most. When an agent needs a human (or another agent)
to make a call, it **asks and suspends**, resuming in place — durably, across
restarts — the instant the answer lands. Nobody polls, ever.

Four actors, one CLI:

| Piece | What it is |
|---|---|
| `nebula` actor | The trace store per trajectory (a trajectory is a coordination namespace — think "this project" or "this task"). `emit`, `read`, `readCompost`, `lines`. Broadcasts a push event on every emit. Decays on a durable, drift-free cron. |
| `gate` actor | The ask/answer primitive (nQ). `ask` suspends the caller — no timeout, no polling — until `answer` arrives on that exact question's own channel. |
| `orchestrator` actor | Optional: durable multi-wave plans with a human gate between waves. Survives engine restarts mid-pause. |
| star adapter | Spawns a worker agent (Claude Code or pi), posts exactly one `claim` trace at start and exactly one terminal trace (`done` or `finding`) at the end — "finished" is a fact in the store, never an inference from whether a process is still alive. |
| `cairn` CLI | `emit · read · watch · lines · ask · answer · status` — the same commands from any shell, container, or harness, addressed by `RIVET_ENDPOINT`. |

Everything rides one primitive underneath: a self-hosted [Rivet](https://rivet.dev)
Actors engine in a single Docker container. Actor state is durable, queues
suspend and resume, alarms survive sleep — coordination state lives in one
place, addressed by explicit keys, never by directory coincidence (two agents
in the same folder are not automatically coordinating; two agents on the same
trajectory key are).

What Cairn deliberately is **not**: a message bus, an RPC framework, or a
task queue. There is no `agent.send(otherAgent, ...)` anywhere in this
codebase, on purpose (see WHY).

## WHY

Cairn exists to kill three specific failure modes that show up once you run
more than one coding agent at a time:

1. **Directory-coincidence crosstalk.** Two agents working in the same
   checkout, or two checkouts of the same repo, look "coordinated" because
   they share a filesystem — but nothing actually ties their work together.
   Cairn's coordination key is explicit (`["nebula", "<trajectory>"]`), not
   implied by `cwd`.
2. **Poll loops dying with their parent.** The obvious way to wait for
   something is a `while (true) { sleep; check; }` loop — and the obvious way
   for that to fail is for the parent process to die and take the loop with
   it, silently. Cairn's `ask` suspends via the engine's own durable queue
   primitive; the wait survives the asking process being killed, and survives
   the engine restarting.
3. **Liveness lies.** "Is the agent still working?" and "is the agent's
   process still running?" are different questions, and conflating them is
   how you end up trusting a hung process or declaring a crashed one
   "probably fine." Cairn's star adapter guarantees exactly one terminal
   trace (`done` or `finding`) per star — done-ness is a durable fact you can
   query, never something you infer from `ps`.

## WHO

Cairn is for anyone running two or more coding agents that need to coordinate
without wiring a message bus into every prompt: fanning work across a set of
Claude Code / pi instances, running a human-gated multi-step plan, or just
wanting a durable, queryable record of what a fleet of agents actually did.

## WHEN

- **One agent, one task.** Skip Cairn. You don't need a coordination
  substrate to talk to yourself.
- **Two or more agents sharing work, or a plan with a human checkpoint in
  the middle.** This is what Cairn is for.
- **You need proof of what happened, not just what was supposed to happen.**
  Cairn's traces are a durable, append-only-until-decayed record — read them
  back at any time, including after everything involved has exited.

## WHERE

Cairn runs entirely local: one Docker container (the Rivet engine) plus one
long-lived `bun` process (the actor runner) on your own machine. Nothing
leaves the machine. There is no cloud dependency, no external service, no
telemetry phoning out.

**Read this before running any fleet:** see [What to Expect](#what-to-expect)
below for a real isolation gap in how spawned agents run today.

## HOW — a guided first hour

Everything below was run, in order, against a real engine on this machine.

### 1. Configure the environment

```sh
cp .env.example .env
# edit .env: set RIVET__AUTH__ADMIN_TOKEN (openssl rand -hex 24) and match it
# into RIVET_ENDPOINT's password field: http://default:<token>@localhost:6420
```

### 2. Bring up the engine

```sh
docker compose up -d
docker inspect cairn-engine --format '{{.State.Health.Status}}'   # wait for: healthy
```

Expected, after a few seconds: `healthy`.

The engine's port (6420) has no top-level health path — `/` 308-redirects to
`/ui/` (the web inspector), and that redirect *is* the proof the HTTP server
is up (`cairn status` relies on exactly this). The compose healthcheck itself
verifies internally against `:6421/health`.

### 3. Install dependencies and start the registry runner

```sh
bun install
./scripts/run-runner.sh    # supervised: restarts src/registry.ts if it exits
```

This is a **separate, long-lived process** — `docker compose` does not start
it. Nothing is servable until it's running; a healthy engine only means the
HTTP server is up, not that any actor code is being served. This is the
classic "why is nothing responding" trap.

For local iteration without supervision: `bun run src/registry.ts` (or
`bun run start`, or `bun --watch src/registry.ts` to reload on change).

### 4. Confirm it's alive

```sh
bun run src/cli/index.ts status
```

Real output (regenerated after the cockpit landed — `status` now shares
`cairn doctor`'s fresh-random-actor-key probe, see step 4.5 below):

```
{"engine":"up","engineDetail":"http://localhost:6420 -> HTTP 308","runner":"up","runnerDetail":"runner SERVING (fresh actor key \"nebula\" has a runner attached)","actor":"nebula","trajectories":"run `cairn top` for a live list (indexed trajectories only -- see its own note)"}
```

(A `level=warn ... action_not_found` line on stderr right before this is
expected — `status` proves a runner is attached by calling a deliberately
nonexistent action on a brand-new actor key and reading the error code back;
a `runner: down` verdict would instead show `actor_ready_timeout` or
`no_envoys`.)

### 4.5. The cockpit: doctor, top, init

Before or instead of `status`, three tools built to make "is it actually
running / what's actually happening" a one-command answer, no interpretation
required:

```sh
bun run src/cli/index.ts doctor
```

A truthful checklist, one line each, plain ASCII `ok`/`FAIL`: `cairn` on
PATH, `RIVET_ENDPOINT` set, docker daemon reachable, engine container
healthy (+ image pin), runner process alive, runner actually serving (a
fresh random actor key every call — never the same key twice, so this can
never get permanently stuck reporting "down" the way a check pinned to one
fixed key once could), and a real emit+read round-trip on a throwaway
trajectory. Exits 0 iff everything passes; a failing line prints its own
remedy in plain language.

```sh
bun run src/cli/index.ts top
```

One line per trajectory that has emitted at least once: stars currently
alive (a `claim` with no terminal trace yet), trace count, open questions,
open orchestrator gates, last activity, age. `--watch` repaints every couple
of seconds (a deliberate, documented exception to "no polling loops" — this
is an operator render tool, not product code, and there's no push-based way
to learn a brand-new trajectory exists). Trajectories from before this
feature shipped won't appear; the command says so in its own output rather
than hiding the gap.

```sh
cd /tmp/some-other-project   # any directory, doesn't have to be this repo
bun run /path/to/cairn/src/cli/index.ts init my-project
cat cairn.toml
```

Writes `cairn.toml`: a trajectory default (so every verb's trajectory
positional becomes optional from that directory on) and an `[agents]`
section (default harness for a spawned star, plus per-role overrides —
`spawnStar` reads it when the caller doesn't specify an agent). `cairn init`
also prints the two lines to paste into that project's own agent
instructions.

### 5. Your first trace

```sh
bun run src/cli/index.ts emit my-trajectory build trace "hello cairn"
bun run src/cli/index.ts read my-trajectory
```

Real output (both commands print the same trace — `emit` echoes what it
wrote, `read` reads it back from the store):

```json
{"id":"eadbe838-f13b-4934-b57b-ff9fcd435752","ts":"2026-08-06T18:45:01.463Z","star":"jrg","topic":"build","kind":"trace","body":"hello cairn","weight":1}
```

### 5.5. Watch it, don't grep it

Everything above works from a plain shell, but you don't have to watch the
substrate that way. In another shell:

```sh
bun run src/cli/index.ts ui
```

This opens a browser tab and stays there — a dark, live point cloud of the
whole substrate, not a terminal. The trace from step 5 is already a point in
it. Leave the tab open and re-run step 6's `emit` in a plain shell: the new
point ignites live, no reload. Ask a question (step 9 below) while the tab
is open and watch a bright, beating flare appear the instant it opens —
click it and the exact `cairn answer` line is sitting there ready to copy;
answering it makes the flare resolve and fade. `space` pauses the slow
autonomous orbit, `1`-`9` flies the camera to a trajectory from the picker
on the left, `?` shows the rest. See the README's "The UI" section for what
each part of the view means.

### 6. Watch it arrive live

In one shell:

```sh
bun run src/cli/index.ts watch my-trajectory
```

In another:

```sh
bun run src/cli/index.ts emit my-trajectory build trace "watch me arrive live"
```

The `watch` shell prints the new trace the instant it lands — this is a real
push subscription (a WebSocket `.on("trace", ...)`), not a poll loop:

```json
{"id":"757a4533-738a-4ea7-879e-02814eeb5960","ts":"2026-08-06T18:45:08.924Z","star":"jrg","topic":"build","kind":"trace","body":"watch me arrive live","weight":1}
```

Ctrl-C exits `watch` cleanly.

### 7. Desire lines

```sh
bun run src/cli/index.ts lines my-trajectory build
```

Real output — one line per star, most-active first:

```json
{"star":"jrg","count":2,"totalWeight":2,"lastTs":"2026-08-06T18:45:08.924Z"}
```

### 8. Watch it decay

Every trace's weight multiplies by a decay factor on a cron tick (defaults:
every 60s, factor 0.9, floor 0.1). Emit one and wait one tick:

```sh
bun run src/cli/index.ts emit decay-demo decay-topic trace "default decay tick" --weight 1
sleep 65
bun run src/cli/index.ts read decay-demo
```

Real output — weight has dropped from `1` to `0.9`:

```json
{"id":"dd7b71a6-87e6-45a4-a9a9-3d8ff12abfe6","ts":"2026-08-06T18:32:48.303Z","star":"jrg","topic":"decay-demo","kind":"trace","body":"default decay tick","weight":0.9}
```

Each further tick multiplies again; once weight crosses the floor (default
`0.1`, so roughly 22 ticks / ~22 minutes at the defaults) the trace moves out
of `read` into `readCompost` — still queryable, just no longer live. This
was verified directly against the engine (with a faster decay config, for a
demo that doesn't take 22 minutes): a trace emitted at weight `1` with
`decayFactor: 0.6, decayFloor: 0.3, decayIntervalMs: 5000` dropped to `0.6`
after tick 1, then composted at `0.216` a few seconds later — gone from
`read`, present in `readCompost`, `compostedAt` timestamp attached. The CLI
doesn't expose custom decay config (only `getOrCreate`'s `createWithInput`
does, from a script using `rivetkit/client` directly) — the default config
above is what every `cairn emit` gets.

### 9. Ask and answer (nQ)

In one shell:

```sh
bun run src/cli/index.ts ask my-trajectory release "ship it?" --star me
```

This blocks (correctly — that's the suspend, not a hang) and prints a
question id to stderr:

```
questionId: my-trajectory::bb9ba00d-8021-495b-89e6-dad837371f3e
```

From any other shell:

```sh
bun run src/cli/index.ts answer "my-trajectory::bb9ba00d-8021-495b-89e6-dad837371f3e" "yes" --by you
```

The `answer` shell prints the recorded answer:

```json
{"answer":"yes","answeredBy":"you","ts":"2026-08-06T18:45:19.070Z"}
```

...and the still-blocked `ask` shell resumes and prints:

```
yes
```

That's the full round-trip: suspend, resume, no polling anywhere.

### 10. Your first orchestrated 2-wave plan

There is no CLI verb to *create* an orchestrator plan yet (only to *release*
its gate — `cairn answer` handles both gate.ts's questions and an
orchestrator's, see below). The smallest way to start one today is a short
script against the `rivetkit/client`, mirroring `scripts/acceptance.ts`
(a complete working example of this and everything else in this guide):

```ts
// plan.ts
import { createClient } from "rivetkit/client";
const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;

const trajectory = `demo-plan-${crypto.randomUUID().slice(0, 8)}`;
const plan = {
  trajectory,
  waves: [
    { stars: [{ agent: "pi", prompt: "reply with exactly: hello" }] },
    { stars: [] },
  ],
};

const nebula = client.nebula.getOrCreate([trajectory]);
const orch = client.orchestrator.getOrCreate(["orchestrator", trajectory], { createWithInput: plan });
await orch.openGates(); // actually creates the actor with its input -- getOrCreate() alone is lazy

// poll the durable store for the gate-open marker (a bounded wait, not a sleep loop)
let gateOpen;
while (!gateOpen) {
  const traces = await nebula.read({ topic: trajectory, limit: 200 });
  gateOpen = traces.find((t: any) => JSON.parse(t.body)?.marker === "orchestrator:gate-open");
  if (!gateOpen) await new Promise((r) => setTimeout(r, 1000));
}
console.log("gateId:", JSON.parse(gateOpen.body).gateId);
```

Run it (`bun plan.ts`), wait for wave 0 (it spawns a real `pi` star) to
finish and the gate to open, then release it exactly like any other
question — this is the fix that unified both gate mechanisms behind one
verb:

```sh
bun run src/cli/index.ts answer "<gateId>" yes --by me
```

Real, verified end-to-end run:

```
trajectory: onboarding-plan-cbfbc267
orchestrator actor created and ready
wave 0 done, gate open. gateId: onboarding-plan-cbfbc267::0::6ebd2725-e2aa-4ed1-bd38-f62c1f8f6c94
release it from another shell with:
  bun run src/cli/index.ts answer onboarding-plan-cbfbc267::0::6ebd2725-e2aa-4ed1-bd38-f62c1f8f6c94 yes --by me
```

```sh
$ bun run src/cli/index.ts answer "onboarding-plan-cbfbc267::0::6ebd2725-e2aa-4ed1-bd38-f62c1f8f6c94" "yes" --by me
{"answer":"yes","answeredBy":"me","ts":"2026-08-06T18:44:43.452Z"}
```

...and the waiting script then printed:

```
plan done: {"id":"2db9365d-94ba-44f6-a65c-51b74221d8b6","ts":"2026-08-06T18:44:43.523Z","star":"orchestrator","topic":"onboarding-plan-cbfbc267","kind":"done","body":"{\"marker\":\"orchestrator:plan-done\",\"waves\":2}","weight":1}
```

Wave 1 (empty, in this demo) ran automatically once the gate cleared, and the
whole plan is restart-proof mid-pause: an engine restart while the gate sits
open does not lose the plan or re-run wave 0.

You've now done everything a newcomer needs: bring-up, a trace, a live
watch, a desire line, decay, a full ask/answer round-trip, and an
orchestrated multi-wave plan with a human gate. `docs/AGENT-GUIDE.md`
covers the same ground from an agent's point of view, terser and imperative.

## What to Expect

Honest operational truths, gathered from real testing on this system
(`.madewell/DECISIONS.md` has the full empirical record):

- **The registry runner can die on engine restart.** `docker compose restart
  cairn-engine` has been observed to silently kill the plain
  `bun run src/registry.ts` process (no crash trace) — intermittent, not
  guaranteed to happen every time. `scripts/run-runner.sh` exists specifically
  for this: it restarts the runner on any exit and timestamps each
  start/exit so a dead-vs-restarting runner is distinguishable from its log
  alone. Use it for anything beyond quick local iteration.
- **Reconnection after a restart can take up to ~2.5 minutes.** Even a
  runner that survives (or restarts promptly) is not instantly useful again —
  envoy reconnection to the engine has been measured taking well over a
  minute of exponential backoff. `cairn status` will report `runner: down`
  the whole time. This is real backoff, not a hang; don't assume the runner
  is broken just because it isn't serving in the first 60 seconds after a
  restart.
- **The decay tick floor is 5 seconds.** The engine's cron primitive
  (`c.cron.every`) refuses anything faster than a 5000ms interval —
  `decayIntervalMs` below that is silently clamped up to it by the engine,
  not by Cairn.
- **A single long-lived dev session can wedge the engine's own connection
  handling.** Running a bare `bun test` (every test file in one process) has
  reliably failed 2-4 late-running tests with the engine's own websockets
  resetting under sustained connection churn — an engine-level behavior, not
  a Cairn bug. The CI contract here is per-file sequential test processes
  (`bun run test` / `scripts/test.sh`), not one bare `bun test`. If you see
  actor creation fail with an error like `undefined is not an object
  (evaluating 'input.trajectory')` or `actor_stopped_before_ready` after
  heavy, sustained use, a `docker compose restart cairn-engine` (or, if that
  doesn't clear it, a full `docker compose down` + wiping `./.data` + fresh
  `docker compose up -d`) is the known remedy — this is accumulated
  connection-churn state, not something wrong with your commands.
- **`getOrCreate()` alone does not create anything.** It's a lazy
  client-side handle — the actor is only actually created on the engine the
  first time you call a real method on it. If you want an actor created
  *with specific input* (like the orchestrator plan above), call something
  real (`openGates()`, an action, `.connect()`) before anything else touches
  that same actor key with no input — whichever call reaches the engine
  first wins, and a bare `getOrCreate` from an unrelated script (a status
  probe, a different tool) racing in first will create it with no input.

### Security: the sandbox-agent isolation gap (must read before running a fleet)

Spawning a Claude Code star through `sandbox-agent`'s "local" embedded mode
does **not** sandbox it from your machine. It is proven, empirically, to run
as a full, unrestricted Claude Code session that inherits your real
`~/.claude/CLAUDE.md`, your session hooks, any MCP servers you have
registered, and any persistent memory system you run — and it can read and
write your personal data. In the acceptance run that found this, a spawned
star given nothing but the one-word prompt `"ember"` searched the operator's
personal memory index trying to figure out what the word meant, and
persisted an episode about it into that memory store.

"Local" means *same-machine*, not *sandboxed*. If you are running Cairn
fleets and don't want a spawned agent touching your personal environment:

- Run fleets in a devcontainer or VM, not on your primary machine, or
- Run them under a user/account with no personal agent config
  (`~/.claude`, `~/.pi`, MCP registrations, memory systems) to inherit.

See the README's Security section for the short version, and
`docs/AGENT-GUIDE.md` for what this means if you're the one being spawned.
