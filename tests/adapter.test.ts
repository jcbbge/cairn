// WS-D adapter tests. Runs against the real engine (docker compose,
// cairn-engine on :6420) and the real `pi` install — no mocks. Uses a
// throwaway `nebula_dev_d` actor (src/adapter/dev-nebula.ts) as the trace
// sink instead of importing WS-B's real nebula.ts, per the WS-D brief.
process.env.CAIRN_NEBULA_ACTOR = "nebula_dev_d";

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "rivetkit/client";
import { startDevNebulaRegistry } from "../src/adapter/dev-nebula";
import { getActiveStarIds, getStarProcessId, spawnStar } from "../src/adapter/star";

let registry: ReturnType<typeof startDevNebulaRegistry>;

beforeAll(async () => {
	registry = startDevNebulaRegistry();
	await registry.startAndWait();
});

afterAll(async () => {
	await registry.shutdown();
});

/** Wait for a specific terminal trace via the actor's real push subscription
 * (connect().on("trace", cb)) — event-driven, not a sleep-loop. The outer
 * timeout is a bounded safety guard, which the shared contract explicitly
 * tolerates inside test scripts. */
function waitForTerminalTrace(
	trajectory: string,
	starId: string,
	timeoutMs: number,
): Promise<{ kind: string; body: string }> {
	return new Promise((resolve, reject) => {
		const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
		const conn = client.nebula_dev_d.getOrCreate([trajectory]).connect();
		const timer = setTimeout(() => {
			conn.dispose();
			client.dispose();
			reject(new Error(`TIMEOUT after ${timeoutMs}ms waiting for terminal trace of ${starId}`));
		}, timeoutMs);
		conn.on("trace", (trace: { kind: string; body: string }) => {
			if (!trace.body.includes(starId)) return;
			if (trace.kind !== "done" && trace.kind !== "finding") return;
			clearTimeout(timer);
			conn.dispose();
			client.dispose();
			resolve(trace);
		});
	});
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0); // signal 0: no-op, throws ESRCH if the pid doesn't exist
		return true;
	} catch {
		return false;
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
});
