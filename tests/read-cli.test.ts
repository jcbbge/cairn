// Regression test for the WS-F acceptance report's "since/sinceTs mismatch"
// finding: src/cli/verbs/read.ts built its filter as `{since}` while
// src/actors/nebula.ts's ReadQuery expects `sinceTs` -- `cairn read --since
// ...` silently did nothing (no error, the filter just never applied). Real
// engine, no mocks, per _shared-contract.md's hard laws. Own registry/
// connection (own beforeAll/afterAll lifecycle), declaring the full
// actor-type union (see tests/dev-registry.ts) — fixes the cross-registry
// actor-wake routing trap at CI-exact suite scale.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "rivetkit/client";
import readVerb from "../src/cli/verbs/read";
import { createDevRegistry, type DevRegistry } from "./dev-registry";

const registry = createDevRegistry();
type CairnClient = ReturnType<typeof createClient<DevRegistry>>;
let client: CairnClient;

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<DevRegistry>(process.env.RIVET_ENDPOINT ?? "http://localhost:6420");
});

afterAll(async () => {
	await registry.shutdown();
});

function uniqueTrajectory(label: string): string {
	return `read-cli-test-${label}-${crypto.randomUUID()}`;
}

/** Runs the real `read` verb in-process, capturing its stdout JSON lines
 * (one trace per `console.log` call) instead of the process's real stdout —
 * exercises the exact same code path a `cairn read` subprocess would run.
 * `console.log` is a process-global, and at CI-exact suite scale another
 * file's own async setup (e.g. rivetkit's own startup banner) can log
 * through this exact same global while this override is active — observed
 * empirically as a `JSON.parse` crash on an unrelated, non-trace log line.
 * Anything that isn't a single string argument shaped like a trace line is
 * forwarded to the real console.log unchanged, never force-parsed. */
async function runRead(args: string[]): Promise<{ code: number; traces: any[] }> {
	const traces: any[] = [];
	const originalLog = console.log;
	console.log = (...msgArgs: unknown[]) => {
		if (msgArgs.length === 1 && typeof msgArgs[0] === "string") {
			try {
				traces.push(JSON.parse(msgArgs[0]));
				return;
			} catch {
				// not a trace line -- fall through to the real console.log below
			}
		}
		originalLog(...msgArgs);
	};
	try {
		const code = await readVerb.run(args);
		return { code, traces };
	} finally {
		console.log = originalLog;
	}
}

/** Bounded retry (tolerated by the hard laws inside test scripts) around the
 * real read verb: at CI-exact suite scale the self-hosted engine's own
 * websockets can reset transiently under sustained connection churn (its own
 * logs show "Connection reset without closing handshake"), which can surface
 * here as a real but momentarily-empty read of an actor that was just
 * written to moments earlier. Retries the exact same call — the assertion
 * itself, further below, is never weakened, only given room to observe a
 * consistent result. */
async function runReadUntil(
	args: string[],
	pred: (traces: any[]) => boolean,
	timeoutMs = 15_000,
): Promise<{ code: number; traces: any[] }> {
	const deadline = Date.now() + timeoutMs;
	let last: { code: number; traces: any[] } = { code: 1, traces: [] };
	for (;;) {
		last = await runRead(args);
		if (pred(last.traces)) return last;
		if (Date.now() > deadline) return last;
		await new Promise((r) => setTimeout(r, 250));
	}
}

describe("cairn read --since (fixes the since/sinceTs field-name mismatch)", () => {
	test("--since actually filters; traces at/before the cutoff are excluded", async () => {
		const trajectory = uniqueTrajectory("since");
		const handle = client.nebula.getOrCreate([trajectory]);

		await handle.emit({ star: "a", topic: trajectory, kind: "trace", body: "first" });
		await new Promise((r) => setTimeout(r, 30));
		const cutoff = new Date().toISOString();
		await new Promise((r) => setTimeout(r, 30));
		await handle.emit({ star: "a", topic: trajectory, kind: "trace", body: "second" });

		const unfiltered = await runReadUntil([trajectory], (t) => t.length >= 2);
		expect(unfiltered.code).toBe(0);
		expect(unfiltered.traces.map((t) => t.body)).toEqual(["first", "second"]);

		const sinced = await runReadUntil([trajectory, "--since", cutoff], (t) => t.length >= 1);
		expect(sinced.code).toBe(0);
		expect(sinced.traces.map((t) => t.body)).toEqual(["second"]);
	}, 20_000);
});
