// Real engine, no mocks (per _shared-contract.md's hard laws). This file is
// its own self-contained dev registry — `setup({ use: { gate } })` — per the
// shared contract's rule that workers never touch src/registry.ts.
//
// Requires: docker compose engine healthy on RIVET_ENDPOINT (default
// http://localhost:6420, .env-loaded by bun automatically) and `herdr` on
// PATH for the doorbell suite. Every trajectory used here is a fresh
// crypto.randomUUID()-suffixed key so tests never collide with each other,
// with other workers' actors, or across repeated runs.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "rivetkit/client";
import { createDevRegistry, type DevRegistry } from "./dev-registry";

// Own registry/connection (own beforeAll/afterAll lifecycle), but declaring
// the full actor-type union (see tests/dev-registry.ts) -- fixes the
// cross-registry actor-wake routing trap at CI-exact suite scale.
const registry = createDevRegistry();
type GateClient = ReturnType<typeof createClient<DevRegistry>>;
let client: GateClient;

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<DevRegistry>(process.env.RIVET_ENDPOINT ?? "http://localhost:6420");
});

afterAll(async () => {
	await registry.shutdown();
});

type GateHandle = ReturnType<GateClient["gate"]["getOrCreate"]>;

// Bounded readiness wait — tolerated by the hard laws ("a bounded readiness
// wait inside a test script"); the actor/queue suspension itself never polls.
async function waitForOpenCount(
	handle: GateHandle,
	n: number,
	timeoutMs = 5000,
): Promise<any[]> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const open = await handle.open();
		if (open.length >= n) return open;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error(`timed out waiting for >=${n} open question(s)`);
}

function trajectory(label: string): string {
	return `gate-test-${label}-${crypto.randomUUID()}`;
}

describe("gate: nQ ask/answer suspend-resume", () => {
	test("ask suspends until answer resumes it with no polling", async () => {
		const traj = trajectory("basic");
		const handle = client.gate.getOrCreate([traj]);

		const askPromise = handle.ask({
			star: "star-a",
			topic: "t1",
			question: "what is 2+2?",
		});

		const open = await waitForOpenCount(handle, 1);
		expect(open).toHaveLength(1);
		expect(open[0].question).toBe("what is 2+2?");
		expect(open[0].star).toBe("star-a");
		expect(String(open[0].id)).toStartWith(`${traj}::`);

		const answerResult = await handle.answer({
			questionId: open[0].id,
			answer: "4",
			answeredBy: "star-b",
		});
		expect(answerResult.answer).toBe("4");
		expect(answerResult.answeredBy).toBe("star-b");

		const askResult = await askPromise;
		expect(askResult).toEqual(answerResult);

		expect(await handle.open()).toHaveLength(0);
	});

	test("two concurrent asks on the same trajectory resolve independently, out of order", async () => {
		const traj = trajectory("concurrent");
		const handle = client.gate.getOrCreate([traj]);

		const ask1 = handle.ask({ star: "star-a", topic: "t1", question: "q1?" });
		const ask2 = handle.ask({ star: "star-c", topic: "t1", question: "q2?" });

		const open = await waitForOpenCount(handle, 2);
		const q1 = open.find((o) => o.question === "q1?");
		const q2 = open.find((o) => o.question === "q2?");
		expect(q1).toBeDefined();
		expect(q2).toBeDefined();

		// Answer the second question first — proves ordering is per-question,
		// not FIFO-locked.
		await handle.answer({ questionId: q2.id, answer: "a2", answeredBy: "star-b" });
		expect(await handle.open()).toHaveLength(1);
		await handle.answer({ questionId: q1.id, answer: "a1", answeredBy: "star-b" });

		const [res1, res2] = await Promise.all([ask1, ask2]);
		expect(res1.answer).toBe("a1");
		expect(res2.answer).toBe("a2");
		expect(await handle.open()).toHaveLength(0);
	});

	test("two trajectories are provably isolated", async () => {
		const trajA = trajectory("iso-a");
		const trajB = trajectory("iso-b");
		const handleA = client.gate.getOrCreate([trajA]);
		const handleB = client.gate.getOrCreate([trajB]);

		const askA = handleA.ask({ star: "star-a", topic: "t", question: "qa?" });
		const openA = await waitForOpenCount(handleA, 1);

		expect(await handleB.open()).toHaveLength(0);

		await expect(
			handleB.answer({
				questionId: openA[0].id,
				answer: "wrong",
				answeredBy: "star-x",
			}),
		).rejects.toBeTruthy();

		const resultA = await handleA.answer({
			questionId: openA[0].id,
			answer: "correct",
			answeredBy: "star-b",
		});
		expect((await askA).answer).toBe("correct");
		expect(resultA.answer).toBe("correct");
	});

	test("open() bookkeeping reflects exactly the unanswered set", async () => {
		const traj = trajectory("bookkeeping");
		const handle = client.gate.getOrCreate([traj]);

		expect(await handle.open()).toHaveLength(0);

		const ask1 = handle.ask({ star: "star-a", topic: "t", question: "first?" });
		await waitForOpenCount(handle, 1);
		const ask2 = handle.ask({ star: "star-a", topic: "t", question: "second?" });
		const open2 = await waitForOpenCount(handle, 2);
		expect(open2.map((o) => o.question).sort()).toEqual(["first?", "second?"]);

		await handle.answer({
			questionId: open2.find((o) => o.question === "first?").id,
			answer: "1",
			answeredBy: "star-b",
		});
		const openAfterOne = await handle.open();
		expect(openAfterOne).toHaveLength(1);
		expect(openAfterOne[0].question).toBe("second?");

		await handle.answer({
			questionId: openAfterOne[0].id,
			answer: "2",
			answeredBy: "star-b",
		});
		await Promise.all([ask1, ask2]);
		expect(await handle.open()).toHaveLength(0);
	});
});

