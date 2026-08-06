import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { nebula } from "../src/actors/nebula";
import { gate } from "../src/actors/gate";
import { trajectoryIndex } from "../src/actors/index";
import { startServer, type UiServerHandle } from "../src/ui/server";
import { boundedDispose } from "../src/ui/substrate";

// Hook timeout budget: bun:test's own default (5000ms) is tight enough that
// a REAL, fully-bounded-but-slow startup/teardown sequence against an
// engine churned by six preceding CI files can legitimately exceed it on
// its own -- not a hang, just slower than the default hook ceiling allows.
// Reproduced live in coordinator gating: this file passed standalone and
// mid-suite, but failed with "a beforeEach/afterEach hook timed out" at
// ~5001ms only when run LAST after the other five files' worth of churn.
// Every individual await below is independently bounded (see
// src/ui/discovery.ts's index.list() timeout and src/ui/substrate.ts's
// boundedDispose) -- this is headroom for their sum, not a mask for an
// unbounded wait.
const HOOK_TIMEOUT_MS = 20_000;

// Own registry (own beforeAll/afterAll lifecycle, per this suite's per-file
// CI contract -- scripts/test.sh runs each file in its own process, so no
// cross-file actor-wake routing hazard applies here). Declares nebula, gate,
// and the trajectory index actor -- everything cairn ui's server touches.
const registry = setup({ use: { nebula, gate, index: trajectoryIndex } });
type DevClient = ReturnType<typeof createClient<typeof registry>>;
let client: DevClient;
let handle: UiServerHandle;

const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";

beforeAll(async () => {
	await registry.startAndWait();
	client = createClient<typeof registry>(endpoint);
	handle = await startServer({ port: 0, endpoint });
}, HOOK_TIMEOUT_MS);

afterAll(async () => {
	// handle.stop() already bounds every connection dispose internally
	// (src/ui/substrate.ts); this test's OWN client and registry get the
	// same bounded-race discipline applied here, at the boundary this file
	// owns, rather than trusting either SDK call to return promptly against
	// an engine six other files just churned.
	await boundedDispose(() => handle.stop());
	await boundedDispose(() => client.dispose());
	await boundedDispose(() => registry.shutdown());
}, HOOK_TIMEOUT_MS);

function uniqueTrajectory(label: string): string {
	return `ui-test-${label}-${crypto.randomUUID()}`;
}

async function addTrajectory(trajectory: string): Promise<void> {
	const res = await fetch(`${handle.url}/api/trajectories`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ trajectory }),
	});
	expect(res.ok).toBe(true);
}

describe("cairn ui server", () => {
	test("starts and serves /state.json with the expected shape", async () => {
		const res = await fetch(`${handle.url}/state.json`);
		expect(res.status).toBe(200);
		const state = (await res.json()) as any;

		expect(typeof state.generated).toBe("string");
		expect(typeof state.port).toBe("number");
		expect(Array.isArray(state.trajectories)).toBe(true);
		expect(Array.isArray(state.points)).toBe(true);
		expect(state.health).toBeTruthy();
		expect(["up", "down"]).toContain(state.health.engine);
		expect(["up", "down"]).toContain(state.health.runner);
	});

	test("serves the visualizer page at /", async () => {
		const res = await fetch(`${handle.url}/`);
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain("<canvas");
		expect(html.toLowerCase()).toContain("cairn");
	});

	test("SSE delivers an emitted trace within 1s (push, not the old 3s poll)", async () => {
		const trajectory = uniqueTrajectory("sse");
		await addTrajectory(trajectory);

		// Let the server's own nebula subscription for this newly-visible
		// trajectory actually establish before emitting -- otherwise the first
		// trace could only be picked up by the bounded fallback re-read, which
		// is allowed to take longer than the push path this test is proving.
		await new Promise((resolve) => setTimeout(resolve, 500));

		const res = await fetch(`${handle.url}/events`);
		expect(res.status).toBe(200);
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();

		const marker = crypto.randomUUID();
		const emitAt = Date.now();
		await client.nebula.getOrCreate([trajectory]).emit({
			star: "ui-test",
			topic: "ui-smoke",
			kind: "trace",
			body: marker,
		});

		let buffer = "";
		let deliveredAt: number | null = null;
		const deadline = Date.now() + 5000;
		while (deliveredAt === null && Date.now() < deadline) {
			const { value, done } = await Promise.race([
				reader.read(),
				new Promise<{ value: undefined; done: false }>((resolve) =>
					setTimeout(() => resolve({ value: undefined, done: false }), 100),
				),
			]);
			if (done) break;
			if (value) buffer += decoder.decode(value, { stream: true });
			for (const chunk of buffer.split("\n\n")) {
				if (!chunk.startsWith("data: ")) continue;
				try {
					const msg = JSON.parse(chunk.slice("data: ".length));
					if (msg.type === "point" && msg.point?.text?.includes(marker)) {
						deliveredAt = Date.now();
						break;
					}
				} catch {
					// partial/non-JSON chunk (e.g. the leading ": connected" comment) -- ignore
				}
			}
		}
		await reader.cancel().catch(() => {});

		expect(deliveredAt).not.toBeNull();
		expect(deliveredAt! - emitAt).toBeLessThan(1000);
	}, 10_000);
});
