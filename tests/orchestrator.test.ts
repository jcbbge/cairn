// Real engine, no mocks (per _shared-contract.md's hard laws). Self-contained
// dev registry per the shared contract: this file's own runner serves
// orchestrator + telemetry (the two actor types WS-H owns) AND also declares
// the already-landed `nebula` (imported, never modified) — empirically
// required: with only {orchestrator, telemetry} declared, the engine still
// routed some nebula actor-wake attempts to this runner (observed
// `not_registered: Actor factory 'nebula' is not registered.` even though
// the coordinator's persistent runner also serves it), so this runner must
// be able to serve every actor type its own trajectories touch.
//
// Every trajectory is a fresh crypto.randomUUID()-suffixed key so tests
// never collide with each other or with other workstreams' traffic.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { orchestrator } from "../src/actors/orchestrator";
import { telemetry } from "../src/actors/telemetry";
import { nebula } from "../src/actors/nebula";
import { getActiveStarIds } from "../src/adapter/star";

const registry = setup({ use: { orchestrator, telemetry, nebula } });
type CairnClient = ReturnType<typeof createClient<typeof registry>>;
let client: CairnClient;
let nebulaClient: CairnClient;

const ENDPOINT = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<typeof registry>(ENDPOINT);
	nebulaClient = client;
});

afterAll(async () => {
	await registry.shutdown();
});

function uniqueTrajectory(label: string): string {
	return `orch-test-${label}-${crypto.randomUUID()}`;
}

function marker(trace: { body: string }): string | undefined {
	try {
		return JSON.parse(trace.body)?.marker;
	} catch {
		return undefined;
	}
}

function waitFor<T>(
	arr: T[],
	pred: (x: T) => boolean,
	timeoutMs = 30_000,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const deadline = Date.now() + timeoutMs;
		const check = () => {
			const found = arr.find(pred);
			if (found) {
				resolve(found);
				return;
			}
			if (Date.now() > deadline) {
				reject(new Error(`waitFor: timed out after ${timeoutMs}ms`));
				return;
			}
			setTimeout(check, 50);
		};
		check();
	});
}

// Bounded readiness wait (tolerated by the hard laws) — the actor/runner
// needs a moment to be reachable, especially right after creation or right
// after an engine restart.
async function waitForReady(
	handle: { openGates: () => Promise<unknown> },
	attempts = 80,
	delayMs = 250,
): Promise<void> {
	let lastErr: unknown;
	for (let i = 0; i < attempts; i++) {
		try {
			await handle.openGates();
			return;
		} catch (err) {
			lastErr = err;
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	}
	throw new Error(`orchestrator actor did not become ready: ${String(lastErr)}`);
}

async function waitForEngineHealthy(timeoutMs = 60_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(`${ENDPOINT}/health`);
			if (res.ok) return;
		} catch {
			// engine mid-restart; keep waiting
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error("engine did not report healthy in time");
}

function subscribeToTrajectory(trajectory: string): {
	traces: any[];
	conn: { dispose: () => Promise<void> };
} {
	const traces: any[] = [];
	const handle = nebulaClient.nebula.getOrCreate([trajectory]);
	const conn = handle.connect();
	conn.on("trace", (trace: any) => traces.push(trace));
	return { traces, conn };
}

describe("orchestrator: two-wave plan with a real human gate", () => {
	test(
		"gate pause is released by answer(); wave 2 runs; telemetry records usage; zero orphans",
		async () => {
			const trajectory = uniqueTrajectory("demo");
			const plan = {
				trajectory,
				waves: [
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: one" }] },
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: two" }] },
				],
			};

			// Subscribe BEFORE creating the orchestrator, so no early trace (the
			// subscribe-before-trigger ordering `src/cli/verbs/ask.ts` uses) is missed.
			const { traces, conn } = subscribeToTrajectory(trajectory);
			await new Promise((r) => setTimeout(r, 250));

			const handle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
				createWithInput: plan,
			});
			await waitForReady(handle);

			const gateOpen = await waitFor(traces, (t) => marker(t) === "orchestrator:gate-open");
			const gateId = JSON.parse(gateOpen.body).gateId as string;
			expect(gateId).toStartWith(`${trajectory}::0::`);

			const answerResult = await handle.answer({
				gateId,
				answer: "yes",
				answeredBy: "test",
			});
			expect(answerResult.answer).toBe("yes");

			const planDone = await waitFor(
				traces,
				(t) => t.kind === "done" && marker(t) === "orchestrator:plan-done",
				45_000,
			);
			expect(planDone).toBeDefined();

			const waveStarts = traces.filter((t) => marker(t) === "orchestrator:wave-start");
			expect(waveStarts.length).toBe(2);
			const waveDones = traces.filter((t) => marker(t) === "orchestrator:wave-done");
			expect(waveDones.length).toBe(2);

			const telemetryHandle = client.telemetry.getOrCreate(["telemetry", trajectory]);
			const summary = await telemetryHandle.summary();
			expect(summary.length).toBeGreaterThan(0);
			expect(summary.some((s: { tokens: number; costUsd: number }) => s.tokens > 0)).toBe(true);

			expect(getActiveStarIds()).toEqual([]);

			await conn.dispose();
		},
		60_000,
	);
});

