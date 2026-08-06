# Decisions

One line per decision. Append only. Never delete.

Format: `YYYY-MM-DD | decision | reason`

---

2026-08-06 | Project named Cairn (was: constellation-adjacent rivet experiment) | operator said "rename"; a cairn is human stigmergy — a stone marker left for those who follow
2026-08-06 | Rivet engine pinned to stable v2.3.10 | operator decision at kickoff; move to an RC only if WS-A hits a blocking defect fixed there, recorded in README
2026-08-06 | Acceptance fleet is mixed Claude Code + pi (≥1 each of 3 stars) | operator decision at kickoff; cross-harness emission must be proven, not assumed
2026-08-06 | Complete Herdr integration (notification ≤1s AND pane tokens, cleared on answer) | operator decision at kickoff; requirement 6 of ~/.tower/briefs/cairn-kickoff.md
2026-08-06 | Made Well installed as the dev workflow (lead profile, dev cartridge by reference from ~/madewell/cartridges/dev/) | operator kickoff instruction; cartridge reference is machine-local and dev-side only — runtime product has zero madewell dependence
2026-08-06 | Coordination plane for the build: Herdr = spawn substrate, Tower = message bus (topic "cairn"), madewell = lifecycle/state | operator kickoff instruction; Cairn the product never depends on any of the three
2026-08-06 | Open-source distribution constraint: user-facing install = Docker + compose + bun + cairn CLI, nothing machine-local | operator kickoff instruction ("opensource and distributed... provision a clean installation for users")
2026-08-06 | Actor-hosted trace store is the design; file-based hybrid is the documented fallback, switching is a surfaced (never silent) WS-B decision | kickoff brief §10
2026-08-06 | Decay runs on c.cron.every (engine-persisted, drift-free; 5000ms interval floor), decay config lives in c.state not c.vars | rivetkit 2.3.10 hardcodes createVars input=undefined (real bug, found by WS-B); schedule.after would drift
2026-08-06 | lines(topic) aggregates by star within topic, most-emits-first, ties by accumulated weight | WS-B design decision on an under-specified brief line; revisit if WS-F expects a different axis
2026-08-06 | Actor-hosted store CONFIRMED viable at target scale | WS-B bench: 1000.3 emits/min for 3min, 0/3000 failures, emit p95 10.97ms — kickoff risk retired
2026-08-06 | nQ uses one single-use dynamically-named queue channel per question (q:<id>), no shared question queue | WS-C empirical: rivetkit queue checkout is one-outstanding-per-queue-name; a shared queue crashes the run handler on the second concurrent ask
2026-08-06 | Client teardown is .dispose(), never .disconnect() | WS-C empirical: .disconnect() proxies into a doomed action call in rivetkit 2.3.10
2026-08-06 | Herdr pane tokens: reuse existing $q token, source-tagged custom:cairn | WS-C: distinguishable from Tower's custom:spine writes without inventing a new token the sidebar doesn't render
2026-08-06 | Adapter paths: claude-code via sandbox-agent embedded mode, pi via direct Bun.spawn headless fallback (liveness via child.exited) | WS-D smoke gate: sandbox-agent has no installer/discovery path for existing pi installs; pre-authorized fallback taken, not a double failure
2026-08-06 | Process liveness probes use kill(pid,0), never pgrep -F | WS-D empirical: macOS pgrep -F does not match by pid (false negatives)
2026-08-06 | Adapter clears internal bookkeeping BEFORE broadcasting terminal traces | WS-D found a real cross-process race (observer could see done while activeStars still held the star); fixed by ordering, not waiting
2026-08-06 | Orchestrator human gates use native workflow queue suspension (ctx.queue.next), NOT gate.ts's action-level nQ | WS-H: only the workflow queue is replay-checkpointed; answer() action mirrors gate.ts's shape so cairn answer semantics stay uniform
2026-08-06 | Dev test registries must declare EVERY actor type their trajectories touch | WS-H: engine routed a nebula wake to a runner that only declared its own actors — wake landed nowhere
2026-08-06 | Async work inside a workflow step's subscription callbacks must be collected and awaited before the step resolves | WS-H: fire-and-forget calls are torn down silently at step return
2026-08-06 | Post-engine-restart assertions re-query the durable store (bounded-retry read), never trust pre-restart subscriptions | WS-H: live subscriptions are not guaranteed to keep delivering across a restart
2026-08-06 | CI contract = per-file sequential test processes (scripts/test.sh), not one-process whole-suite | engine websockets reset under sustained single-process connection churn (container-log-confirmed); every file 18/18 green sharded; verified by coordinator under quiet host — not a load artifact
2026-08-06 | Doorbell coverage of orchestrator gates is opt-in (--orchestrator flag) | WS-I: unconditional coverage would subscribe to unrelated trajectories and corrupt their token state
2026-08-06 | sandbox-agent server teardown matches processes by their own --port argument, never the SDK-reported pid | WS-I empirical: the SDK tracks a different (earlier) pid than the server that actually runs
2026-08-06 | Runner ships supervised (scripts/run-runner.sh restart-on-exit) with shutdown.gracePeriodMs=5000 | WS-F observed silent runner death on engine restart (intermittent); rivetkit default grace period is engine-threshold or 30min — the "SIGTERM had no effect" illusion
2026-08-06 | ACCEPTANCE PASSED 7/7 (round 2, fresh agent, clean clone, zero README defects) — kickoff §16 satisfied | WS-F2 rewrote the acceptance script from a cold read and independently reverified both round-1 failures fixed; round-1 helper script removed as dead code
2026-08-06 | Publish is additionally gated on documenting the sandbox-agent local-mode isolation gap (d016) | WS-F2 proved a spawned claude-code star inherits the operator's global agent config and read/wrote the personal memory store — "local" implies an isolation it does not provide

