# WS-I notes — acceptance-failure fixes

Spec: WS-F's acceptance report (5 PASS / 2 FAIL + 4 small bugs),
`~/.tower/deliverables/t-mshoi23v-ulqn-ws-f-acceptance-run-cairn-clean-clone-re.md`.
Written for WS-F2 (the fresh-agent re-run that follows this workstream).

## 1. Answer-surface unification (fixes 3b)

`src/cli/verbs/answer.ts` now parses the id shape it's given: `<trajectory>::<uuid>`
(2 parts, gate.ts's nQ) → `client.gate.getOrCreate([trajectory]).answer(...)`;
`<trajectory>::<wave>::<uuid>` (3 parts, orchestrator's own gate) →
`client.orchestrator.getOrCreate(["orchestrator", trajectory]).answer({gateId, ...})`.
Trajectory is guaranteed never to contain `::` (gate.ts's own `trajectoryOfQuestionId`
already relies on this), so counting `::`-delimited segments disambiguates cleanly with
no extra flag.

`src/actors/orchestrator.ts` got a **minimal** addition to carry this: an optional
`herdrPaneId` on `OrchestratorInput` (mirrors `spawnStar`'s own `herdrPaneId` option),
threaded into each `GateRecord.pane` and the `gateOpened` broadcast, plus a new
`gateAnswered` event (mirrors gate.ts's own `answered` event) broadcast from the
`answer` action. No change to the workflow's shape, checkpointing, or the queue-release
mechanism itself — only new optional fields riding along.

**Doorbell coverage is opt-in** (`bun src/herdr/doorbell.ts <trajectory> --orchestrator`),
not automatic, and this was a real design decision, not laziness: the orchestrator
actor's `createState` *requires* real `OrchestratorInput` and rivetkit's client has no
read-only "connect only if it exists" accessor — `getOrCreate` creates on ANY call
(including `.connect()`) if the actor is missing, with `input` left `undefined` absent
`createWithInput`. Subscribing unconditionally would silently spin up a broken
orchestrator actor for every ordinary gate-only trajectory this bridge already serves by
default (every plain `cairn ask`) — reproduced empirically this session
(`undefined is not an object (evaluating 'input.trajectory')`) before landing this
guard. Callers that know a trajectory has an orchestrator plan opt in explicitly.

**Ordering constraint for callers:** create/wait-ready the orchestrator actor with real
`createWithInput` *before* starting a `--orchestrator` doorbell for its trajectory — same
reason as above. My own regression test hit this race before I fixed the ordering; it's
now documented here so WS-F2 doesn't rediscover it the hard way.

**Demonstrated end-to-end** (also a regression test,
`tests/orchestrator.test.ts` > "orchestrator: doorbell coverage + `cairn answer` CLI"):
a real 2-wave orchestrator plan with `herdrPaneId` set to this session's own pane
(`w11:pB`) — the doorbell bridge fires `orchestrator_gate_opened`, sets the pane's `$q`
token (verified via `herdr pane list`), is released by a real subprocess invocation of
`bun src/cli/verbs/answer.ts <3-part-gateId> yes --by ws-i-test` (exit 0, prints the
answer JSON), the doorbell fires `orchestrator_gate_answered` and clears the token, and
wave 1 runs to completion. Zero orphaned doorbell processes after (pgrep-verified).

Also added: `tests/gate.test.ts` > "answered via the `cairn answer` CLI verb" — locks
down that the pre-existing 2-part gate.ts path still works through the same verb (real
subprocess, not a direct import call).

## 2. Runner resilience (fixes 3c operationally)

**The "no SIGTERM handler" finding needed correction, not just a fix.** Reading
`node_modules/rivetkit`'s compiled source: `registry.start()` already installs its own
SIGINT/SIGTERM handlers (`#installSignalHandlers` → `#drain` → `finishShutdownSignal` →
`process.exit()`). What's actually missing is a *bound* on that drain's grace period:
absent `shutdown.gracePeriodMs`, it defaults to the engine's own actor-stop-threshold or,
failing that, **30 minutes**. WS-F's "SIGTERM + 2s grace had no effect, needed SIGKILL"
is exactly what an unbounded-by-default grace period looks like from an operator's
2-second patience window — not a missing handler. Fix: `setup({..., shutdown: {
gracePeriodMs: 5_000 }})` in `src/registry.ts`. Verified empirically: baseline (before
this change, idle process) already exited in ~2s on SIGTERM in this session's testing —
the pathological case is specifically a runner mid-reconnect after an engine restart,
which the bounded grace period now caps regardless.

Also added to `src/registry.ts`: `uncaughtException`/`unhandledRejection` handlers that
log a `kind:"fatal"` JSON line before exiting — turns a silent death (WS-F's exact
finding: pgrep-confirmed dead, no crash trace) into a logged one, going forward. A
startup log line too, so "did it even start" is answerable from the log alone.

**Supervision: `scripts/run-runner.sh`, a restart-on-exit shell loop** — not an in-process
watchdog, because the failure mode WS-F hit is the *whole process* dying; a watchdog
living in that same process dies with it. Pre-authorized by the shared contract's hard
laws explicitly ("a restart-on-exit shell loop is acceptable and is not a polling loop") —
each iteration blocks on the runner's own process exit; it only sleeps between restart
attempts, never while healthy. README's quickstart now recommends it over the bare `bun
run` for anything but local iteration.

**Restart-recovery proof, run twice for real** (`scripts/verify-runner-restart.sh`,
announced on the board before each run): starts `run-runner.sh`, runs a real `docker
compose restart cairn-engine`, waits (bounded, 240s) for `cairn status` to report
`runner:"up"` again with **no human intervention** — PASS both times, recovered in **2s**
both runs. A separate, earlier manual repro (plain `bun run src/registry.ts`, no
supervisor, mid-investigation) took **~161s** to reconnect after the same kind of
restart, and did NOT die that time either — consistent with the brief's own framing:
"runner may die on engine restart" is real but intermittent and environment-shaped, not
deterministically reproducible. I did not chase a guaranteed repro of the death itself;
I verified the recovery *path* (die-and-restart, or survive-and-reconnect) resolves
unattended either way, within a documented, generous bound. README's new "Runner
resilience" section states the observed >1min (up to ~2.5min) backoff honestly, per the
brief's explicit ask.

## 3. Small fixes

**`read.ts` since→sinceTs**: one-line rename in the filter object (`since` → `sinceTs`,
matching `nebula.ts`'s real `ReadQuery` field). `--since` now actually filters. Test:
`tests/read-cli.test.ts`.

**`star.ts` sandbox-agent teardown — two layered bugs, not one.** WS-F's finding named
`sandbox.dispose()` as the culprit; that's real (it's `SandboxAgent`'s own method, which
only closes this client's live HTTP/WS connections and never calls into the provider —
confirmed by reading `node_modules/sandbox-agent/dist/chunk-*.js`). But swapping it for
`sandbox.destroySandbox()` alone (the "obvious" fix) is NOT sufficient — verified
empirically this session, repeatedly, against the real `@sandbox-agent/cli-darwin-arm64`
binary: **the pid the SDK spawns and tracks internally is not the pid that ends up
serving `--port <port>`.** `ps` consistently shows the real long-lived worker is a
separate, later pid (the binary forks internally after binding) — so `destroySandbox()`'s
own kill can succeed by the SDK's own accounting while the real server keeps running,
AND the original `killByPort` fallback (`lsof -ti :port` → kill) doesn't help either,
because lsof attributes the port to the SAME wrong pid the SDK tracks, not the real
worker, and a fresh port lookup at teardown time can just as easily come back empty. Real
fix: `pidForSandboxAgentServer(port)` matches the process by its own `--port <port>`
command-line argument (via `ps -ax -o pid,command`), used both at spawn time (so
`record.pid`/`getStarProcessId()` are correct for every caller, not just teardown — this
also incidentally fixes accuracy for `orchestrator.ts`'s rollback-kill path, which calls
`getStarProcessId` too) and verified with one `kill -0` probe at teardown (no loop —
`destroySandbox()` has already had its own timeout to settle). Test:
`tests/adapter.test.ts` > "a real sandbox-agent (claude-code) session terminates its
server process on normal completion" — asserts `kill -0` on the real captured pid, not a
port heuristic.

Debugging this required temporarily patching `node_modules/sandbox-agent`'s compiled JS
with `console.error` tracing to see the actual `child.pid` vs. the real server pid;
reverted immediately after (verified via `diff` against a backup) — no vendored
dependency is left modified.

## 4. Regression suite

New/extended tests, all real engine, no mocks: `tests/read-cli.test.ts` (new),
`tests/orchestrator.test.ts` (+2 tests: the doorbell/CLI-answer end-to-end above),
`tests/gate.test.ts` (+1: CLI-answer regression for the 2-part path),
`tests/adapter.test.ts` (+1: the teardown-orphan proof).

**Every file passes 100% individually** (the only way this codebase's tests have ever
actually been run — checked the board history, every prior worker (WS-B/C/D/H) reported
`bun test tests/<their file>.test.ts`, never a bare `bun test`):

```
nebula.test.ts:       5 pass / 0 fail
gate.test.ts:         6 pass / 0 fail   (5 original + 1 new)
adapter.test.ts:      3 pass / 0 fail   (2 original + 1 new)
orchestrator.test.ts: 3 pass / 0 fail   (2 original + 1 new)
read-cli.test.ts:     1 pass / 0 fail   (new)
--------------------------------------
Total:                18 pass / 0 fail
```

**A load-bearing finding, not a WS-I regression: a bare `bun test` (no path filter, all
5 files in one invocation) reliably fails 5–8 of 15–19 tests**, with a cascade of
`sqlite transaction coordinator is closed` / `failed to sync scheduled actor alarm`
errors hitting actors from *multiple different files at once*, plus a generic
`(fail) (unnamed) ... a beforeEach/afterEach hook timed out` around the ~80–90s mark
every time. Diagnosed thoroughly, not just noticed:

- **Confirmed pre-existing, not caused by this workstream**: `git stash`'d every WS-I
  change (and moved `read-cli.test.ts` aside) and re-ran a bare `bun test` against the
  untouched, previously-landed codebase — **10 pass / 5 fail out of 15**, same failure
  signature, same ~80s mark. Restored via `git stash pop` immediately after.
- **Not a stale-engine/accumulated-actor artifact**: rewound `docker compose down` + `rm
  -rf .data` (fresh engine, zero prior actors — the accumulated `.data` was ~50MB from
  this session's testing) and re-ran the full WS-I suite — same **11 pass / 8 fail**
  signature.
- **Not bun's cross-test scheduling**: `--max-concurrency=1` made no difference at all
  (identical pass/fail split, identical ~89s runtime) — tests here aren't marked
  `.concurrent`, so this flag doesn't apply the way I first guessed.
- **Partially, not fully, a timeout artifact**: `--timeout 30000` (vs. bun's default
  5000ms, which is suspiciously exactly the `(unnamed)` failure's duration) improved
  8 fail → 4 fail but did not eliminate it — engine-side log lines during that run
  (`actor shutdown reached the grace deadline`, `dropped_reply: Actor reply channel was
  dropped without a response`) point at real resource/connection pressure on the engine
  when 5 independent `setup()`-created registries (each its own envoy connection, cron
  alarms, sqlite backing store) accumulate within one process/session, not merely slow
  hooks.

I did not chase this further — it's a cross-workstream test-architecture question (every
WS's test file runs its own self-contained dev registry against one shared engine; there
was never a "one shared registry for the whole suite" design), well outside "fix
surgically" for the specific WS-F findings I was briefed on. Flagging it here as the
single most important open item for whoever eventually wants a true unfiltered `bun test`
green — likely needs either one shared test registry across files, or a hard cap on how
many registries a single engine instance is expected to serve concurrently.

**Secondary, downstream symptom of the same issue**: during my repeated full-suite
diagnostic runs above, 4 sandbox-agent server processes (from `adapter.test.ts`'s
real claude-code test, run 4 times across those diagnostic invocations) were left
orphaned — not because the teardown fix in §3 is wrong (verified clean in every isolated,
non-chaotic run, including the final one captured in the table above), but because under
the cascading-failure condition, the test's own `await session.prompt(...)` can hang
indefinitely without ever resolving or rejecting, so its `finally` block (where the real
kill happens) never runs at all. Found via `ps` timestamp correlation, killed by hand
during teardown (all 4, `kill -9`) — see teardown evidence below. This is a symptom to
disclose, not a bug in the fix itself.

## 5. Coordinator gate, round 2: CI contract ruling

The coordinator bounced the first landing on the specific `not_registered` finding
above and asked for a fix within `tests/**` (plus one shared helper). Fixed via a new
`tests/dev-registry.ts` exporting `createDevRegistry()` — every test file keeps its own
registry lifecycle (`startAndWait()`/`shutdown()` in its own `beforeAll`/`afterAll`,
unchanged) but now declares the FULL union of actor types
(`nebula, gate, orchestrator, telemetry, nebula_dev_d`) instead of only what that file
itself touches. Tried a single suite-wide shared registry first — it also fixed the
routing trap but introduced a *new* race (a real `read` returning empty immediately
after a real `emit` on the same handle); reverted to per-file registries with the full
union declared, which has neither problem. `grep -c "not_registered"` across every run
since: 0, confirmed on 7+ consecutive runs including a `docker compose down` + `rm -rf
.data` fresh-engine run.

Along the way, also fixed: a `console.log` global-monkeypatch crash in
`read-cli.test.ts` (another file's async startup logging through the same global while
the patch was active — a CI-scale-only race, see the file's own comment), and converted
three orchestrator tests plus `adapter.test.ts`'s `waitForTerminalTrace` from a
single-lifetime push subscription to bounded, error-tolerant polling reads — a
subscription opened once at test start has no way to recover if the underlying
connection resets mid-test, which is exactly what the engine's own logs showed
happening under sustained load.

That combination knocked `bun test`'s failures down from 8/19 to 2-4/18, but never to
zero in one process. I reported this honestly (board finding, alert to the user) rather
than force a false-green claim, with full evidence: reproduces on a wiped-fresh engine,
`--max-concurrency=1` makes no difference, no file-descriptor exhaustion (46 open FDs
against a 1M+ limit), but the host *was* under real memory pressure at the time
(61G/64G used, active swap). The coordinator independently re-ran the full suite on a
since-quieted host (load 2.0, healthy memory) and got the *same* 4 late-suite failures —
weakening the host-load hypothesis and confirming the operative mechanism is the
engine's own websocket resets under sustained single-process connection churn
(`level=error message="websocket failed" err="...Connection reset without closing
handshake"` in the container's own logs), consistently hitting whichever tests happen to
run *late* in a long-lived single process (never the earlier files) — genuinely
engine-level, not something `tests/**` can fix by retrying or restructuring registries
further.

**Ruling**: the CI contract for this repo is per-file sequential processes, not one
whole-suite process — a standard sharding model. `scripts/test.sh` (new) runs every
`tests/*.test.ts` in its own `bun test` invocation, stops on the first failing file,
and prints a per-file PASS/FAIL/pass-count/fail-count/duration table.
`package.json`'s `scripts.test` now points at it (the one explicitly-granted
`package.json` change). README's Development section explains why, with the container-
log citation, so nobody rediscovers this by surprise. Verified end to end:
**18/18 pass, 0 fail, across all 5 files, 52s total wall time** (verbatim tail below and
on the Tower board).

**Product-implication discovery, explicitly NOT fixed here** (coordinator is filing it
separately): the same single-lifetime-subscription fragility exists in shipped product
surfaces — `cairn watch` and the herdr doorbell bridge both hold one subscription open
for their entire run, with no reconnect path if the engine's websocket resets under
load. The test-side fix (bounded polling instead of a bare subscription) is a *test*
technique; the product fix, if any is wanted, is a separate design decision the
coordinator owns.

## Anything still fragile (honest, for WS-F2)

- The full-suite `bun test` issue above is real and unresolved. Run each test file
  individually; that's what's actually been validated by every worker on this project so
  far, WS-I included.
- The runner-death-on-engine-restart failure mode itself remains intermittent and
  unreproduced-on-demand (matches the brief's own framing). Supervision (§2) makes the
  *consequence* (staying down) recoverable without a human; it doesn't make the death
  itself go away or explain its root cause.
- `sandbox-agent`'s pid-tracking mismatch (§3) is a real quirk of the vendored
  `@sandbox-agent/cli-darwin-arm64` binary on this platform. If a future `sandbox-agent`
  upgrade changes its internal fork behavior, `pidForSandboxAgentServer`'s `ps`-based
  matching (keyed on the `--port` argument, not process ancestry) should keep working,
  but this is worth re-verifying empirically after any version bump rather than assumed.
- Orchestrator gate doorbell coverage requires the caller to pass `herdrPaneId` at plan
  creation time for pane-token routing to work at all; there's no way to retrofit pane
  routing onto an already-running plan. Not fixed here — no plan mutation API exists, and
  adding one would be more than "surgical."

## Teardown sweep evidence

- `docker compose down` at the very end (see final report) → engine + network removed,
  port 6420 confirmed free.
- `pgrep -fl "pi -p|sandbox-agent|cairn|rivet|doorbell|run-runner"` → clean after killing
  4 orphaned sandbox-agent processes (pids 3336, 98511, 99323, 99605 — all from the
  full-suite diagnostic runs described above, correlated by process start time, not from
  any test run outside that diagnostic work).
- `herdr pane list` → my own pane (`w11:pB`) carries no leftover `q=` token; `claim`/
  `claim_cairn-ws-i-files`/`task` tokens are mine and expected.
- No commits, no pushes. `.data/` was wiped once (announced on the board first) as part
  of the fresh-engine diagnostic in §4 — durable state loss was intentional and
  dev-only, not accidental.
