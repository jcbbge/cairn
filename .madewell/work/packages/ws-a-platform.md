# WS-A — Cairn platform bring-up (engine + registry skeleton + restart proof)

Model tier: sonnet

You are the WS-A worker for **Cairn** (`/Users/jrg/cairn/`), a greenfield, open-source
coordination substrate built on Rivet Actors. This task brings up the platform everything
else stands on: a pinned, self-hosted Rivet engine in Docker (filesystem storage inside the
repo, admin token set), a bun-first `rivetkit` registry skeleton with one hello actor, and a
scripted proof that actor state survives `docker compose restart`. You build only inside
`/Users/jrg/cairn/`. You never commit — the coordinator gates every merge. Do NOT use emojis
anywhere.

## Pre-Verified Facts (lead verified all of these personally, 2026-08-06)

- Repo exists: `/Users/jrg/cairn/` — git-initialized, one commit, Made Well installed.
  `.gitignore` already ignores `.data/`, `artifacts/`, `node_modules/`, `.env`, `.env.*`
  (except `.env.example`), `*.log`.
- Docker daemon UP: `docker info --format '{{.ServerVersion}}'` → `29.4.0` (OrbStack,
  context `orbstack`). If it ever reads empty, OrbStack is asleep: `orb start` (a
  "timed out waiting for VM" grumble can print even when it succeeds — re-check
  `docker info` before believing a failure).
- Port 6420 is FREE: `lsof -nP -iTCP:6420 -sTCP:LISTEN` → no output. The machine port
  registry `~/dotfiles/PORTS.md` has no 6420 entry and is GENERATED — do not hand-edit it.
- Engine image tag: **`rivetdev/engine:2.3.10` exists on Docker Hub** (pushed
  2026-07-26; `full-2.3.10` and `slim-2.3.10` also exist). **`v2.3.10` (with the v) is a
  404 — do not use it.** Kickoff docs saying "v2.3.10" mean version 2.3.10.
- Client library: `rivetkit` on npm, `dist-tags.latest = 2.3.10` — pin exactly
  `rivetkit@2.3.10` so client and engine versions match.
- Bun: `bun --version` → `1.3.14`. Bun-first repo; Node compatibility not required.
- Client mechanics (pass-2-verified in ~/content/ideas/rivet-agentic-pipeline-marriage.md §3/§7):
  `createClient("http://localhost:6420")` from `rivetkit/client`, then
  `client.<actorType>.getOrCreate([<string-array key>]).<action>()`. `RIVET_ENDPOINT` env
  is honored with URL-auth syntax `http://namespace:token@host:port`.
- Auth: a bare engine boots UNAUTHENTICATED; auth engages only once
  `RIVET__AUTH__ADMIN_TOKEN` is set on the engine. This repo sets it from day one.
- Known unknowns you must resolve from primary sources (https://rivet.dev/docs, the
  rivetkit npm README, or `rivet-dev/rivetkit` on GitHub) before use — the lead did NOT
  verify these: the engine's in-container data path (mount `./.data` over whatever the
  filesystem-storage driver actually writes), any extra engine env needed to select
  filesystem storage explicitly, and the current registry/runner setup API shape
  (how actor code registers and serves against the engine). Record every doc URL you
  used in the README section you write.

## Parallel Work Notice

You are ALONE in the repo — WS-A runs strictly first; WS-B/C/D/E are not spawned until you
finish. Ignore `.madewell/` (coordinator-owned state) entirely — do not investigate or edit
it. Post your claim to the Tower board before starting work (topic `cairn`), and read the
board first: `mcp__tower__board_read` (topic `cairn`), then `mcp__tower__board_post`
(type=claim, from=`ws-a`, body: what you own — `compose.yaml`, `package.json`,
`tsconfig.json`, `src/**`, `scripts/**`, `.env.example`).

## Tower (mid-run communication)

- Deliverables/results the user must see verbatim: `mcp__tower__send_to_user`
  (kind=deliverable, from=`ws-a`). Urgent/load-bearing: kind=alert.
- Progress with specific numbers at meaningful checkpoints (engine up, hello actor
  answering, restart proof passing): kind=progress.
- A decision only the user can make: `mcp__tower__ask_user`, then poll
  `mcp__tower__check_inbox` while continuing other work.
- On this Herdr host, self-report: `/Users/jrg/herdr-spine/bin/spine-report task "<what
  I'm doing>"` at the start of each unit of work and `spine-report verdict "<result>"`
  when done.
