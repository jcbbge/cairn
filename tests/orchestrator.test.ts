// Real engine, no mocks (per _shared-contract.md's hard laws). Uses the
// suite-wide shared dev registry (tests/dev-registry.ts) — fixes the
// cross-registry actor-wake routing trap at CI-exact suite scale (see that
// file's own comment). This file needs orchestrator, telemetry, nebula
// (trace subscriptions), and gate (doorbell coverage test), all of which
// the shared registry declares.
//
// Every trajectory is a fresh crypto.randomUUID()-suffixed key so tests
// never collide with each other or with other workstreams' traffic.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "rivetkit/client";
import { getActiveStarIds } from "../src/adapter/star";
import { createDevRegistry, type DevRegistry } from "./dev-registry";

// Own registry/connection (own beforeAll/afterAll lifecycle), but declaring
// the full actor-type union (see tests/dev-registry.ts) -- fixes the
// cross-registry actor-wake routing trap at CI-exact suite scale.
const registry = createDevRegistry();
const ENDPOINT = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";

type CairnClient = ReturnType<typeof createClient<DevRegistry>>;
let client: CairnClient;

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<DevRegistry>(ENDPOINT);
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

// Durable-read-based wait, tolerant of transient connection resets (observed
// empirically at CI-exact suite scale: the self-hosted engine's own
// websockets can reset — "Connection reset without closing handshake" in
// its own logs — under the sustained connection churn of a full `bun test`
// run, well before any restart-survival test ever runs). A single failed
// read must never abort the wait; it just retries within the bound, exactly
// like the restart-survival test's own original `waitForTrace` already did
// for docker restarts specifically — generalized here since the same
// reset can now happen without any restart at all. Deliberately reads
// nebula's durable store directly rather than relying on a live push
// subscription for the whole test's duration: a subscription established
// once at test start is not trusted to survive a mid-test reset either.
function waitForDurableTrace(
	trajectory: string,
	pred: (t: any) => boolean,
	timeoutMs = 60_000,
): Promise<any> {
	const nebulaHandle = client.nebula.getOrCreate([trajectory]);
	const deadline = Date.now() + timeoutMs;
	return (async () => {
		for (;;) {
			try {
				const found = (await nebulaHandle.read({ topic: trajectory, limit: 200 })).find(pred);
				if (found) return found;
			} catch {
				// transient connection reset/wake retry — tolerated, just retry
			}
			if (Date.now() > deadline) {
				throw new Error(`waitForDurableTrace: timed out after ${timeoutMs}ms`);
			}
			await new Promise((r) => setTimeout(r, 250));
		}
	})();
}

async function readDurableTraces(trajectory: string): Promise<any[]> {
	const nebulaHandle = client.nebula.getOrCreate([trajectory]);
	const deadline = Date.now() + 15_000;
	for (;;) {
		try {
			return await nebulaHandle.read({ topic: trajectory, limit: 200 });
		} catch (err) {
			if (Date.now() > deadline) throw err;
			await new Promise((r) => setTimeout(r, 250));
		}
	}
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

			const handle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
				createWithInput: plan,
			});
			await waitForReady(handle);

			const gateOpen = await waitForDurableTrace(trajectory, (t) => marker(t) === "orchestrator:gate-open");
			const gateId = JSON.parse(gateOpen.body).gateId as string;
			expect(gateId).toStartWith(`${trajectory}::0::`);

			const answerResult = await handle.answer({
				gateId,
				answer: "yes",
				answeredBy: "test",
			});
			expect(answerResult.answer).toBe("yes");

			const planDone = await waitForDurableTrace(
				trajectory,
				(t) => t.kind === "done" && marker(t) === "orchestrator:plan-done",
				90_000,
			);
			expect(planDone).toBeDefined();

			const allTraces = await readDurableTraces(trajectory);
			const waveStarts = allTraces.filter((t) => marker(t) === "orchestrator:wave-start");
			expect(waveStarts.length).toBe(2);
			const waveDones = allTraces.filter((t) => marker(t) === "orchestrator:wave-done");
			expect(waveDones.length).toBe(2);

			const telemetryHandle = client.telemetry.getOrCreate(["telemetry", trajectory]);
			const summary = await telemetryHandle.summary();
			expect(summary.length).toBeGreaterThan(0);
			expect(summary.some((s: { tokens: number; costUsd: number }) => s.tokens > 0)).toBe(true);

			expect(getActiveStarIds()).toEqual([]);
		},
		120_000,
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
			// directly (waitForDurableTrace/readDurableTraces, bounded-retried)
			// rather than relying on a push subscription established before
			// the restart.
			const handle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
				createWithInput: plan,
			});
			await waitForReady(handle);

			const gateOpen = await waitForDurableTrace(trajectory, (t) => marker(t) === "orchestrator:gate-open");
			const gateId = JSON.parse(gateOpen.body).gateId as string;

			const before = await readDurableTraces(trajectory);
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

			const planDone = await waitForDurableTrace(
				trajectory,
				(t) => t.kind === "done" && marker(t) === "orchestrator:plan-done",
				90_000,
			);
			expect(planDone).toBeDefined();

			// The load-bearing assertion: wave 0's step is cached, never re-run.
			const after = await readDurableTraces(trajectory);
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
		200_000,
	);
});

