# UNIFICATION — lifecycle in the substrate

Status: DESIGN (WS-N, 2026-08-06). No code. One proposal, not a menu; every claim about
existing behavior cites a file. Designed against WS-M's concurrent primitives as given:
`cairn doctor` / `cairn top` / `cairn init`, `cairn.toml` with an `[agents]` section
loaded by `src/config.ts`, and a global trajectory index actor
(`.madewell/work/packages/ws-m-cockpit.md`).

---

## 1. The thesis

Today the operator runs work through four disconnected systems: Made Well lifecycle
state in JSON files, Tower as a message bus, Herdr as the spawn substrate, and Cairn as
the trace substrate. Cairn shipped as the fourth component when it was supposed to be
the replacement for the first two (DECISIONS.md, 2026-08-06 REFRAME row).

The unification claim, precisely: **a Cairn trajectory becomes the unit of work.** It
carries its lifecycle phase as durable substrate state, its queues as substrate data with
frontier semantics, its brief as an attached artifact, its fleet as stars, its questions
as gates, and its completion as a terminal trace plus a permanent land record. One system
then answers "what is the work, where is it, who is on it, what is blocked" for X
projects at once — through `cairn top`.

Everything below is additive: two new actor kinds, CLI verbs, index fields. The
nebula/gate/star/orchestrator layer is not modified; if the lifecycle layer turns out to
be a mistake, it is removable without touching the substrate that passed acceptance 7/7
(DECISIONS.md, ACCEPTANCE PASSED row).

---

## 2. The model

### 2.1 Where lifecycle state lives: actor state, never decaying traces

**Decision: stage and phase pointers, queues, and land records live in dedicated actor
state. Lifecycle *transitions* additionally emit ordinary traces into the nebula as
ambient signal. The authority never decays; the signal always does.**

The dismissed alternative — a `lifecycle` trace kind in the nebula — fails on decay
semantics, and the failure is structural, not tunable. The decay tick multiplies the
weight of *every* trace with no kind exemption: `UPDATE traces SET weight = weight * ?`
(`src/actors/nebula.ts:230`), then composts everything below the floor. A phase pointer
stored as a trace either decays out of a plain `read` within ~22 minutes at defaults
(`docs/ONBOARDING.md` section 8) or forces kind-exempt decay into the store, breaking
the one property that makes the nebula trustworthy: it is dumb, uniform, and fading by
design. Worse, "current phase" as latest-trace-wins is a scan plus a write race; actor
state is the engine's native durable pointer.

This split is already how the built substrate behaves: the gate keeps open questions in
actor state, not traces (`src/actors/gate.ts:43-46`); the orchestrator keeps gate records
in state (`src/actors/orchestrator.ts:65-71`) while dropping marker traces into the
nebula for observers (`src/actors/orchestrator.ts:349-354`). The design generalizes an
existing pattern; it invents nothing.

One honest consequence worth naming: today even `done` traces decay to compost, so
"done is a durable fact" currently means durable-in-compost (`src/actors/nebula.ts:190`).
Fine for ambient history, wrong for lifecycle truth — the land record (2.4) makes
completion first-class and permanent without touching decay.

### 2.2 Two queues, two actors — the two-store law survives as two actor kinds

Made Well's state law: outer store and inner store, never one, because cardinality,
write-contention, and lifetime differ (`.madewell/LIFECYCLE.md`, "State — two stores").
That law maps directly:

| Made Well | Cairn | Key | Lifetime |
|---|---|---|---|
| `madewell.json` (outer: Discovery queue + stage) | **`project` actor** | `["project", <name>]` | permanent |
| `.madewell/cycles/<id>.json` (inner: Imagine queue + phase) | **`trajectory` actor** | `["trajectory", <trajectory>]` | permanent record; *working state* drains |
| `status.jsonl` (event log) | transition traces in the nebula + the actors' own durable state | — | traces decay to compost; actor state persists |

