// Real engine, no mocks (per the hard laws in README's Development section).
// Uses the shared tests/dev-registry.ts (own beforeAll/afterAll lifecycle,
// declares the full actor-type union including the new `index` actor -- see
// its own header comment for why every file shares that declaration).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "rivetkit/client";
import { createDevRegistry, type DevRegistry } from "./dev-registry";
import { checkRoundTrip, checkRunnerServingFresh } from "../src/cli/verbs/doctor";
import { loadConfig, resolveAgentDefault, resolveTrajectory } from "../src/config";

const registry = createDevRegistry();
type Client = ReturnType<typeof createClient<DevRegistry>>;
let client: Client;

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<DevRegistry>(process.env.RIVET_ENDPOINT ?? "http://localhost:6420");
});

afterAll(async () => {
	await client.dispose().catch(() => {});
	await registry.shutdown();
});

function trajectory(label: string): string {
	return `cockpit-test-${label}-${crypto.randomUUID()}`;
}

describe("doctor: truthfulness", () => {
	test("checkRunnerServingFresh reports up against a real, live client", async () => {
		const result = await checkRunnerServingFresh(client);
		expect(result.ok).toBe(true);
	});

	// NOT automated here: a genuine "engine up, no runner attached" state
	// (the actual d021/latency scenario this fix targets) can only be
	// produced by stopping every runner registered against the shared dev
	// engine -- unsafe to do from an individual test file when other
	// concurrent workers/test runs depend on that same shared engine. A
	// totally unreachable endpoint was tried as a stand-in and rejected: it
	// exercises rivetkit's own connection-retry backoff, a different and
	// much slower path (observed exceeding 35s) than the actor-ready guard
	// this fix bounds, so it isn't a faithful regression test. This state
	// was instead verified live, repeatedly, with real `docker compose stop`
	// and runner-kill cycles -- transcript in ws-m-notes.md and the board
	// finding (bounded to ~5s every time, down from an observed ~55s before
	// the fix).

	test("checkRoundTrip actually round-trips on a real, fresh, randomized trajectory", async () => {
		const result = await checkRoundTrip(client);
		expect(result.ok).toBe(true);
		expect(result.line).toContain("_doctor-");
	});
});

describe("index actor: trajectory registration", () => {
	test(
		"a real emit registers the trajectory in the index within one call",
		async () => {
			const traj = trajectory("index");
			const before: any[] = await client.index.getOrCreate(["global"]).list();
			expect(before.some((t: any) => t.trajectory === traj)).toBe(false);

			await client.nebula.getOrCreate([traj]).emit({
				star: "cockpit-test",
				topic: "t1",
				kind: "trace",
				body: "first activity",
				weight: 1,
			});

			// The index touch is fire-and-forget from inside nebula's emit
			// action (never allowed to block or fail a real emit) -- a bounded
			// wait tolerates that async gap without polling in product code.
			const deadline = Date.now() + 15_000;
			let found: any;
			while (Date.now() < deadline && !found) {
				const list: any[] = await client.index.getOrCreate(["global"]).list();
				found = list.find((t: any) => t.trajectory === traj);
				if (!found) await new Promise((r) => setTimeout(r, 200));
			}
			expect(found).toBeDefined();
			expect(found.traceCount).toBe(1);
			expect(found.firstActivityTs).toBe(found.lastActivityTs);
		},
		20_000,
	);

	test(
		"a second emit on the same trajectory bumps traceCount and lastActivityTs, keeps firstActivityTs",
		async () => {
			const traj = trajectory("index-bump");
			await client.nebula.getOrCreate([traj]).emit({ star: "s", topic: "t", kind: "trace", body: "one", weight: 1 });

			const deadline1 = Date.now() + 15_000;
			let first: any;
			while (Date.now() < deadline1 && !first) {
				const list: any[] = await client.index.getOrCreate(["global"]).list();
				first = list.find((t: any) => t.trajectory === traj);
				if (!first) await new Promise((r) => setTimeout(r, 200));
			}
			expect(first).toBeDefined();

			await new Promise((r) => setTimeout(r, 10));
			await client.nebula.getOrCreate([traj]).emit({ star: "s", topic: "t", kind: "trace", body: "two", weight: 1 });

			const deadline2 = Date.now() + 15_000;
			let second: any;
			while (Date.now() < deadline2) {
				const list: any[] = await client.index.getOrCreate(["global"]).list();
				second = list.find((t: any) => t.trajectory === traj);
				if (second?.traceCount >= 2) break;
				await new Promise((r) => setTimeout(r, 200));
			}
			expect(second.traceCount).toBe(2);
			expect(second.firstActivityTs).toBe(first.firstActivityTs);
		},
		20_000,
	);
});

describe("cairn.toml: init round-trip + config resolution", () => {
	let dir: string;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "cairn-cockpit-test-"));
	});

	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test("`cairn init` writes a cairn.toml that loadConfig/resolveTrajectory read back correctly", async () => {
		const initVerb = (await import("../src/cli/verbs/init")).default;
		const originalCwd = process.cwd();
		process.chdir(dir);
		try {
			const code = await initVerb.run(["my-test-trajectory"]);
			expect(code).toBe(0);
			expect(existsSync(join(dir, "cairn.toml"))).toBe(true);

			const config = loadConfig(dir);
			expect(config?.trajectory).toBe("my-test-trajectory");
			expect(config?.agents.default).toBe("pi");
			expect(config?.agents.reviewer).toBe("claude-code");
		} finally {
			process.chdir(originalCwd);
		}
	});

	test("resolveTrajectory falls back to cairn.toml only when no explicit value is given, from within that directory", () => {
		const originalCwd = process.cwd();
		process.chdir(dir);
		try {
			expect(resolveTrajectory("explicit-wins")).toBe("explicit-wins");
			expect(resolveTrajectory(undefined)).toBe("my-test-trajectory");
		} finally {
			process.chdir(originalCwd);
		}
	});

	test("resolveAgentDefault reads [agents] role keys, falling back to default", () => {
		const originalCwd = process.cwd();
		process.chdir(dir);
		try {
			expect(resolveAgentDefault("reviewer")).toBe("claude-code");
			expect(resolveAgentDefault("some-unlisted-role")).toBe("pi");
			expect(resolveAgentDefault()).toBe("pi");
		} finally {
			process.chdir(originalCwd);
		}
	});

	test("`cairn init` refuses to overwrite an existing cairn.toml", async () => {
		const initVerb = (await import("../src/cli/verbs/init")).default;
		const before = readFileSync(join(dir, "cairn.toml"), "utf8");
		const originalCwd = process.cwd();
		process.chdir(dir);
		try {
			const code = await initVerb.run(["different-trajectory"]);
			expect(code).toBe(1);
			expect(readFileSync(join(dir, "cairn.toml"), "utf8")).toBe(before);
		} finally {
			process.chdir(originalCwd);
		}
	});
});