// Regression coverage for the WS-F acceptance report's 3b finding: an
// orchestrator gate rang no doorbell, set no pane token, and had no CLI verb
// that could release it (only the standalone scripts/release-orchestrator-
// gate.ts helper worked). This exercises the real fix end-to-end: a real
// doorbell bridge started with --orchestrator, a real herdr pane token (when
// HERDR_PANE_ID is set — it is, in this session's own pane), and the
// unified `cairn answer` CLI verb (spawned as a real subprocess, matching
// how an operator would actually invoke it) releasing a 3-part gateId.
async function getPaneToken(pane: string, key: string): Promise<string | undefined> {
	const proc = Bun.spawnSync(["herdr", "pane", "list"], { stdout: "pipe", stderr: "pipe" });
	const out = proc.stdout.toString();
	const parsed = JSON.parse(out);
	const panes: any[] = parsed?.result?.panes ?? [];
	const found = panes.find((p) => p.pane_id === pane);
	return found?.tokens?.[key];
}

// setQuestionToken/clearQuestionToken (src/herdr/tokens.ts) are fire-and-
// forget from doorbell.ts's event handler (`void setQuestionToken(...)`) —
// the doorbell's own JSON log line lands before the spawned `herdr pane
// report-metadata` subprocess necessarily completes, so checking the token
// immediately after reading the log line is a real race. A bounded wait
// (tolerated by the hard laws inside test scripts) resolves it.
async function waitForPaneToken(
	pane: string,
	key: string,
	present: boolean,
	timeoutMs = 10_000,
): Promise<string | undefined> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const token = await getPaneToken(pane, key);
		if (present ? token !== undefined : token === undefined) return token;
		if (Date.now() > deadline) {
			throw new Error(`waitForPaneToken: timed out waiting for token "${key}" ${present ? "to appear" : "to clear"}`);
		}
		await new Promise((r) => setTimeout(r, 100));
	}
}

