# WS-A bring-up notes (Cairn platform)

## Cold bring-up, start to finish

1. `docker compose up -d` from `/Users/jrg/cairn` (pulls `rivetdev/engine:2.3.10`,
   creates `cairn-engine`, binds `./.data` to the engine's filesystem-storage path).
2. Wait for `docker inspect cairn-engine --format '{{.State.Health.Status}}'` to read
   `healthy` (compose healthcheck: `curl -f http://127.0.0.1:6421/health` inside the
   container, ~2-10s on a cold pull-free start).
3. `bun install` then run the registry as a long-lived process:
   `bun run src/registry.ts` (or `bun --watch src/registry.ts` for dev). This process
   is the runner — it registers actor code with the engine and must stay running for
   actions to be servable. It is NOT started by `docker compose`; it runs directly on
   the host via bun.
4. Call actions from any client: `createClient(process.env.RIVET_ENDPOINT)` then
   `client.hello.getOrCreate([key]).increment()` / `.get()`.
5. Prove durability: `./scripts/restart-proof.sh` (requires the engine healthy and the
   registry runner already running). Ran clean twice in a row from a cold
   `docker compose up -d` — see verbatim tails posted to the Tower board / deliverable.

## Engine data path

In-container path: `/var/lib/rivet-engine`, set via `RIVET__FILE_SYSTEM__PATH` (config
field `file_system.path`; env vars use the `RIVET__` prefix with `__` as the nesting
separator, e.g. `RIVET__auth__admin_token`). Mounted as a bind mount `./.data:/var/lib/rivet-engine`
so the repo owns the data on the host (`.gitignore` already excludes `.data/`).

Source: `rivet-dev/rivet` GitHub repo,
`self-host/compose/prod-file-system/docker-compose.yml` and
`self-host/compose/template/src/services/edge/rivet-engine.ts` (the latter is the
config-generator source that documents the `guard` port 6420 / `api_peer` port 6421
split and confirms `auth.admin_token` as the config field name).
https://github.com/rivet-dev/rivet/blob/main/self-host/compose/prod-file-system/docker-compose.yml

## Health / hello surface

The engine has no documented top-level health path on the public port (6420) — hitting
`/` there 308-redirects to `/ui/` (the web inspector), which is sufficient proof the
HTTP server is up. The engine's own official self-host example checks health via
`curl -f http://127.0.0.1:6421/health` (the internal `api_peer` port) from inside the
container — that's what this repo's compose healthcheck reuses. 6421 is not published
to the host since nothing outside the container needs to reach it; the healthcheck
runs inside the container's network namespace.

Doc URLs consulted (via `rivet.dev/docs` WebFetch, which only returns partial
summaries per page, and directly via `gh api`/`gh search` against `rivet-dev/rivet`
which was far more reliable and load-bearing for this bring-up):
- https://rivet.dev/docs/self-hosting
- https://rivet.dev/docs/self-hosting/docker-compose
- https://rivet.dev/docs/self-hosting/docker-container
- https://rivet.dev/docs/self-hosting/configuration
- https://rivet.dev/docs/general/environment-variables
- https://rivet.dev/docs/general/http-server
- https://rivet.dev/docs/clients/javascript
- https://rivet.dev/docs/actors/quickstart/backend
- https://github.com/rivet-dev/rivet (monorepo — `rivetkit` itself is not a standalone
  repo; it lives as `rivetkit-typescript` inside `rivet-dev/rivet`. `rivet-dev/rivetkit`
  redirects to an unrelated repo, `rivet-dev/agentos` — do not use that name.)
- https://github.com/rivet-dev/rivet/tree/main/self-host/compose/prod-file-system
- https://github.com/rivet-dev/rivet/blob/main/docker/engine/Dockerfile (confirms the
  published image's ENTRYPOINT is `/usr/bin/rivet-engine` with default `CMD ["start"]`,
  so no `command:` override is needed in compose.yaml)
- https://github.com/rivet-dev/rivet/tree/main/examples/hello-world (actor/registry
  code shape: `actor({state, actions})`, `setup({use})`, `registry.start()`)

## Registry / runner API shape

```ts
// src/actors/hello.ts
import { actor } from "rivetkit";
export const hello = actor({
  state: { count: 0 },
  actions: {
    increment: (c) => { c.state.count += 1; return c.state.count; },
    get: (c) => c.state.count,
  },
});

// src/registry.ts
import { setup } from "rivetkit";
import { hello } from "./actors/hello";
export const registry = setup({ use: { hello } });
registry.start();
```

`registry.start()` reads `RIVET_ENDPOINT` from the environment automatically (bun
loads `.env` on `bun run` with no extra flag) and connects to the engine as a runner
in "Engine - Serverful" mode — confirmed by the process's own startup banner:
`RivetKit 2.3.10 (Engine - Serverful) / Endpoint: http://localhost:6420/`.

## Verified, not just documented

Confirmed empirically (this was NOT explicit in any doc page fetched): the bun runner
process does not need to be restarted when `docker compose restart cairn-engine` runs
— it holds/reconnects its own connection to the engine, and durable actor state
(stored engine-side under the filesystem driver) survives the restart untouched. This
is the load-bearing fact behind `scripts/restart-proof.sh` only restarting the engine
container, never the registry process.

## Deviations from the brief

- None on scope. One naming choice: the counter action is named `get()` per the
  brief's exact spec (`increment()` and `get()`), not `getCount()` as the upstream
  `examples/hello-world` sample names it — noting this since it's the only place this
  repo's actor code diverges from the upstream example it was modeled on.
- `tsconfig.json` omits the `jsx`/`dom`/`vite` bits present in the upstream example's
  tsconfig since this repo has no frontend — kept it to what `src/**` and
  `scripts/**` actually need.

## Not independently verified

- Whether `RIVET__FILE_SYSTEM__PATH` is the only variable needed to force the
  filesystem driver (vs. it being the default already) — the `prod-file-system`
  upstream example sets it explicitly and this repo mirrors that; did not test
  omitting it.
- Long-term behavior under `RIVETKIT_STORAGE_PATH` (a client-side/local-driver var
  documented separately) was not exercised — this repo runs entirely in
  "Engine - Serverful" mode against the real engine, so that variable is not in play
  here, but a future worker should not assume it does nothing.