**`project` actor state:** project name; outer `stage` pointer
(discovery/commit/build/land); the backlog — items `{id, item, scope, dependsOn[],
status}` exactly as `madewell.json` shapes them today (`.madewell/AGENTS.md:369-390`);
the active map (item id → trajectory name); an append-only decisions table (section 2.5).

**`trajectory` actor state:** parent project + item id; inner `phase` pointer
(imagine/plan/make/verify); the inner queue — items `{id, item, dependsOn[], status}`
(`.madewell/AGENTS.md:393-409`); the brief pointer (section 2.3); the land record once
landed (section 2.4).

`stage` and `phase` stay two pointers at two scales, never collapsed into one field —
that rule is load-bearing in Made Well (`.madewell/AGENTS.md:411-412`) and survives
verbatim.

**Frontier semantics** transfer unchanged from `.madewell/AGENTS.md:426-433`: frontier =
all pending items whose every `dependsOn` id is done; dispatch the whole frontier
concurrently; recompute after each completion; empty frontier with pending items = blocked,
and the actor can report exactly which items wait on which. Frontier computation is a
pure read action on the actor — no polling anywhere; completions arrive as actions
(`cairn item done`, section 3.2), and interested parties hear about them through the
actor's own broadcast events, the same push mechanism the nebula already uses on every
emit (`src/actors/nebula.ts:175`).

**Every transition also emits a nebula trace** on the trajectory (marker-body convention,
e.g. `{"marker":"lifecycle:phase","from":"plan","to":"make","by":"jrg"}`), exactly how
the orchestrator narrates itself today (`src/actors/orchestrator.ts:198-202`). So `cairn
watch` shows lifecycle motion live, desire lines accumulate on lifecycle activity, and
the traces fade like all ambient signal should — because the actor holds the truth.

Dismissed alternative: folding lifecycle into WS-M's index actor. The index is global
legibility; lifecycle is per-unit authority with real write traffic — one global actor
serializing every queue update across X projects is a contention funnel and a
blast-radius mistake. The index stays a cheap denormalized mirror: trajectory actors
update it on transition, exactly as nebula/gate/orchestrator already update it on
activity in WS-M's design (`ws-m-cockpit.md`, task 2).