describe("orchestrator: restart survival (the load-bearing proof)", () => {
	test(
		"a mid-plan gate pause outlives a docker compose engine restart; wave 1 never re-executes",
		async () => {
			const trajectory = uniqueTrajectory("restart");
			const plan = {
				trajectory,
				waves: [
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: alpha" }] },
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: beta" }] },
				],
			};

			// A live subscription is not trusted to survive a docker engine
			// restart (empirically: the old connection did not reliably deliver
			// post-restart events even after the client's own reconnect logic
			// ran) — so every assertion here reads nebula's durable store
			// directly (a plain action call, bounded-retried) rather than relying
			// on a push subscription established before the restart.
			const nebulaHandle = client.nebula.getOrCreate([trajectory]);

			async function waitForTrace(
				pred: (t: any) => boolean,
				timeoutMs = 30_000,
			): Promise<any> {
				const deadline = Date.now() + timeoutMs;
				for (;;) {
					const found = (await nebulaHandle.read({ topic: trajectory, limit: 200 })).find(
						pred,
					);
					if (found) return found;
					if (Date.now() > deadline) {
						throw new Error(`waitForTrace: timed out after ${timeoutMs}ms`);
					}
					await new Promise((r) => setTimeout(r, 250));
				}
			}

			const handle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
				createWithInput: plan,
			});
			await waitForReady(handle);

			const gateOpen = await waitForTrace((t) => marker(t) === "orchestrator:gate-open");
			const gateId = JSON.parse(gateOpen.body).gateId as string;

			const before = await nebulaHandle.read({ topic: trajectory, limit: 200 });
			const wave0StartsBefore = before.filter(
				(t: any) => marker(t) === "orchestrator:wave-start",
			).length;
			expect(wave0StartsBefore).toBe(1);
			const wave0DonesBefore = before.filter(
				(t: any) => marker(t) === "orchestrator:wave-done",
			).length;
			expect(wave0DonesBefore).toBe(1);

			// The restart itself — this test is pre-authorized to run it (WS-H is
			// alone in the repo). Board announcement happens out-of-band, from the
			// orchestrating session, immediately before this runs.
			const restart = Bun.spawnSync(["docker", "compose", "restart", "cairn-engine"], {
				cwd: process.cwd(),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(restart.exitCode).toBe(0);

			await waitForEngineHealthy();
			await waitForReady(handle);

			await handle.answer({ gateId, answer: "yes", answeredBy: "test-after-restart" });

			const planDone = await waitForTrace(
				(t) => t.kind === "done" && marker(t) === "orchestrator:plan-done",
				60_000,
			);
			expect(planDone).toBeDefined();

			// The load-bearing assertion: wave 0's step is cached, never re-run.
			const after = await nebulaHandle.read({ topic: trajectory, limit: 200 });
			const wave0StartsAfter = after.filter(
				(t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 0,
			).length;
			expect(wave0StartsAfter).toBe(1);
			const wave1Starts = after.filter(
				(t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 1,
			).length;
			expect(wave1Starts).toBe(1);

			expect(getActiveStarIds()).toEqual([]);
		},
		150_000,
	);
});
