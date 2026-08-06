// Throughput micro-bench for the nebula actor: sustained 1,000 emits/minute
// for 3 minutes against one actor instance, answering the kickoff risk on
// c.db append throughput. Self-contained dev registry per the shared
// contract — never touches src/registry.ts.
import { setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { nebula } from "../src/actors/nebula";

const registry = setup({ use: { nebula } });
registry.start();

const ENDPOINT = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
const client = createClient(ENDPOINT);

const EMITS_PER_MINUTE = 1_000;
const DURATION_MINUTES = 3;
const TOTAL_EMITS = EMITS_PER_MINUTE * DURATION_MINUTES;
const INTERVAL_MS = 60_000 / EMITS_PER_MINUTE;
const READ_EVERY_N = 100;

type NebulaHandle = ReturnType<typeof client.nebula.getOrCreate>;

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

function percentile(samples: number[], p: number): number {
	if (samples.length === 0) return Number.NaN;
	const sorted = [...samples].sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
	return sorted[idx];
}

function fmt(ms: number): string {
	return Number.isNaN(ms) ? "n/a" : `${ms.toFixed(2)}ms`;
}

async function main() {
	const handle = client.nebula.getOrCreate(["nebula", "bench"]);
	await waitForReady(handle);

	const emitLatencies: number[] = [];
	const readLatencies: number[] = [];
	let readFailures = 0;
	let emitFailures = 0;

	const start = performance.now();

	for (let i = 0; i < TOTAL_EMITS; i++) {
		const targetElapsed = i * INTERVAL_MS;
		const now = performance.now() - start;
		if (now < targetElapsed) {
			await new Promise((resolve) => setTimeout(resolve, targetElapsed - now));
		}

		const t0 = performance.now();
		try {
			await handle.emit({
				star: "bench",
				topic: "bench-topic",
				kind: "trace",
				body: `emit-${i}`,
				weight: 1,
			});
			emitLatencies.push(performance.now() - t0);
		} catch {
			emitFailures++;
		}

		if (i % READ_EVERY_N === 0) {
			const r0 = performance.now();
			try {
				await handle.read({ topic: "bench-topic", limit: 10 });
				readLatencies.push(performance.now() - r0);
			} catch {
				readFailures++;
			}
		}

		if (i > 0 && i % 500 === 0) {
			console.log(`... ${i}/${TOTAL_EMITS} emits sent`);
		}
	}

	const totalDurationMs = performance.now() - start;
	const achievedRate = (TOTAL_EMITS / totalDurationMs) * 60_000;

	console.log("");
	console.log("=== nebula bench summary ===");
	console.log(`target rate       : ${EMITS_PER_MINUTE} emits/min for ${DURATION_MINUTES} min (${TOTAL_EMITS} total)`);
	console.log(`achieved rate     : ${achievedRate.toFixed(1)} emits/min`);
	console.log(`wall duration     : ${(totalDurationMs / 1000).toFixed(1)}s`);
	console.log(`emit failures     : ${emitFailures}/${TOTAL_EMITS}`);
	console.log(`emit p50 latency  : ${fmt(percentile(emitLatencies, 50))}`);
	console.log(`emit p95 latency  : ${fmt(percentile(emitLatencies, 95))}`);
	console.log(`emit p99 latency  : ${fmt(percentile(emitLatencies, 99))}`);
	console.log(`read samples      : ${readLatencies.length} (every ${READ_EVERY_N}th emit)`);
	console.log(`read failures     : ${readFailures}/${readLatencies.length + readFailures}`);
	console.log(`read p50 latency  : ${fmt(percentile(readLatencies, 50))}`);
	console.log(`read p95 latency  : ${fmt(percentile(readLatencies, 95))}`);
	console.log("============================");

	process.exit(0);
}

main();
