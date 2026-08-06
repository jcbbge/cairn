# WS-B notes (Cairn nebula core)

## Cold path, start to finish

Nebula is served the same way as WS-A's `hello` actor, but never through
`src/registry.ts` (that file is coordinator-owned). Each file that needs the
actor served — `tests/nebula.test.ts`, `scripts/bench-nebula.ts` — starts its
own throwaway runner at module scope:

```ts
import { setup } from "rivetkit";
import { nebula } from "../src/actors/nebula";
const registry = setup({ use: { nebula } });
registry.start(); // fire-and-forget; connects to the engine via RIVET_ENDPOINT
```

`registry.start()` does not block and does not signal readiness, so every
caller does a bounded retry loop (`waitForReady`, up to 10s) calling
`read({limit:1})` until it stops erroring, before doing real work. This is
the "bounded readiness wait" the hard laws explicitly tolerate — it is not a
polling loop in the banned sense (no indefinite `while true … sleep`
substituting for push/alarm).

Doc URLs consulted:
- https://rivet.dev/docs/actors/quickstart/backend
- https://rivet.dev/docs/actors/state
- https://rivet.dev/docs/actors/schedule (docs page for `c.schedule` — sparse;
  see "not independently verified" below re: how much this reflects reality)

The load-bearing source of truth ended up being the vendored rivetkit
package itself, not the docs: `node_modules/rivetkit/src/actor/config.ts`
(the full `ActorContext`/`ActorSchedule`/`ActorCron`/`DatabaseProvider` type
surface) and `node_modules/rivetkit/src/registry/native.ts` (the native
runtime's actual dispatch of those hooks). Reading the real TypeScript
source directly was far more reliable than the docs pages, which mirrors
WS-A's experience with `rivet-dev/rivet` on GitHub.

## `c.db` API findings

`c.db` is a Drizzle SQLite-proxy client (`rivetkit/db`'s `db()` factory,
`node_modules/rivetkit/src/db/drizzle.ts`). Nebula uses it in raw-SQL mode
only — no Drizzle schema/query-builder, no `drizzle-kit` migrations:

```ts
db: db({
  onMigrate: async (client) => {
    await client.execute(`CREATE TABLE IF NOT EXISTS traces (...)`);
    // ...
  },
}),
```

- `client.execute<TRow>(query: string, ...args: unknown[]): Promise<TRow[]>`
  — positional `?` placeholders, spread as trailing args (not an array).
  Confirmed by reading `executeRaw()` in `db/drizzle.ts`.
- The `onMigrate` passed to `db()` is the **database provider's own**
  lifecycle hook (`DatabaseProvider.onMigrate`, runs once before the actor
  starts, wrapped in a SAVEPOINT) — this is a *different* hook from the
  actor-level `onMigrate` in the `actor({...})` config below. Table creation
  belongs in the db-level one; it is naturally idempotent via
  `CREATE TABLE IF NOT EXISTS`.
- Two tables: `traces` (live, append-only from `emit`'s point of view) and
  `compost` (decayed-below-floor traces, retained forever). Both keep an
  internal `seq INTEGER PRIMARY KEY AUTOINCREMENT` column for stable
  insertion-order reads — never exposed on the wire; the `Trace` shape
  returned to callers is exactly the frozen contract type.
- Read latency, append latency, and behavior under load: see the bench
  section below — this was the specific kickoff risk this task existed to
  answer.

## Alarm / cron semantics

**Corrected finding, load-bearing:** the brief's pre-verified facts assumed
`c.schedule` (`schedule.after`/`schedule.at`) was the primitive for a
recurring decay alarm. The actual best-fit primitive is `c.cron.every({name,
interval, action, args?, maxHistory?})` — a genuinely fixed-interval,
engine-managed recurring job (not a self-rescheduling `schedule.after` chain,
which would drift by however long each tick's handler takes to run).
`interval` has an engine-enforced **minimum of 5,000ms** — the brief's "use a
short alarm interval" for testing is bounded by that floor, not by decayFactor.
Both `c.schedule` and `c.cron` are defined in
`node_modules/rivetkit/src/actor/config.ts` (interfaces `ActorSchedule` /
`ActorCron`); the native runtime backing them is
`node_modules/rivetkit/src/registry/native.ts`
(`NativeScheduleAdapter` / `NativeCronAdapter`).

**Bug found and worked around (real, not hypothetical):** this exact
installed version (rivetkit@2.3.10) hardcodes
`config.createVars(actorCtx, undefined)` in the native runtime
(`native.ts` around line 4253) — the actor's creation `input`
(`getOrCreate(key, {createWithInput})`) **never reaches `createVars`**, only
`createState`/`onCreate` receive it (`native.ts` around line 4198–4232,
where `createState` is called with the real decoded input). I discovered
this empirically: nebula's decay config (`decayIntervalMs`/`decayFactor`/
`decayFloor`) was silently falling back to defaults every time, because it
lived in `vars` derived via `createVars`. Symptom: cron registered
successfully (confirmed via `c.cron.get("decay")` logging inside `onWake`)
but always with the *default* 60,000ms interval regardless of what the test
passed via `createWithInput` — so a 15-20s bounded test wait never saw a
single tick. Fix: moved the decay config into persisted `state` via
`createState(c, input)` instead of `vars` via `createVars`. `createState`
does receive the real input; `state` also has the advantage of surviving
restarts durably (vars are ephemeral and get recreated — with input always
undefined — on every wake in this version, so they were doubly wrong for
this use case). Posted as a board finding for the other workstreams in case
any of them lean on `c.vars` derived from creation input.

I also initially tried registering the cron in the actor-level `onMigrate`
hook — that failed too, but for a different reason: `c.vars` is not
populated yet when `onMigrate` runs (confirmed via the engine error
`undefined is not an object (evaluating 'c.vars.decayIntervalMs')`), so
`onMigrate` runs before `createVars`/`onWake`. Moving the cron registration
to `onWake` fixed the ordering problem (though the deeper `createVars` input
bug above meant it still needed the `state`-not-`vars` fix on top). Net
result: decay-cron registration lives in `onWake`, config lives in `state`
set by `createState`.

`onWake` re-registers the same `cron.every({name: "decay", ...})` on every
actor start (first boot included) — safe because `cron.every` upserts by
name, so this is how the alarm is meant to survive a crash/restart rather
than needing separate crash-recovery logic.

**Not independently verified:** whether the decay cron survives an actual
`docker compose restart cairn-engine` (the same proof pattern as WS-A's
`restart-proof.sh`). I did not run this myself — the engine container is
shared live by three other concurrently-running workstreams (WS-C, WS-D,
WS-E) plus the coordinator, and restarting it mid-fan-out risked disrupting
their work, which is outside my authorization to decide unilaterally. Given
`cron.every` is engine-persisted metadata (confirmed via `c.cron.get()`
returning `nextRunAt`/`lastRunAt` before any restart), and WS-A's kickoff
research already established actor alarms/schedules survive sleep/crash at
the primitive level, I believe this holds — but "believe" is not "verified",
so flagging it honestly rather than asserting it. Recommend a dedicated
restart-proof pass once the fan-out lands and the engine is free to bounce.

## `lines(topic)` — desire-line design decision

The brief describes `lines(topic)` only as "aggregation of trace frequency
per topic/star path, most-walked first" — under-specified on what gets
aggregated by what. Decision: group by `star` within the given `topic`,
ordered by emit count descending (ties broken by accumulated weight
descending). This reads as "which star has walked this topic's trail most" —
the actual desire-line metaphor (convergent paths, ranked by traffic).
Returns `{star, count, totalWeight, lastTs}[]`. This is not a schema
deviation (the frozen `Trace` type is untouched); it is this action's own
query shape, and is called out here in case WS-F's acceptance scenario
expects a different aggregation axis.

## `read`/`readCompost` query shape

Both take `{topic?, kind?, sinceTs?, limit?}` (default `limit` 100), return
`Trace[]` ordered oldest-first ("newest last" per the brief) via the
internal `seq` column (not `ts`, which can collide at sub-millisecond emit
rates — see the bench). `readCompost` additionally carries `compostedAt` on
each row (not part of the frozen `Trace` type, appended).

## Append-only vs. decay — not a contradiction

The brief says `emit()` must never UPDATE or DELETE on `traces` (true — it
only INSERTs), and separately that decay must multiply weight and move
below-floor rows to `compost` (which requires UPDATE + DELETE on `traces`).
These are the same constraint from two angles, not a conflict: no *emit
path* ever mutates existing rows; the engine-scheduled decay alarm is the
one sanctioned mutator, and its output (the `compost` table) is itself
still append-only/retained-forever from the read side.

## Bench (throughput micro-bench, kickoff risk on `c.db` append throughput)

`scripts/bench-nebula.ts` run against the real engine, one nebula actor
(`["nebula", "bench"]`), sustained 1,000 emits/minute for 3 minutes (3,000
emits total, paced by target-elapsed-time rather than a fixed per-iteration
sleep, so pacing doesn't drift), with a `read({limit:10})` every 100th emit
to check read responsiveness under load. Verbatim summary:

```
=== nebula bench summary ===
target rate       : 1000 emits/min for 3 min (3000 total)
achieved rate     : 1000.3 emits/min
wall duration     : 179.9s
emit failures     : 0/3000
emit p50 latency  : 6.54ms
emit p95 latency  : 10.97ms
emit p99 latency  : 11.89ms
read samples      : 30 (every 100th emit)
read failures     : 0/30
read p50 latency  : 4.21ms
read p95 latency  : 10.05ms
============================
```

**Read on `c.db` at fleet scale:** holds comfortably at this rate. Zero
failures across 3,000 appends and 30 interleaved reads; p95 emit latency
under 11ms and p95 read latency ~10ms throughout the run, with no
degradation trend between the start and end of the 3-minute window (spot-
checked the raw per-emit latency array, not just the aggregate percentiles).
1,000/min is nowhere near a stress ceiling for a single actor's embedded
SQLite — the append path (one `INSERT` per emit, one small index-backed
`SELECT` per read) is nowhere near saturating. I did not push past 1,000/min
since that was the specified target, but nothing here suggests the store
would struggle at 10x this rate for a single trajectory; multi-trajectory
fleet scale is naturally horizontal (one SQLite file per actor instance, per
the engine's per-actor `c.db` model), so aggregate fleet throughput scales
with actor count, not something this single-actor bench can characterize
directly.

The engine log during the run shows unrelated cross-talk from sibling
workstreams sharing the same engine (`gate` factory not registered — WS-C's
actor, requested by some other client while my runner only registers
`nebula`; a `sqlite transaction coordinator is closed` for an actor key from
an earlier `bun test` run cleaning up mid-bench-startup) — neither touches
nebula's own actor instance or its 0 failure count.

## Deviations from the brief

- `c.schedule.after`/`.at()` (the brief's assumed primitive) was not used;
  `c.cron.every()` is used instead, per the reasoning above. This is a
  substitution within "how the alarm is implemented", not a deviation from
  any part of the frozen trace schema or the task's observable behavior
  (still one engine-scheduled recurring drift-free-by-construction alarm,
  configurable via actor input, default 60s/0.9/0.1).
- Decay config lives in `c.state` (via `createState`), not `c.vars` (via
  `createVars`), for the rivetkit-bug reason documented above.

## Not independently verified

- Cron persistence across an actual engine restart (see above — did not run
  due to shared-engine risk to concurrent workstreams).
- Whether `createVars`'s `input=undefined` behavior is rivetkit-2.3.10-
  specific or present in later versions too — only this pinned version was
  inspected (matches the repo's pinned `rivetkit@2.3.10` / engine
  `rivetdev/engine:2.3.10`).
