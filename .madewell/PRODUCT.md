# Product Context

**Project:** Cairn
**Updated:** 2026-08-06

---

## What We're Building

Cairn is a self-hosted coordination substrate for AI agent fleets, built on Rivet Actors. Agents ("stars") never call each other; they coordinate stigmergically — by writing and reading weighted traces (pheromones) in a shared store (the "nebula"), the way a cairn on a trail marks the path for whoever comes next. It adds nQ question/answer gates (an agent suspends until a human or peer answers — no polling anywhere), trace decay with a queryable compost stream, and desire-line queries (which paths get walked most). The name is the thesis: durable marks left in a shared place, guiding those who follow.

It exists to fix three structural pains observed in the current in-house stack: scoping by directory coincidence (unrelated agents sharing each other's blocking questions), polling loops that die with their parent process, and liveness lies (a dead headless worker indistinguishable from a working one). Rivet actors supply explicit key-based addressing, suspend/resume messaging, and engine-level health — Cairn is the first proof of the stigmergic pattern on that primitive.

---

## Users

### Primary User

**Who:** The operator (jrg) running mixed-harness agent fleets (Claude Code + pi) on one machine.
**Context:** Orchestrating parallel coding agents day-to-day; Cairn runs beside the existing Tower/Herdr stack as a parallel experiment, never a migration.
**Goal:** Prove end-to-end that actors can host the whole pattern — store, wake-on-trace reactivity, ask/answer — in one primitive, with a real 3-star mixed-harness run and one human gate.
**Pain now:** cwd-coincidence scoping, poll loops everywhere, stdout-based liveness guessing.

### Secondary Users

Open-source adopters: anyone who wants a self-hosted, harness-agnostic coordination plane for their own agent fleet. They get a clean install — Docker + one compose file + a CLI — with zero dependence on this machine's private stack (Tower, Herdr, madewell cartridges are dev-side only; Herdr integration ships as an optional adapter).

---

## Experience Goals

When someone uses this, they should feel:
- [ ] Oriented — `cairn status` and `cairn watch` make the fleet legible at a glance
- [ ] Trusting — "done" is a durable trace, never an inference; nothing lies about liveness
- [ ] Unhurried — asks suspend and resume in place; nothing burns a loop waiting

They should NOT feel:
- [ ] Locked in — it's Apache-2.0-ecosystem, self-hosted, `rm -rf` removes it completely
- [ ] Confused about which plane they're on — everything is prefixed `cairn-`

---

## Tone

**Voice:** Precise, calm, trail-guide plain. Documentation reads like a good README, not marketing.
**Vocabulary:** star, trace, nebula, nQ, desire lines, compost, gate. Avoid: "swarm intelligence" hype, "revolutionary", any Tower/Herdr terminology inside the product itself.

---

## References (Inspiration)

- Constellation v6 convergence doc — the pattern source (traces, nQ, desire lines, decay); pattern only, not the implementation.
- Rivet Actors — durable state, queues, alarms, workflows as the one primitive everything rides on.
- Ant-colony stigmergy / human cairns — coordination through marks in a shared medium, no direct messaging.

---

## Anti-References (What We're NOT)

- Tower/Herdr — the incumbent stack Cairn coexists with; no migration, no writes to it, visibly distinct naming.
- Message-bus frameworks (direct agent-to-agent RPC) — the whole point is indirect-only coordination.
- Cloud-first orchestration platforms — single node, self-hosted, no production hardening in scope.

---

## Constraints

**Technical:** Bun-first TypeScript; Rivet engine pinned v2.3.10 in Docker (filesystem storage in `.data/`, admin token set from day one); `rivetkit` client; sandbox-agent drives workers; port 6420 (verify against machine port registry before binding). No polling loops anywhere in the codebase — enforced by grep gate.
**Time:** Experiment-paced; acceptance run (§16 of kickoff brief) is the finish line.
**Resources:** One coordinator (this agent, orchestrating only) + one worker per workstream (WS-A..F), mixed CC + pi fleet; operator gates G1/G2 and all merges.

---

## Success Metrics

- Kickoff brief §16 acceptance criteria all pass, run by a fresh agent from the README alone.
- Cold bring-up on a clean checkout works with no question a human must answer (any question = README defect).
- Zero modifications outside `~/cairn/` (verified sweep of protected paths).

---

## Open Questions

- [ ] LICENSE + repo host/org + whether `.madewell/` ships publicly (d007 — operator decision before publish)
- [ ] `c.db` append throughput at fleet scale (WS-B micro-bench answers this)
- [ ] sandbox-agent maturity for CC and pi (WS-D smoke test answers this)
- [ ] Herdr pane-token API depth for requirement 6(b) (WS-C answers or documents the limitation)