- Claim your resources as your first action:
  `/Users/jrg/herdr-spine/bin/spine-claim claim "cairn:ws-a-files" --ttl 30`, heartbeat
  every ~10s (`spine-claim heartbeat "cairn:ws-a-files" --ttl 30`), release when done.

## Tasks

1. **Compose file** — write `/Users/jrg/cairn/compose.yaml`: service `cairn-engine`, image
   `rivetdev/engine:2.3.10` (exact pin), port `6420:6420`, engine data persisted into
   `./.data/` via a bind mount at whatever in-container path the docs say the filesystem
   driver writes, `RIVET__AUTH__ADMIN_TOKEN` injected from `.env`, restart policy
   `unless-stopped`, container name `cairn-engine`. Done when: `docker compose up -d`
   from `/Users/jrg/cairn` exits 0 and the engine answers on `http://localhost:6420`
   (whatever health/hello surface the docs give — cite it).
2. **Env files** — generate a real token (`openssl rand -hex 24`) into `/Users/jrg/cairn/.env`
   (gitignored) as `RIVET__AUTH__ADMIN_TOKEN=...` plus `RIVET_ENDPOINT` in URL-auth form;
   write `/Users/jrg/cairn/.env.example` with placeholder values and one comment line per
   var. Done when: both files exist and `git status` shows only `.env.example` as new.
3. **Registry skeleton** — `bun init`-style scaffold: `package.json` (name `cairn`, private
   for now, `rivetkit@2.3.10` exact), `tsconfig.json`, `src/registry.ts` registering one
   actor type `hello` from `src/actors/hello.ts` — a counter actor: durable state
   `{count: number}`, actions `increment()` and `get()`. Serve it however the current
   rivetkit docs prescribe (`bun run src/registry.ts` or equivalent — record the exact
   run command in package.json scripts). Done when: a client call sequence
   increment→increment→get returns 2 via `createClient` against `RIVET_ENDPOINT`.
4. **Restart proof** — write `/Users/jrg/cairn/scripts/restart-proof.sh`: increments the
   counter to a known value, `docker compose restart` (engine only), waits for health,
   reads the counter back, exits 0 iff the value survived. Done when: the script passes
   twice in a row from a cold `docker compose up -d`.
5. **Notes for README** — append your bring-up findings (exact doc URLs used, the data
   path you mounted, any deviation) to `/Users/jrg/cairn/.madewell/work/reports/ws-a-notes.md`.
   WS-E owns the real README later; your notes are its raw material. Done when: the file
   answers "how do I bring this up cold" without you in the room.

## Constraints

- Touch ONLY: `compose.yaml`, `.env`, `.env.example`, `package.json`, `tsconfig.json`,
  `bun.lock`/`bun.lockb` (install artifact), `src/**`, `scripts/**`,
  `.madewell/work/reports/ws-a-notes.md`. **Do not commit. Do not push.**
- Engine pin is an operator decision: stay on `2.3.10`. If you hit a blocking defect fixed
  only in an RC, STOP and `mcp__tower__ask_user` — do not silently bump.
- Everything lives inside `/Users/jrg/cairn/` — zero writes to `~/.tower/`, `~/circadian/`,
  `~/constellation/`, or any harness config.
- No polling loops in repo code (project-wide law; enforced later by a grep gate). The
  restart-proof script may wait-with-timeout on engine health — a bounded readiness wait
  in a test script is fine; unbounded `while true; do sleep` in product code is not.
- Testing: NO MOCKS — the proof runs against the real engine container.
- Naming: everything user-visible is prefixed `cairn-` (container, notification titles)
  so this plane never gets confused with Tower/Herdr.
- Match surrounding code style; comments state constraints, not narration.

## Report back with

Post to the Tower board (topic `cairn`, type=finding, from=`ws-a`) AND
`mcp__tower__send_to_user` (kind=deliverable, from=`ws-a`) containing:
1. Every file you created or modified — INCLUDING dotfiles/config/lockfiles — one line each.
2. Verbatim tail (last ~20 lines) of a passing `scripts/restart-proof.sh` run.
3. The exact engine data path you mounted and the doc URL that told you.
4. Confirmation the pin held: `docker inspect cairn-engine --format '{{.Config.Image}}'` output.
5. Deviations from this brief, with reasons; anything you could not verify.
Then, as your literal final action: `touch /Users/jrg/cairn/.madewell/work/reports/ws-a.done`
