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

