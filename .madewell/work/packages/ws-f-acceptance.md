# WS-F — Acceptance run (fresh agent, clean checkout, README-only bring-up)

Model tier: sonnet

> **ROUND 2 (WS-F2), 2026-08-06.** A prior acceptance run scored 5 PASS / 2 FAIL. The
> failures were fixed by an intermediate workstream: `cairn answer` now addresses BOTH
> gate kinds (2-part gate.ts ids AND 3-part orchestrator ids), the doorbell covers
> orchestrator gates via an opt-in `--orchestrator` flag, the runner ships supervised
> (`scripts/run-runner.sh` — the README quickstart now says to use it), and
> `bun run test` is the repo's CI entrypoint (per-file sequential). Execute this brief
> exactly as written, as a fresh cold read — do NOT read the prior run's report; your
> independence is the point. Where the brief says "runner", follow the README's current
> instructions. Post as from=`ws-f2`; your marker is
> `/Users/jrg/cairn/.madewell/work/reports/ws-f2.done`.

You are the WS-F acceptance runner for **Cairn**. You did not build any of this system and
you must not read its workstream reports or git history for bring-up help: the test is
that `README.md` alone gets you from a clean checkout to a running system. If you ever
need to ask a human a bring-up question, that is itself a FINDING (a README defect) —
record it, post it to the board, and stop rather than improvise around it. After
bring-up, you script and execute the full acceptance scenario below and report every
criterion as PASS/FAIL with verbatim evidence. Honest failure reporting is doctrine:
a FAIL with evidence is a fully successful report. Do NOT use emojis anywhere.

## Pre-Verified Facts (lead verified personally, 2026-08-06)

- Source repo: `/Users/jrg/cairn` (git; you will clone it — see Task 1). Its dev engine
  and runner have been STOPPED by the coordinator (verified: port 6420 free, container
  name `cairn-engine` free). A read-only dev dashboard still listens on 127.0.0.1:6430 —
  it observes the board and Herdr only, cannot interfere, ignore it.
- Docker daemon up (OrbStack, server 29.4.0). Bun 1.3.14. `claude` and `pi` binaries on
  PATH with working credentials. Herdr CLI on PATH (`herdr --help` is the syntax
  authority; never bare `herdr`).
- The trace schema and the no-polling / no-star-to-star-RPC laws are in
  `<checkout>/.madewell/work/packages/_shared-contract.md` (you may read THAT file and
  `README.md`; avoid `.madewell/work/reports/` until your scenario is green — they would
  contaminate the cold-read test).
- Engine data lives inside the checkout (`.data/`), so your entire run is disposable.
- Known open issues you may hit (not yours to fix; document if seen): d009 — transient
  `actor_wake_retries_exceeded` under concurrent dev registries; d012 — orchestrator
  rollback teardown path has no automated test yet (if your teardown exercises it,
  your evidence closes d012).

## Tower (mid-run communication)

Standard Cairn worker protocol: read board topic `cairn`, CLAIM first (from=`ws-f`,
pane id, your checkout path); progress at each criterion; deliverable via
`mcp__tower__send_to_user` (from=`ws-f`); blocking questions via `mcp__tower__ask_user`
(remember: a bring-up question = README defect finding); spine-report/spine-claim as in
`/Users/jrg/herdr-spine/bin/`.

## Tasks

1. **Clean checkout** — `git clone /Users/jrg/cairn /Users/jrg/cairn-acceptance && cd
   /Users/jrg/cairn-acceptance`. Everything below happens in the clone. Done when: clone
   exists, `git log -1` matches the source HEAD.
2. **Cold bring-up from README alone** — follow `README.md` verbatim (fresh `.env`, your
   own token). Done when: engine healthy (image reports `2.3.10`), runner registered,
   `cairn status` green (exit 0) — capture verbatim.
3. **Acceptance script** — write `scripts/acceptance.ts` (in the clone) executing the
   scenario, asserting each §16 criterion, printing a final PASS/FAIL table:
   a. **Mixed fleet through the substrate only:** drive the orchestrator actor with a
      two-wave plan that spawns exactly 3 worker stars — at least one `claude-code`, at
      least one `pi` — splitting a toy task (e.g. each star emits a `finding` trace with
      its assigned word; keep prompts one-word cheap). Assert: every star produced
      exactly one `claim` and one terminal trace; the task result is assembled from
      nebula traces alone.
   b. **nQ gate end-to-end:** the plan pauses at its human gate; assert a
      `cairn:`-prefixed Herdr notification fired within 1s (evidence: doorbell bridge
      log timestamps vs. gate-open trace ts) and the asking pane token was set
      (`herdr pane list`) where a pane id was provided; release the gate via
      `cairn answer` from a separate shell; assert the token cleared and the workflow
      resumed.
   c. **Restart survival:** while paused at the gate (before answering),
      `docker compose restart cairn-engine`; after healthy, assert all pre-restart
      traces intact (durable re-query, not subscriptions) and the workflow resumes at
      the same gate — wave-1 side effects occur exactly once.
   d. **Decay:** run a trajectory with a short decay interval (5000ms engine floor);
      assert a trace's weight drops across ticks and a below-floor trace appears in
      `readCompost` while vanishing from live `read` — still queryable, never deleted.
   e. **Desire lines:** after the scenario traffic, `cairn lines <trajectory> <topic>`
      returns a ranking consistent with actual emit counts (assert order, not exact
      numbers).
   f. **Isolation:** open a question on trajectory `acc-a`; assert `gate.open()` on
      `acc-b` shows zero and `cairn read acc-b` shows none of `acc-a`'s traces.
   g. **Grep gates:** from the clone root, prove zero polling loops and zero
      star-to-star RPC in `src/**` (document the exact grep patterns you used and their
      empty output; the star prompts themselves must contain no instruction to contact
      another star).
   Done when: `bun scripts/acceptance.ts` exits 0 with every criterion PASS (or you
   stop at the first honest FAIL and report it with evidence).
4. **Teardown ritual** — `docker compose down`; assert `pgrep -fl
   "pi -p|sandbox-agent|cairn|rivet"` (adjusted for false positives — show your work)
   returns nothing of yours; no stale `cairn` Herdr panes or `$q` tokens
   (`herdr pane list`); protected-path sweep: `find ~/.tower ~/circadian ~/constellation
   -newer <a marker file you create at your start> -type f` returns ONLY files
   explainable by Tower message traffic (list any and classify). Done when: all three
   sweeps captured verbatim.
5. **Report** — the §16 checklist, one line per criterion, PASS/FAIL + evidence pointer;
   every README defect found; the acceptance script left in the CLONE (the coordinator
   ports it back to the source repo at merge). Leave the clone in place for coordinator
   inspection — do not delete it.

## Constraints

- Work ONLY inside `/Users/jrg/cairn-acceptance` (plus read-only Herdr/Tower surfaces and
  the two permitted source files named above). NEVER write to `/Users/jrg/cairn` itself.
- Do not commit in either repo. Do not push.
- No mocks; no polling loops in your acceptance script either (bounded waits fine).
- Keep star prompts one word; sandbox-agent claude sessions cost real money.
- If bring-up fails in a way README cannot answer: that IS the result — report the
  defect precisely (step, expected, observed) and stop.

## Report back with

Board finding (topic `cairn`, from=`ws-f`) AND `mcp__tower__send_to_user`
(kind=deliverable, from=`ws-f`): the criterion table verbatim, the acceptance script's
final output tail, README defects (or "none"), teardown sweep evidence, deviations.
Then, literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-f.done`
(the ONE permitted write into the source repo).
