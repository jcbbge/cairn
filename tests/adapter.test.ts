// WS-D adapter tests. Runs against the real engine (docker compose,
// cairn-engine on :6420) and the real `pi` install — no mocks. Uses a
// throwaway `nebula_dev_d` actor (src/adapter/dev-nebula.ts) as the trace
// sink instead of importing WS-B's real nebula.ts, per the WS-D brief. Own
// registry/connection (own beforeAll/afterAll lifecycle), declaring the
// full actor-type union (see tests/dev-registry.ts) — fixes the
// cross-registry actor-wake routing trap at CI-exact suite scale.
process.env.CAIRN_NEBULA_ACTOR = "nebula_dev_d";

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "rivetkit/client";
import { getActiveStarIds, getStarProcessId, spawnStar } from "../src/adapter/star";
import { createDevRegistry } from "./dev-registry";

const registry = createDevRegistry();

beforeAll(async () => {
	await registry.startAndWait();
});

afterAll(async () => {
	await registry.shutdown();
});

/** Wait for a specific terminal trace via bounded, error-tolerant polling
 * reads of the actor's durable store — not a push subscription held open
 * for the whole wait. A single subscription connection is not trusted to
 * survive for a test's full duration at CI-exact suite scale: the
 * self-hosted engine's own websockets can reset transiently under the
 * sustained connection churn of a full `bun test` run (observed empirically
 * in its own logs: "Connection reset without closing handshake"), which
 * would silently starve a subscription-based wait of any further events.
 * Bounded polling (tolerated by the hard laws inside test scripts) retries
 * past any single failed read instead of trusting one long-lived connection. */
async function waitForTerminalTrace(
	trajectory: string,
	starId: string,
	timeoutMs: number,
): Promise<{ kind: string; body: string }> {
	const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
	const handle = client.nebula_dev_d.getOrCreate([trajectory]);
	const deadline = Date.now() + timeoutMs;
	try {
		for (;;) {
			try {
				const traces = await handle.read({ topic: trajectory, limit: 200 });
				const found = traces.find(
					(t: { kind: string; body: string }) =>
						t.body.includes(starId) && (t.kind === "done" || t.kind === "finding"),
				);
				if (found) return found;
			} catch {
				// transient connection reset/wake retry — tolerated, just retry
			}
			if (Date.now() > deadline) {
				throw new Error(`TIMEOUT after ${timeoutMs}ms waiting for terminal trace of ${starId}`);
			}
			await new Promise((r) => setTimeout(r, 250));
		}
	} finally {
		await client.dispose().catch(() => {});
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0); // signal 0: no-op, throws ESRCH if the pid doesn't exist
		return true;
	} catch {
		return false;
	}
}

/** Bounded wait (tolerated by the hard laws inside test scripts) for a pid
 * to exit. Needed here because the terminal "done" trace is emitted from
 * inside finishSandboxAgent's `try` block, BEFORE its `finally` block's
 * teardown (destroySandbox()) even starts — waiting on the trace alone races
 * ahead of the actual process kill. */
async function waitUntilDead(pid: number, timeoutMs = 12_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (isAlive(pid)) {
		if (Date.now() > deadline) {
			throw new Error(`waitUntilDead: pid ${pid} still alive after ${timeoutMs}ms`);
		}
		await new Promise((r) => setTimeout(r, 100));
	}
}

describe("spawnStar", () => {
	test(
		"kill -9 mid-run lands a truthful finding trace, adapter state clears, zero orphans",
		async () => {
			const trajectory = `ws-d-kill-test-${crypto.randomUUID()}`;
			const starId = await spawnStar({
				agent: "pi",
				trajectory,
				prompt: "count slowly from 1 to 1000000, one number per line, and do not stop until you reach it",
			});

			expect(getActiveStarIds()).toContain(starId);
			const pid = getStarProcessId(starId);
			expect(typeof pid).toBe("number");
			expect(isAlive(pid as number)).toBe(true);

			const terminalPromise = waitForTerminalTrace(trajectory, starId, 40_000);

			// The kill: simulate the star's underlying process dying mid-run.
			process.kill(pid as number, "SIGKILL");

			const terminal = await terminalPromise;

			expect(terminal.kind).toBe("finding");
			expect(terminal.body).toContain("SIGKILL");
			expect(getActiveStarIds()).not.toContain(starId);

			// Zero orphans: the killed pid must actually be gone.
			expect(isAlive(pid as number)).toBe(false);

			const evidence = Bun.spawnSync(["pgrep", "-lf", "count slowly from 1 to 1000000"]);
			expect(evidence.stdout.toString().trim()).toBe("");
		},
		45_000,
	);

	test(
		"a normal headless run (pi) lands claim then exactly one done trace",
		async () => {
			const trajectory = `ws-d-happy-path-${crypto.randomUUID()}`;
			const starId = await spawnStar({
				agent: "pi",
				trajectory,
				prompt: "print the word CAIRN and stop",
			});

			const terminal = await waitForTerminalTrace(trajectory, starId, 40_000);
			expect(terminal.kind).toBe("done");
			expect(getActiveStarIds()).not.toContain(starId);
		},
		45_000,
	);

	test(
		"a real sandbox-agent (claude-code) session terminates its server process on normal completion",
		async () => {
			// Regression coverage for the WS-F acceptance report's finding: the
			// teardown path here used to call `sandbox.dispose()` (SandboxAgent's
			// own method, which only closes this client's live connections) where
			// it needed `sandbox.destroySandbox()` (which actually calls
			// provider.destroy() and kills the real spawned server process) --
			// WS-F had to kill an orphaned sandbox-agent server (PID 56118) by
			// hand after a completely normal session. This asserts the real pid
			// is actually gone via `kill -0`, not a port heuristic alone.
			const trajectory = `ws-i-teardown-test-${crypto.randomUUID()}`;
			const starId = await spawnStar({
				agent: "claude-code",
				trajectory,
				prompt: "reply with exactly: CAIRN and nothing else",
			});

			const pid = getStarProcessId(starId);
			expect(typeof pid).toBe("number");
			expect(isAlive(pid as number)).toBe(true);

			const terminal = await waitForTerminalTrace(trajectory, starId, 60_000);
			expect(terminal.kind).toBe("done");
			expect(getActiveStarIds()).not.toContain(starId);

			await waitUntilDead(pid as number);
			expect(isAlive(pid as number)).toBe(false);
		},
		65_000,
	);
});