describe("gate: herdr doorbell", () => {
	test(
		"notification fires <=1s after ask; bridge exits cleanly with no orphan",
		async () => {
			const traj = trajectory("doorbell");
			const doorbellPath = new URL("../src/herdr/doorbell.ts", import.meta.url)
				.pathname;
			const bridge = Bun.spawn(["bun", doorbellPath, traj], {
				stdout: "pipe",
				stderr: "pipe",
			});

			const reader = bridge.stdout.getReader();
			const decoder = new TextDecoder();
			let buf = "";
			// A single in-flight `reader.read()` re-raced against a timeout each
			// iteration — NOT a fresh `reader.read()` per iteration. Streams only
			// deliver each chunk to one read() call; racing a *new* read() every
			// tick and discarding the loser on timeout silently drops whichever
			// chunk lands on an abandoned call (verified this session: the
			// bridge's "ready" line was being consumed by an orphaned read() no
			// one was still awaiting).
			let pendingRead: ReturnType<typeof reader.read> | null = null;

			async function readUntil(
				pred: (line: any) => boolean,
				timeoutMs = 5000,
			): Promise<any> {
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
						// biome-ignore lint: straightforward line split
						while ((idx = buf.indexOf("\n")) >= 0) {
							const line = buf.slice(0, idx);
							buf = buf.slice(idx + 1);
							if (!line.trim()) continue;
							// The child's stdout also carries rivetkit's own
							// `level=warn ...` logger lines (not JSON) — this
							// bridge's own log lines are the only JSON among them.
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
				await readUntil((l) => l.kind === "ready");

				const handle = client.gate.getOrCreate([traj]);
				const pane = process.env.HERDR_PANE_ID;
				const t0 = Date.now();
				const askPromise = handle.ask({
					star: "star-a",
					topic: "t1",
					question: "ship it?",
					options: pane ? { pane } : undefined,
				});

				const openedLine = await readUntil((l) => l.kind === "opened");
				const latencyMs = Date.parse(openedLine.ts) - t0;
				expect(latencyMs).toBeLessThanOrEqual(1000);
				expect(latencyMs).toBeGreaterThanOrEqual(0);

				const open = await waitForOpenCount(handle, 1);
				await handle.answer({
					questionId: open[0].id,
					answer: "yes",
					answeredBy: "star-b",
				});
				await askPromise;
				await readUntil((l) => l.kind === "answered");
			} finally {
				bridge.kill();
				await bridge.exited;
			}

			// pgrep evidence: no orphaned bridge process for this trajectory.
			let stillAlive = "";
			for (let i = 0; i < 20; i++) {
				const pgrep = Bun.spawnSync(["pgrep", "-f", `doorbell.ts ${traj}`]);
				stillAlive = pgrep.stdout.toString().trim();
				if (!stillAlive) break;
				await new Promise((r) => setTimeout(r, 50));
			}
			expect(stillAlive).toBe("");
		},
		15000,
	);
});

describe("gate: answered via the `cairn answer` CLI verb", () => {
	// Regression coverage for the WS-F acceptance report's 3b fix: answer.ts
	// now dispatches on id shape (2-part -> gate, 3-part -> orchestrator).
	// This locks down that the pre-existing 2-part gate.ts path still works,
	// spawned as a real subprocess (not a direct import call) to exercise the
	// exact thing an operator runs.
	test("a plain 2-part questionId is still resolved by `cairn answer`", async () => {
		const traj = trajectory("cli-answer");
		const handle = client.gate.getOrCreate([traj]);

		const askPromise = handle.ask({ star: "star-a", topic: "t1", question: "ship it?" });
		const open = await waitForOpenCount(handle, 1);
		const questionId = open[0].id as string;
		expect(questionId.split("::")).toHaveLength(2);

		const answerPath = new URL("../src/cli/verbs/answer.ts", import.meta.url).pathname;
		const proc = Bun.spawn(["bun", answerPath, questionId, "yes", "--by", "ws-i-test"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, , code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(JSON.parse(stdout.trim()).answer).toBe("yes");

		const askResult = await askPromise;
		expect(askResult.answer).toBe("yes");
		expect(await handle.open()).toHaveLength(0);
	});
});
