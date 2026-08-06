import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { nebula } from "../src/actors/nebula";

// Self-contained dev registry per the shared contract: this worker's actor
// is served by a runner this file starts itself, never src/registry.ts.
const registry = setup({ use: { nebula } });
registry.start();

const ENDPOINT = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
const client = createClient(ENDPOINT);

function uniqueTrajectory(label: string): string {
	return `test-${label}-${crypto.randomUUID()}`;
}

type NebulaHandle = ReturnType<typeof client.nebula.getOrCreate>;

// Bounded readiness wait (tolerated by the hard laws): the runner needs a
// moment to connect to the engine after registry.start() before actions
// against a freshly created actor will succeed.
async function waitForReady(
	handle: NebulaHandle,
	attempts = 40,
	delayMs = 250,
): Promise<void> {
	let lastErr: unknown;
	for (let i = 0; i < attempts; i++) {
		try {
			await handle.read({ limit: 1 });
			return;
		} catch (err) {
			lastErr = err;
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	}
	throw new Error(`nebula actor did not become ready: ${String(lastErr)}`);
}

describe("nebula", () => {
	test("emit is append-only; read returns traces newest last", async () => {
		const trajectory = uniqueTrajectory("append");
		const handle = client.nebula.getOrCreate(["nebula", trajectory]);
		await waitForReady(handle);

		const first = await handle.emit({
			star: "alpha",
			topic: "trail-a",
			kind: "trace",
			body: "first",
		});
		const second = await handle.emit({
			star: "alpha",
			topic: "trail-a",
			kind: "trace",
			body: "second",
		});

		const traces = await handle.read({ topic: "trail-a" });
		expect(traces.length).toBe(2);
		expect(traces[0]?.id).toBe(first.id);
		expect(traces[1]?.id).toBe(second.id);
		expect(traces[1]?.body).toBe("second");
	});

	test("broadcast delivers to a subscriber (push, not polling)", async () => {
		const trajectory = uniqueTrajectory("broadcast");
		const handle = client.nebula.getOrCreate(["nebula", trajectory]);
		await waitForReady(handle);

		const conn = handle.connect();
		const received: Array<{ body: string }> = [];
		conn.on("trace", (trace: { body: string }) => {
			received.push(trace);
		});

		// Let the event subscription round-trip to the server before emitting.
		await new Promise((resolve) => setTimeout(resolve, 250));

		await handle.emit({
			star: "beta",
			topic: "trail-b",
			kind: "trace",
			body: "pushed",
		});

		const deadline = Date.now() + 5_000;
		while (received.length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}

		expect(received.length).toBe(1);
		expect(received[0]?.body).toBe("pushed");

		await conn.dispose();
	});

	test("decay moves a below-floor trace to compost, never deletes it", async () => {
		// Needs to outlast bun:test's 5s default: the cron floor is 5s and the
		// test also waits for the wake/compost round trip.
		const trajectory = uniqueTrajectory("decay");
		const handle = client.nebula.getOrCreate(["nebula", trajectory], {
			createWithInput: {
				decayIntervalMs: 5_000, // engine floor; see ws-b-notes.md
				decayFactor: 0.01, // aggressive on purpose: cross the floor in one tick
				decayFloor: 0.1,
			},
		});
		await waitForReady(handle);

		const trace = await handle.emit({
			star: "gamma",
			topic: "trail-c",
			kind: "trace",
			body: "will-compost",
			weight: 1,
		});

		const deadline = Date.now() + 15_000;
		let compost: Array<{ id: string; weight: number }> = [];
		while (compost.length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 500));
			compost = await handle.readCompost({ topic: "trail-c" });
		}

		expect(compost.length).toBe(1);
		expect(compost[0]?.id).toBe(trace.id);
		expect(compost[0]?.weight).toBeLessThan(0.1);

		const live = await handle.read({ topic: "trail-c" });
		expect(live.length).toBe(0);
	}, 20_000);

	test("isolation: a trace on trajectory A is invisible to trajectory B", async () => {
		const trajA = uniqueTrajectory("iso-a");
		const trajB = uniqueTrajectory("iso-b");
		const handleA = client.nebula.getOrCreate(["nebula", trajA]);
		const handleB = client.nebula.getOrCreate(["nebula", trajB]);
		await waitForReady(handleA);
		await waitForReady(handleB);

		await handleA.emit({
			star: "delta",
			topic: "shared-topic-name",
			kind: "trace",
			body: "only-in-a",
		});

		const fromA = await handleA.read({ topic: "shared-topic-name" });
		const fromB = await handleB.read({ topic: "shared-topic-name" });

		expect(fromA.length).toBe(1);
		expect(fromB.length).toBe(0);
	});

	test("desire lines rank stars by frequency, most-walked first", async () => {
		const trajectory = uniqueTrajectory("lines");
		const handle = client.nebula.getOrCreate(["nebula", trajectory]);
		await waitForReady(handle);

		for (let i = 0; i < 3; i++) {
			await handle.emit({
				star: "walker-1",
				topic: "hot-trail",
				kind: "trace",
				body: `w1-${i}`,
			});
		}
		await handle.emit({
			star: "walker-2",
			topic: "hot-trail",
			kind: "trace",
			body: "w2-0",
		});

		const lines = await handle.lines("hot-trail");
		expect(lines.length).toBe(2);
		expect(lines[0]?.star).toBe("walker-1");
		expect(lines[0]?.count).toBe(3);
		expect(lines[1]?.star).toBe("walker-2");
		expect(lines[1]?.count).toBe(1);
	});
});