describe("orchestrator: doorbell coverage + `cairn answer` CLI (fixes the WS-F 3b finding)", () => {
	test(
		"an orchestrator gate rings the doorbell, sets+clears the pane token, and is released by plain `cairn answer <3-part-id>`",
		async () => {
			const trajectory = uniqueTrajectory("doorbell-cli");
			const pane = process.env.HERDR_PANE_ID;
			const plan = {
				trajectory,
				herdrPaneId: pane,
				waves: [
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: one" }] },
					{ stars: [{ agent: "pi" as const, prompt: "reply with exactly: two" }] },
				],
			};

			// Create (and wait ready) the orchestrator actor BEFORE starting the
			// doorbell bridge — required, not just tidy: unlike gate.ts, the
			// orchestrator actor's createState needs real OrchestratorInput,
			// and rivetkit's client has no read-only "connect only if it already
			// exists" accessor (getOrCreate creates on ANY call, including
			// .connect(), if the actor is missing). Starting the bridge first
			// would race the bridge's own getOrCreate against this one and can
			// create the actor with undefined input first — reproduced
			// empirically this session (`undefined is not an object (evaluating
			// 'input.trajectory')`) before this ordering fix. Wave 0 spawning a
			// real star leaves plenty of window to start the bridge before the
			// gate actually opens.
			const handle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
				createWithInput: plan,
			});
			await waitForReady(handle);

			const doorbellPath = new URL("../src/herdr/doorbell.ts", import.meta.url).pathname;
			const bridge = Bun.spawn(["bun", doorbellPath, trajectory, "--orchestrator"], {
				stdout: "pipe",
				stderr: "pipe",
			});

			const reader = bridge.stdout.getReader();
			const decoder = new TextDecoder();
			let buf = "";
			// One in-flight read() re-raced against a timeout each iteration, per
			// tests/gate.test.ts's own doorbell test — a fresh read() per
			// iteration silently drops whichever chunk lands on an abandoned call.
			let pendingRead: ReturnType<typeof reader.read> | null = null;
			async function readUntil(pred: (line: any) => boolean, timeoutMs = 20_000): Promise<any> {
				const deadline = Date.now() + timeoutMs;
				while (Date.now() < deadline) {
					if (!pendingRead) pendingRead = reader.read();
					const remaining = deadline - Date.now();
					const timedOut = Symbol("timeout");
					const result = await Promise.race([
						pendingRead,
						new Promise<typeof timedOut>((resolve) =>
							setTimeout(() => resolve(timedOut), Math.min(50, Math.max(remaining, 0))),
						),
					]);
					if (result === timedOut) continue;
					pendingRead = null;
					const { value, done } = result as { value?: Uint8Array; done: boolean };
					if (value) {
						buf += decoder.decode(value, { stream: true });
						let idx: number;
						while ((idx = buf.indexOf("\n")) >= 0) {
							const line = buf.slice(0, idx);
							buf = buf.slice(idx + 1);
							if (!line.trim()) continue;
							let parsed: any;
							try {
								parsed = JSON.parse(line);
							} catch {
								continue;
							}
							if (pred(parsed)) return parsed;
						}
					}
					if (done) break;
				}
				throw new Error("timed out waiting for expected doorbell log line");
			}

			try {
				await readUntil((l) => l.kind === "ready" && l.orchestrator === true);

				const openedLine = await readUntil((l) => l.kind === "orchestrator_gate_opened");
				const gateId = openedLine.id as string;
				expect(gateId).toStartWith(`${trajectory}::0::`);
				expect(gateId.split("::")).toHaveLength(3);

				if (pane) {
					const token = await waitForPaneToken(pane, "q", true);
					expect(token).toBeDefined();
				}

				// The fix under test: released via the unified CLI verb — the same
				// one `cairn answer` uses for gate.ts's own 2-part ids — not the
				// standalone release-orchestrator-gate.ts helper WS-F had to reach
				// for because no CLI verb could address this gate at all.
				const answerPath = new URL("../src/cli/verbs/answer.ts", import.meta.url).pathname;
				const answerProc = Bun.spawn(["bun", answerPath, gateId, "yes", "--by", "ws-i-test"], {
					stdout: "pipe",
					stderr: "pipe",
				});
				const [stdout, , code] = await Promise.all([
					new Response(answerProc.stdout).text(),
					new Response(answerProc.stderr).text(),
					answerProc.exited,
				]);
				expect(code).toBe(0);
				const answerResult = JSON.parse(stdout.trim());
				expect(answerResult.answer).toBe("yes");

				await readUntil((l) => l.kind === "orchestrator_gate_answered");

				if (pane) {
					const tokenAfter = await waitForPaneToken(pane, "q", false);
					expect(tokenAfter).toBeUndefined();
				}

				const planDone = await waitForDurableTrace(
					trajectory,
					(t) => t.kind === "done" && marker(t) === "orchestrator:plan-done",
					90_000,
				);
				expect(planDone).toBeDefined();

				const allTraces = await readDurableTraces(trajectory);
				const waveDones = allTraces.filter((t) => marker(t) === "orchestrator:wave-done");
				expect(waveDones.length).toBe(2);
			} finally {
				bridge.kill();
				await bridge.exited;
			}

			// pgrep evidence: no orphaned doorbell bridge for this trajectory.
			let stillAlive = "";
			for (let i = 0; i < 20; i++) {
				const pgrep = Bun.spawnSync(["pgrep", "-f", `doorbell.ts ${trajectory}`]);
				stillAlive = pgrep.stdout.toString().trim();
				if (!stillAlive) break;
				await new Promise((r) => setTimeout(r, 50));
			}
			expect(stillAlive).toBe("");
		},
		150_000,
	);
});