Hard-law compliance: no polling (push events + suspension only); no star-to-star RPC —
the trajectory actor calling the index or nebula is substrate-internal infrastructure,
which is explicitly not star RPC (`ws-m-cockpit.md:25-30`: "the no-RPC law binds STARS,
not the substrate's own actors"); done-is-a-trace is strengthened, not replaced
(section 2.4). The hard laws themselves: `README.md:197-199`.

### 2.3 The brief: a file, with the substrate holding the pointer

**Decision: briefs stay markdown files in the repo (`.cairn/briefs/<trajectory>/<item>.md`);
the trajectory actor stores the path; the worker's claim trace carries it.**

The trace schema already legislates this: `body` under 10KB, "large artifacts go to files
... with the trace carrying the path" (`src/schema.ts:21`). A brief is a reviewed,
diffable, human-authored artifact — git is its right home. Dismissed: brief-in-trace-body
— briefs routinely exceed 10KB, and they get edited during Plan, which an append-only
trace stream represents badly.

Made Well deletes briefs at Land (`.madewell/AGENTS.md:283`). Kept: at land, the brief
file is deleted; the land record retains its summary. The repo stays truth for artifacts;
the substrate stays truth for state.

### 2.4 Land: a terminal transition, a terminal trace, and a permanent record

Land keeps both Made Well faces (`.madewell/AGENTS.md:153-158` — ship outward, reflect
inward), expressed in substrate terms:

1. **Guard.** `land` is an action on the trajectory actor; it refuses while the frontier
   has pending items, unless forced with a reason (which is itself recorded).
2. **Record (permanent).** The actor stores `{shipped, learned, tax, propagated,
   landedBy, ts}` — the reflection fields, first-class, queryable forever. This replaces
   `tax.jsonl` and the LEARNED/PROPAGATED prose of the `land` skill.
3. **Trace (ambient).** One terminal `done` trace with a `lifecycle:land` marker body —
   done-is-a-trace holds; watchers see completion the way they see a star finish today.
4. **Compost is the cleanup.** Made Well deletes the cycle store at Land; Cairn deletes
   nothing — working traces simply decay to compost on the existing cron
   (`src/actors/nebula.ts:227-238`). Retained deliberately: the land record, the
   decisions (2.5), the compost stream itself. Fading: everything only ever ambient.
   The decay mechanic turns out to BE the lifecycle's collapse-forward rule
   ("madewell.json gets shorter as work gets done", `.madewell/AGENTS.md:423`) — the
   single strongest sign this unification is natural rather than bolted on.

### 2.5 Decisions and product identity

**Decisions: an append-only table in the `project` actor** (`decide` appends
`{ts, decision, reason, by}`; `decisions` reads; nothing ever deletes). Dismissed:
decisions as traces on a reserved topic — decay composts them, and canonical memory that
silently migrates between two query surfaces (`read` vs `readCompost`) at a
weight-threshold moment is a lie waiting to be believed. Decisions are exactly the
non-decaying, low-volume, append-only shape actor-held SQLite is for
(`src/actors/nebula.ts:100-134` runs such tables already).

**Product identity (PRODUCT.md): stays a file in the repo.** It is prose about a human,
maintained by agents, reviewed in diffs — git-native; the project actor stores its path
plus a one-line summary field for `cairn top`. Dismissed: identity-in-substrate — nobody
needs 200 lines of narrative inside an actor, and moving it there costs the diff/review
loop that keeps identity honest.

---

## 3. The operator surface

### 3.1 `cairn top`, when trajectories carry lifecycle

WS-M's `top` shows: name, stars alive, traces, open questions, last activity, age
(`ws-m-cockpit.md`, task 2). Unification adds three columns and one grouping:

```
PROJECT   TRAJECTORY        PHASE    FRONTIER  BLOCKED-ON       STARS  GATES  LAST
cairn     d017-unify-cli    make     2/5       -                2      0      12s
cairn     d018-export       plan     0/3       i001,i002        0      1      4m
arc       galley-sync       verify   1/1       -                1      0      40s
```

PHASE from the trajectory actor via the index; FRONTIER as dispatchable/pending;
BLOCKED-ON names the items an empty frontier waits on (the actor computes this,
section 2.2). Projects group their trajectories; a `--project` filter scopes the view.
This is the "one system answers it for X projects at once" screen.

### 3.2 New verbs and exact signatures

Minimum viable set (phase 1, section 4.3) marked with an asterisk.

```
cairn add <project> "<item>" [--scope s] [--depends <id> ...]        # Discovery intake
cairn backlog <project>                                              # outer queue, frontier-annotated
cairn commit <project> <itemId> [--as <trajectory>]                * # the gate: mints the trajectory actor,
                                                                     #   phase=imagine, moves item to active
cairn plan <trajectory> add "<item>" [--depends <id> ...]          * # seed the inner queue
cairn plan <trajectory>                                              # list inner queue + frontier
cairn phase <trajectory> <imagine|plan|make|verify> [--by who]     * # move the pointer; emits transition trace
cairn brief <trajectory> <itemId> [<path>]                         * # attach (with path) or print (without)
cairn item <trajectory> <itemId> <done|blocked|pending> [--note n] * # worker-facing status; recomputes frontier
cairn frontier <trajectory>                                          # dispatchable items, JSON
cairn run <trajectory> [--gate phase|item|none]                      # dispatch the frontier (section 3.4)
cairn land <trajectory> --learned "..." [--tax "..."] [--ship "..."] * # guard, record, terminal trace (2.4)
cairn decide <project> "<decision> | <reason>"                       # append-only memory
cairn decisions <project>                                            # read it back
```

Two deliberate absences. No per-phase verbs (`cairn imagine`, `cairn make`) — phases are
one pointer with one verb, or the CLI hard-codes phase names beyond the enum (5.1). No
`cairn project init` — the project actor is created lazily on first `cairn add`,
matching `getOrCreate` semantics throughout (`docs/ONBOARDING.md`, "What to Expect").

`cairn run` closes the gap three separate workers flagged: there is still no CLI verb
that *creates* an orchestrator plan (WS-J finding, WS-K publish blocker, WS-L stranger
test — Tower board, topic cairn, 2026-08-06).

### 3.3 The agent-facing contract (additions to `docs/AGENT-GUIDE.md`)

A worker spawned against a lifecycle-carrying trajectory learns its work in one move: its
spawn prompt names `<trajectory>` and `<itemId>`, and `cairn brief <trajectory> <itemId>`
prints the brief. First act stays the claim trace, exactly as the guide already commands
(`docs/AGENT-GUIDE.md`, "claim your presence").

New worker obligations, in the guide's own imperative register:

- Report item completion with `cairn item <trajectory> <itemId> done --note "<summary>"`
  *and* keep the terminal-trace law — item status feeds the frontier; the `done` trace
  remains the durable per-star fact.
- **Never call `cairn phase`, `cairn commit`, or `cairn land`.** Lifecycle transitions
  belong to the orchestrator and the human — the Isolation Mandate
  (`.madewell/AGENTS.md`, "Orchestration and Isolation") as verb discipline. Honesty:
  the substrate has one all-or-nothing admin token (`README.md:107-109`), so a
  misbehaving worker *can* call `cairn land`; nothing but its prompt stops it. Per-verb
  authorization is future work, listed as a risk (5.4), not silently assumed.

### 3.4 "How do I configure the agents that get spawned" — end to end

1. **Declare** in `cairn.toml` (WS-M's file, extended with one subsection):

   ```toml
   [agents]
   default = "pi"
   reviewer = "claude-code"

   [agents.phases]
   imagine = "claude-code"     # left-half work gets the stronger harness
   make    = "pi"
   verify  = "claude-code"
   ```

2. **Load**: `src/config.ts` (WS-M) walks up from cwd and parses it — host-side, never
   engine-side. Actors never read config files; the engine has no filesystem view of the
   project, and baking host config into durable actor state would make it stale the
   moment the file changes.
3. **Resolve at dispatch**: `cairn run` (or any script calling the orchestrator) resolves
   each frontier item to a harness: item-level `agent` override, else `[agents.phases]`
   by current phase, else role match, else `[agents].default`. The *resolved* plan —
   concrete `agent` per star, the shape `OrchestratorInput.waves[].stars[].agent` already
   is (`src/actors/orchestrator.ts:24-43`) — goes to the actor.
4. **Spawn**: `spawnStar` honors the caller's `agent`, falling back to the toml default
   only when unspecified (WS-M's config-read seam, `ws-m-cockpit.md`, task 3).
5. **Audit**: the star's claim trace body records which harness ran and why
   (`{"agent":"pi","resolvedBy":"phases.make"}`), so `cairn read --kind claim` answers
   "what actually got spawned" after the fact.

So: the file answers "how do I configure it," the dispatcher is the single reader, the
actor stores only resolved facts, and the trace stream carries the audit.

---

## 4. The migration path

### 4.1 Tower — what it still does that this cannot (honestly)

Tower's board migrates cleanly: its entry types (claim/finding/note) are the trace kinds
claim/finding/trace almost name-for-name; a board post is an emit on a project trajectory
topic. Deliverable *content* becomes files plus a `finding` trace carrying the path.
The token odometer maps onto the existing telemetry actor.

What does not migrate: **the verbatim-relay guarantee.** Tower's `send_to_user` blocks an
orchestrator's turn-end until the message is relayed verbatim and acked — a guarantee
that lives *inside the harness* (an MCP server in the session's tool loop). Cairn is
out-of-process by design; it can store the deliverable, ring the Herdr doorbell
(`src/herdr/doorbell.ts`), and show it in `cairn top` — but it cannot hold a harness's
turn hostage. Until a thin harness-side Cairn MCP shim exists (phase 4, optional), Tower
keeps the relay/ack job. Plainly: unification shrinks Tower to that one job; it does not
delete Tower on day one.

### 4.2 Made Well — what it retains

The **doctrine** survives whole: the lifecycle model itself (`.madewell/LIFECYCLE.md` is
the spec this design implements), the Isolation Mandate, the brief format, the
cooperative pause, the Rubric. Doctrine is prose that shapes agents; it was never the
duct tape. What dissolves is the **state plumbing**: `madewell.json` and
`cycles/*.json` → the two actor kinds; `status.jsonl` → transition traces + actor state;
`DECISIONS.md` → the decisions table; `tax.jsonl` → land records. `.madewell/AGENTS.md`
becomes a cartridge that drives `cairn` verbs instead of hand-editing JSON with an
atomic-write ritual (`.madewell/AGENTS.md:417-421`) that exists only because files are
not a database. Herdr is untouched: it stays the spawn/pane substrate, already
integrated via doorbell and pane tokens (DECISIONS.md, Herdr rows).

### 4.3 Sized phases, smallest first — and the first dogfood milestone

- **Phase 1 — state and verbs (smallest).** `project` + `trajectory` actors, the
  asterisked verbs (3.2), index fields, transition traces. Human-driven; no dispatch.
  **Dogfood milestone: Cairn's own next workstream runs as the first real trajectory** —
  `cairn add cairn "..."`, commit it, plan it, brief it, work it, land it with real
  LEARNED/TAX. The system's first unit of work is managing its own next unit of work; if
  the verbs feel worse than editing `madewell.json`, that is the cheapest possible moment
  to learn it.
- **Phase 2 — dispatch and legibility.** `cairn run` frontier dispatch through the
  orchestrator (frontier snapshots generalize its static waves), `[agents.phases]`
  resolution, `cairn top` lifecycle columns, gates at phase transitions by default
  (cooperative pause preserved as the default, section 5.4).
- **Phase 3 — memory and the bus.** `decide`/`decisions`, land records replacing
  `tax.jsonl`, Tower board traffic moved to trajectory topics. **Prerequisite, not
  optional: `cairn export`/`import`** — project + trajectory state to git-committable
  JSON — because of section 5.2. Only then retire `madewell.json` in this repo.
- **Phase 4 — the wider bet (only if wanted).** Multi-project `top` at real scale, the
  harness-side relay shim that retires Tower's last job, per-verb authorization.

---

## 5. The honest risks

### 5.1 Lifecycle rigidity in a substrate whose virtue is being dumb

The nebula is trustworthy because it does almost nothing (`src/actors/nebula.ts` is ~240
lines). Baking one team's 4+4 doctrine into actors risks the workflow-engine disease:
every process change becomes a schema migration. Containment: phase/stage names are an
ordered list of opaque strings configured at project creation (defaulting to Made
Well's) — the state machine is data — and the lifecycle layer stays additive (section 1);
the substrate underneath must never grow a lifecycle dependency. The residual risk is
real anyway: config-shaped process engines rot. The mitigation is the phase-1 dogfood
gate — if it feels rigid managing Cairn's own work, stop and rethink before phase 2.

### 5.2 Single point of failure, on an engine with documented fragility

Unification concentrates coordination *and* work state in one engine + one runner, and
the empirical record on that engine is sobering: the runner dies silently on engine
restarts (intermittent, `README.md:122-137`), reconnection takes up to ~2.5 minutes, and
a known wedged-sqlite state is cured only by wiping `./.data` (`ws-m-cockpit.md:17-24`,
d021). Today a `.data` wipe costs dev traces; post-unification it would cost every
project's backlog, decisions, and land records. That is unacceptable without an escape
hatch — hence `cairn export`/`import` as a hard phase-3 prerequisite: lifecycle state
must round-trip to git-committable files so the engine is the *live* truth, never the
*only* truth. Artifacts already live in git by design (2.3, 2.5).

### 5.3 The bitter-lesson counterargument: what is rentable, and what is not

Named explicitly: **bastani-inc/atomic** (researched 2026-08-05/06 from a clone at HEAD
ad215516; two maintainers shipping multiple releases a week; `@bastani/atomic` on npm).
Atomic is a fork of pi — a full coding-agent harness — plus a first-party durable
workflow engine on DBOS/Postgres: checkpointed DAG stages, typed inputs/outputs,
deterministic and LLM-judge gates, human approval pauses, cross-session resume, and a
"Run Contract" that is functionally our brief discipline. The overlap with this design's
*execution* half is nearly total. If the goal were "one agent follows a defined, durable,
resumable, gated process," renting atomic — or building on DBOS directly — beats
building this, and the design says so without flinching.

What is un-rentable, and therefore what we build:

- **Cross-harness fleet coordination.** Atomic *is* the harness; it explicitly does not
  drive Claude Code or others underneath it (its README: "not a wrapper around Claude
  Code, Codex, OpenCode"). Cairn's acceptance criterion was a mixed 2-pi + 1-claude-code
  fleet, proven twice (DECISIONS.md, acceptance rows). The operator's reality is
  multi-harness; that is the moat.
- **Stigmergy.** Decay, compost, desire lines, ambient trails — no analog exists in
  atomic or anything else surveyed. This is Cairn's actual novel primitive.
- **The left half.** Atomic's unit is a *run* inside one tool. Discovery-as-a-queue,
  Commit-as-a-gate, a portfolio backlog, land-time reflection, `cairn top` across X
  projects — the ideation/planning layer the operator's thesis says is the
  differentiator — is exactly what no execution engine sells.
- **Herdr integration** — panes, doorbells, tokens — is machine-local and ours.

What we deliberately do **not** build, because it is rentable: a workflow DSL or DAG
engine (the orchestrator stays a thin frontier dispatcher; its waves are already the
right primitive), a TUI harness, per-stage model-fallback sophistication. And the
adapter's `SpawnAgent` seam (`src/adapter/star.ts`) means an atomic-driven star could
join a Cairn fleet later — rent their right half inside our left half, not the reverse.

### 5.4 Doctrine enforcement is soft, and autonomy creep is the failure mode

No per-verb authorization exists (3.3): the Isolation Mandate and the worker/coordinator
verb split are enforced by prompts, not the substrate. Likewise the cooperative pause
(`.madewell/LIFECYCLE.md`, invariants) becomes one `--gate none` flag away from an
autonomous drain once transitions are verbs a program can call. Defaults carry the
doctrine — `cairn run` gates at phase transitions unless told otherwise, and `land`
always requires the human-supplied reflection fields — but a default is not a wall. If
the operator ever finds a trajectory that landed itself, the fix is per-verb auth
(phase 4), pulled forward.

---

## 6. The decisive calls, in one place

1. Lifecycle authority in actor state; transitions echo as decaying traces (2.1).
2. Two actor kinds — `project` and `trajectory` — preserving the two-store law; the
   index stays a mirror, never the authority (2.2).
3. Briefs and PRODUCT.md stay git files; decisions and land records live in-substrate,
   append-only, non-decaying (2.3-2.5).
4. Land = guard + permanent record + terminal trace; compost is the cleanup — decay IS
   collapse-forward (2.4).
5. Config read host-side at dispatch; actors store resolved facts; claims carry the
   audit (3.4).
6. Workers report items and terminal traces; only humans and orchestrators move
   lifecycle pointers — prompt-enforced today, auth later (3.3, 5.4).
7. Tower shrinks to verbatim relay until a harness-side shim exists; Made Well keeps its
   doctrine, loses its plumbing (4.1, 4.2).
8. First unified trajectory: Cairn's own next workstream (4.3).
9. Build the un-rentable (fleet, stigmergy, left half); rent or skip the rest —
   atomic is the benchmark for what not to compete with (5.3).
10. `cairn export`/`import` before any file-based state retires (5.2).
