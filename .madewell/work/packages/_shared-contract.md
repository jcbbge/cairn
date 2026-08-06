# Cairn fan-out — shared contract (referenced by every WS brief; coordinator-owned)

## Trace schema (THE contract — changes require coordinator sign-off)

```ts
type Trace = {
  id: string;        // unique
  ts: string;        // ISO8601
  star: string;      // who emitted
  topic: string;     // trail key
  kind: "trace" | "claim" | "finding" | "done";
  body: string;      // <10KB; large artifacts go to files under artifacts/ with the trace carrying the path
  weight: number;    // decays on an alarm; below-floor traces move to compost (retained, queryable)
};
```

nQ: `ask(topic, question, options?) → {answer, answeredBy, ts}` — the asker suspends
until answered; question and answer are mirrored as traces on the topic.

Actor keying: string arrays `["nebula", <trajectory>]`, `["gate", <trajectory>]`.
Two trajectories must be provably isolated. Everything user-visible is prefixed `cairn-`.

## Partition map (all four workers, simultaneous)

| Worker | Owns (touch ONLY these) |
|---|---|
| WS-B | `src/schema.ts`, `src/actors/nebula.ts`, `tests/nebula.test.ts`, `scripts/bench-nebula.ts`, `.madewell/work/reports/ws-b-notes.md` |
| WS-C | `src/actors/gate.ts`, `src/herdr/**`, `src/cli/verbs/ask.ts`, `src/cli/verbs/answer.ts`, `tests/gate.test.ts`, `.madewell/work/reports/ws-c-notes.md` |
| WS-D | `src/adapter/**`, `scripts/smoke-sandbox-agent.ts`, `tests/adapter.test.ts`, `package.json` + `bun.lock` (dep adds ONLY — sole owner), `.madewell/work/reports/ws-d-notes.md` |
| WS-E | `src/cli/index.ts`, `src/cli/verbs/{emit,read,watch,lines,status}.ts`, `.madewell/work/reports/ws-e-notes.md` |

Coordinator-owned (NO worker touches): `src/registry.ts`, `README.md`, `compose.yaml`,
`.madewell/` state files, everything else. Workers needing a dep (except WS-D) note it in
their report; the coordinator adds it at merge. Workers needing their actor served run a
self-contained dev registry inside their own test/bench files
(`setup({ use: { <their actor> } }).start()` in a file they own) — never edit
`src/registry.ts`.

## CLI verb-module contract (WS-C and WS-E, identical)

Each verb lives in its own file under `src/cli/verbs/` and exports:

```ts
export default {
  name: "emit",                     // the verb
  description: "one line",
  run: async (args: string[]): Promise<number> => { /* exit code */ },
};
// Directly executable for standalone testing:
if (import.meta.main) process.exit(await (module default).run(Bun.argv.slice(2)));
```

Every verb honors `RIVET_ENDPOINT` / `RIVET_TOKEN` / `RIVET_NAMESPACE` env. WS-E's
`index.ts` wires its own five verbs statically; the coordinator wires WS-C's ask/answer
into it at merge.

## Hard laws (grep-gated at acceptance)

- NO star-to-star RPC anywhere in star-side code — coordination is traces only.
- NO polling loops anywhere in the repo (a bounded readiness wait inside a test script
  is tolerated; `while true … sleep` anywhere else is not). Suspension comes from queue
  request/reply and alarms, never sleep-loops.
- NO MOCKS in tests — everything runs against the real engine (`compose.yaml`, already
  running) and the real runner.
- Workers never commit, never push, never write outside their partition, never write
  outside `/Users/jrg/cairn/`.
