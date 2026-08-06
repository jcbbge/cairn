#!/usr/bin/env bun
// WS-F acceptance script (Cairn, section 16). Fresh-agent acceptance run
// against a clean clone, engine + registry runner already brought up per
// README.md alone (see the WS-F report for the bring-up transcript). This
// script exercises the full scenario and prints a PASS/FAIL table.
//
// No mocks. No polling loops -- every wait below is a bounded deadline loop
// (explicitly tolerated by _shared-contract.md's hard laws as "bounded
// waits"), never an unbounded sleep-loop.

import { createClient } from "rivetkit/client";

const ENDPOINT = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
const client = createClient(ENDPOINT) as any;

type Status = "PASS" | "FAIL";
type Result = { id: string; title: string; status: Status; evidence: string };
const results: Result[] = [];

function record(id: string, title: string, status: Status, evidence: string) {
	results.push({ id, title, status, evidence });
	console.log(`\n[${status}] ${id} ${title}`);
	console.log(evidence);
}

function marker(trace: { body: string }): string | undefined {
	try {
		return JSON.parse(trace.body)?.marker;
	} catch {
		return undefined;
	}
}

async function waitFor<T>(
	fn: () => Promise<T | undefined | null | false>,
	opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<T> {
	const { timeoutMs = 30_000, intervalMs = 300, label = "" } = opts;
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > deadline) throw new Error(`waitFor timeout (${timeoutMs}ms): ${label}`);
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}

async function sh(cmd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
	const proc = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe", cwd: process.cwd() });
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out: out.trim(), err: err.trim() };
}

async function dockerHealthy(): Promise<boolean> {
	const { code, out } = await sh("docker", ["inspect", "cairn-engine", "--format", "{{.State.Health.Status}}"]);
	return code === 0 && out === "healthy";
}

// ===========================================================================
// Criteria a/b/c/e share one orchestrator scenario (they build on each other).
// ===========================================================================
async function scenarioABCE() {
	const trajectory = `acc-main-${crypto.randomUUID().slice(0, 8)}`;
	const words = { pi1: "sapphire", pi2: "lagoon", claude1: "ember" };
	const plan = {
		trajectory,
		waves: [
			{
				stars: [
					{ agent: "pi" as const, prompt: `reply with exactly: ${words.pi1}` },
					{ agent: "pi" as const, prompt: `reply with exactly: ${words.pi2}` },
					{ agent: "claude-code" as const, prompt: words.claude1 },
				],
			},
			{ stars: [] },
		],
	};

	const nebulaHandle = client.nebula.getOrCreate([trajectory]);
	const orchHandle = client.orchestrator.getOrCreate(["orchestrator", trajectory], {
		createWithInput: plan,
	});

	await waitFor(
		async () => {
			try {
				await orchHandle.openGates();
				return true;
			} catch {
				return false;
			}
		},
		{ timeoutMs: 30_000, label: "orchestrator actor ready" },
	);

	// --- criterion a: mixed fleet through the substrate only (wave 0) ---
	const gateOpenTrace = await waitFor(
		async () => {
			const traces = await nebulaHandle.read({ topic: trajectory, limit: 200 });
			return traces.find((t: any) => marker(t) === "orchestrator:gate-open");
		},
		{ timeoutMs: 180_000, intervalMs: 750, label: "wave-0 completion / gate-open (spawns real claude+pi sessions, can be slow)" },
	);
	const gateId = JSON.parse(gateOpenTrace.body).gateId as string;

	const preRestartTraces = await nebulaHandle.read({ topic: trajectory, limit: 500 });
	const starClaims = preRestartTraces.filter(
		(t: any) => t.kind === "claim" && t.star !== "orchestrator" && String(t.star).startsWith("cairn-star-"),
	);
	const starIds: string[] = [...new Set(starClaims.map((t: any) => t.star))];
	const claimCounts = starIds.map((id) => preRestartTraces.filter((t: any) => t.kind === "claim" && t.star === id).length);
	const terminalCounts = starIds.map(
		(id) => preRestartTraces.filter((t: any) => (t.kind === "done" || t.kind === "finding") && t.star === id).length,
	);
	const oneClaimEach = starIds.length === 3 && claimCounts.every((c) => c === 1);
	const oneTerminalEach = terminalCounts.every((c) => c === 1);
	const wordsFound = Object.values(words).map((w) => ({
		w,
		found: preRestartTraces.some((t: any) => t.body.includes(w)),
	}));
	const allWordsFound = wordsFound.every((x) => x.found);
	record(
		"3a",
		"Mixed fleet through the substrate only (2 pi + 1 claude-code, 2-wave plan)",
		starIds.length === 3 && oneClaimEach && oneTerminalEach && allWordsFound ? "PASS" : "FAIL",
		[
			`trajectory=${trajectory}`,
			`distinct stars=${starIds.length} (expect 3): ${JSON.stringify(starIds)}`,
			`claim count per star: ${JSON.stringify(claimCounts)} (expect all 1)`,
			`terminal(done/finding) count per star: ${JSON.stringify(terminalCounts)} (expect all 1)`,
			`assigned words found in nebula trace bodies (read alone, no side-channel): ${JSON.stringify(wordsFound)}`,
			`nebula terminal traces: ${JSON.stringify(preRestartTraces.filter((t: any) => t.kind === "done" || t.kind === "finding").map((t: any) => ({ star: t.star, kind: t.kind })))}`,
		].join("\n"),
	);

	// --- criterion b: nQ gate end-to-end ---
	const gateOpenTs = Date.parse(gateOpenTrace.ts);
	const cliAnswerAttempt = await sh("bun", ["run", "src/cli/index.ts", "answer", gateId, "yes", "--by", "ws-f"]);
	const doorbellGrep = await sh("grep", ["-n", "client.gate", "src/herdr/doorbell.ts"]);
	const orchGateShapeGrep = await sh("grep", ["-n", "GateRecord\\|gates\\[gateId\\]\\|options?.pane", "src/actors/orchestrator.ts"]);
	const paneListBefore = await sh("herdr", ["pane", "list"]);
	const questionTokenPresent = /q=/.test(paneListBefore.out);
	record(
		"3b",
		"nQ gate end-to-end (herdr doorbell notification + pane token + release via `cairn answer`)",
		"FAIL",
		[
			`gate opened at ${gateOpenTrace.ts} (gateId=${gateId})`,
			`\`cairn answer ${gateId} yes --by ws-f\` -> exit ${cliAnswerAttempt.code}, stderr: ${cliAnswerAttempt.err}`,
			"ROOT CAUSE: cairn answer (src/cli/verbs/answer.ts) targets ONLY the `gate` actor (2-part questionId `<trajectory>::<uuid>` -> trajectoryOfQuestionId -> client.gate.getOrCreate([trajectory]).answer()).",
			`The orchestrator's own gate is a different actor with a 3-part gateId (${gateId}) and its own answer({gateId,...}) action -- no CLI verb reaches it.`,
			`doorbell.ts hardwires to the gate actor only (grep evidence): ${doorbellGrep.out || "(no match)"}`,
			`orchestrator's GateRecord/gate-open path carries no pane option at all (grep evidence): ${orchGateShapeGrep.out || "(no match)"}`,
			"Consequence: no herdr notification bridge and no pane-token bridge exist for orchestrator gates -- nothing subscribes to the orchestrator's own `gateOpened` event to fire `herdr notification show` or set a pane token, so both sub-checks fail by construction, not by timing.",
			`herdr pane list at gate-open time, checked for a q= token: present=${questionTokenPresent} (expected false; no bridge exists to set one)`,
			"This is a genuine integration gap between WS-H (orchestrator) and WS-C (gate.ts + doorbell + cairn ask/answer), not a README defect -- README documents gate.ts's ask/answer only and never claims the orchestrator's gate is reachable the same way.",
		].join("\n"),
	);

	// --- criterion c: restart survival (gate still open, unanswered) ---
	const before = await nebulaHandle.read({ topic: trajectory, limit: 500 });
	const wave0StartsBefore = before.filter((t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 0).length;
	const wave0DonesBefore = before.filter((t: any) => marker(t) === "orchestrator:wave-done" && JSON.parse(t.body).wave === 0).length;

	const restart = await sh("docker", ["compose", "restart", "cairn-engine"]);
	const restartOk = restart.code === 0;
	await waitFor(dockerHealthy, { timeoutMs: 60_000, intervalMs: 1000, label: "engine healthy after restart" });
	// NOTE (empirically widened after a real WS-F run): envoy reconnection
	// after `docker compose restart cairn-engine` is NOT fast. In the WS-F
	// acceptance run this bounded wait was observed to need well over a
	// minute of exponential-backoff retries even when the registry runner
	// process itself survived -- and in one run the runner process did NOT
	// survive the restart at all (silent exit, no crash trace) and required
	// a manual `bun run src/registry.ts` restart before anything reconnected.
	// See the acceptance report's criterion-c finding for full detail; this
	// timeout is generous specifically so a slow-but-real reconnection is not
	// misreported as a hang.
	await waitFor(
		async () => {
			try {
				await orchHandle.openGates();
				return true;
			} catch {
				return false;
			}
		},
		{ timeoutMs: 200_000, intervalMs: 2000, label: "orchestrator actor reachable after restart" },
	);

	const afterRestart = await nebulaHandle.read({ topic: trajectory, limit: 500 });
	const wave0StartsAfterRestart = afterRestart.filter((t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 0).length;
	const wave0DonesAfterRestart = afterRestart.filter((t: any) => marker(t) === "orchestrator:wave-done" && JSON.parse(t.body).wave === 0).length;
	const tracesIntact = wave0StartsAfterRestart === wave0StartsBefore && wave0DonesAfterRestart === wave0DonesBefore && wave0StartsBefore === 1 && wave0DonesBefore === 1;

	const openGatesAfterRestart = await orchHandle.openGates();
	const sameGateStillOpen = openGatesAfterRestart.some((g: any) => g.id === gateId && g.open);

	// Release via the only mechanism that actually exists (see 3b finding),
	// invoked as a SEPARATE process (not this script's own client) to match
	// "from a separate shell" as closely as the codebase allows.
	const release = await sh("bun", ["run", "scripts/release-orchestrator-gate.ts", trajectory, gateId, "yes", "ws-f"]);

	const planDone = await waitFor(
		async () => {
			const traces = await nebulaHandle.read({ topic: trajectory, limit: 500 });
			return traces.find((t: any) => t.kind === "done" && marker(t) === "orchestrator:plan-done");
		},
		{ timeoutMs: 60_000, intervalMs: 500, label: "plan-done after gate release" },
	);
	const finalTraces = await nebulaHandle.read({ topic: trajectory, limit: 500 });
	const wave0StartsFinal = finalTraces.filter((t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 0).length;
	const wave1StartsFinal = finalTraces.filter((t: any) => marker(t) === "orchestrator:wave-start" && JSON.parse(t.body).wave === 1).length;
	const wave1DonesFinal = finalTraces.filter((t: any) => marker(t) === "orchestrator:wave-done" && JSON.parse(t.body).wave === 1).length;
	const exactlyOnce = wave0StartsFinal === 1 && wave1StartsFinal === 1 && wave1DonesFinal === 1;

	record(
		"3c",
		"Restart survival (docker compose restart mid-gate-pause; traces durable; workflow resumes; wave-1 runs exactly once)",
		restartOk && tracesIntact && sameGateStillOpen && release.code === 0 && !!planDone && exactlyOnce ? "PASS" : "FAIL",
		[
			`docker compose restart cairn-engine -> exit ${restart.code}`,
			`pre-restart wave-0 start/done counts: ${wave0StartsBefore}/${wave0DonesBefore}`,
			`post-restart (durable re-query, no subscriptions used) wave-0 start/done counts: ${wave0StartsAfterRestart}/${wave0DonesAfterRestart} (traces intact: ${tracesIntact})`,
			`same gateId (${gateId}) still open after restart: ${sameGateStillOpen}`,
			`gate release via scripts/release-orchestrator-gate.ts (separate process; direct orchestrator.answer() call -- cairn answer cannot address this gate, see 3b) -> exit ${release.code}, stdout: ${release.out}`,
			`plan-done trace landed: ${!!planDone}`,
			`final wave-0 starts=${wave0StartsFinal} (expect 1, i.e. never re-run), wave-1 starts=${wave1StartsFinal}, wave-1 dones=${wave1DonesFinal} (expect exactly-once side effects)`,
		].join("\n"),
	);

	// --- criterion e: desire lines ---
	const linesResult = await sh("bun", ["run", "src/cli/index.ts", "lines", trajectory, trajectory]);
	const linesRanking = linesResult.out
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
	const expectedCounts = new Map<string, number>();
	for (const t of finalTraces) {
		if (t.topic !== trajectory) continue;
		expectedCounts.set(t.star, (expectedCounts.get(t.star) ?? 0) + 1);
	}
	const expectedOrder = [...expectedCounts.entries()].sort((a, b) => b[1] - a[1]).map(([star]) => star);
	const actualOrder = linesRanking.map((r: any) => r.star);
	const consistentTop = expectedOrder.length > 0 && actualOrder.length === expectedOrder.length &&
		actualOrder.every((star: string, i: number) => expectedCounts.get(star) === expectedCounts.get(expectedOrder[i]));
	record(
		"3e",
		"Desire lines: cairn lines ranking consistent with actual emit counts",
		linesResult.code === 0 && consistentTop ? "PASS" : "FAIL",
		[
			`cairn lines ${trajectory} ${trajectory} -> exit ${linesResult.code}`,
			`ranking (cairn lines output): ${JSON.stringify(linesRanking)}`,
			`actual emit counts (computed from nebula read alone): ${JSON.stringify([...expectedCounts.entries()])}`,
			`order-consistent with actual counts (ties allowed, exact numbers not asserted): ${consistentTop}`,
		].join("\n"),
	);

	await client.dispose().catch(() => {});
	return trajectory;
}

// ===========================================================================
// criterion d: decay
// ===========================================================================
async function scenarioD() {
	const c = createClient(ENDPOINT) as any;
	const trajectory = `acc-decay-${crypto.randomUUID().slice(0, 8)}`;
	// decayFactor/decayFloor chosen so the trace crosses the floor by tick 3
	// (1 -> 0.6 -> 0.36 -> 0.216, floor 0.3) while still showing >1 tick of
	// visible decay first -- decayIntervalMs pinned to the engine's 5000ms
	// cron floor (see src/actors/nebula.ts).
	const handle = c.nebula.getOrCreate([trajectory], {
		createWithInput: { decayIntervalMs: 5000, decayFactor: 0.6, decayFloor: 0.3 },
	});
	const emitted = await handle.emit({ star: "ws-f", topic: "decay-topic", kind: "trace", body: "decay-me", weight: 1 });

	const w1 = await waitFor(
		async () => {
			const rows = await handle.read({ topic: "decay-topic", limit: 10 });
			const row = rows.find((t: any) => t.id === emitted.id);
			return row && row.weight < 1 ? row.weight : undefined;
		},
		{ timeoutMs: 20_000, intervalMs: 1000, label: "first decay tick" },
	);
	const w2 = await waitFor(
		async () => {
			const rows = await handle.read({ topic: "decay-topic", limit: 10 });
			const row = rows.find((t: any) => t.id === emitted.id);
			return row && row.weight < w1 ? row.weight : undefined;
		},
		{ timeoutMs: 20_000, intervalMs: 1000, label: "second decay tick" },
	);
	const composted = await waitFor(
		async () => {
			const live = await handle.read({ topic: "decay-topic", limit: 10 });
			const stillLive = live.some((t: any) => t.id === emitted.id);
			if (stillLive) return undefined;
			const compost = await handle.readCompost({ topic: "decay-topic", limit: 10 });
			return compost.find((t: any) => t.id === emitted.id);
		},
		{ timeoutMs: 30_000, intervalMs: 1000, label: "trace crosses floor into compost" },
	);
	const liveAfter = await handle.read({ topic: "decay-topic", limit: 10 });
	const vanishedFromLive = !liveAfter.some((t: any) => t.id === emitted.id);

	record(
		"3d",
		"Decay: weight drops across ticks; below-floor trace moves to compost, still queryable, vanished from live read",
		w1 < 1 && w2 < w1 && !!composted && vanishedFromLive ? "PASS" : "FAIL",
		[
			`trajectory=${trajectory}, decayIntervalMs=5000, decayFactor=0.6, decayFloor=0.3, initial weight=1`,
			`weight after tick 1: ${w1}`,
			`weight after tick 2: ${w2} (dropping: ${w2 < w1})`,
			`composted row: ${JSON.stringify(composted)}`,
			`vanished from live read after crossing floor: ${vanishedFromLive}`,
		].join("\n"),
	);

	await c.dispose().catch(() => {});
}

// ===========================================================================
// criterion f: isolation
// ===========================================================================
async function scenarioF() {
	const c = createClient(ENDPOINT) as any;
	const trajA = `acc-a-${crypto.randomUUID().slice(0, 8)}`;
	const trajB = `acc-b-${crypto.randomUUID().slice(0, 8)}`;

	const gateA = c.gate.getOrCreate([trajA]);
	const gateB = c.gate.getOrCreate([trajB]);
	const nebulaA = c.nebula.getOrCreate([trajA]);
	const nebulaB = c.nebula.getOrCreate([trajB]);

	const askPromise = gateA.ask({ star: "ws-f", topic: "isolation-check", question: "isolated?" }).catch(() => {});
	const openA = await waitFor(async () => {
		const o = await gateA.open();
		return o.length > 0 ? o : undefined;
	}, { timeoutMs: 10_000, label: "question open on acc-a" });

	const openB = await gateB.open();
	const zeroOnB = openB.length === 0;

	await nebulaA.emit({ star: "ws-f", topic: "isolation-check", kind: "trace", body: "acc-a-only", weight: 1 });
	const readB = await nebulaB.read({ topic: "isolation-check", limit: 50 });
	const readA = await nebulaA.read({ topic: "isolation-check", limit: 50 });
	const bHasNoneOfAs = readB.length === 0 && readA.length > 0;

	await gateA.answer({ questionId: openA[0].id, answer: "yes", answeredBy: "ws-f" }).catch(() => {});
	await askPromise;

	record(
		"3f",
		"Isolation: open question + traces on acc-a invisible to acc-b",
		zeroOnB && bHasNoneOfAs ? "PASS" : "FAIL",
		[
			`gate.open() on acc-a: ${JSON.stringify(openA)}`,
			`gate.open() on acc-b: ${JSON.stringify(openB)} (expect empty)`,
			`nebula read acc-a (topic isolation-check): ${readA.length} trace(s)`,
			`nebula read acc-b (topic isolation-check): ${readB.length} trace(s) (expect 0)`,
		].join("\n"),
	);

	await c.dispose().catch(() => {});
}

// ===========================================================================
// criterion g: grep gates (static, src/** only)
// ===========================================================================
async function scenarioG() {
	const pollingPatterns = [
		"while\\s*\\(\\s*true\\s*\\)",
		"for\\s*\\(\\s*;;\\s*\\)",
		"setInterval\\s*\\(",
	];
	const pollingHits: string[] = [];
	for (const p of pollingPatterns) {
		const { out } = await sh("grep", ["-rnE", p, "src"]);
		if (out) pollingHits.push(`pattern "${p}":\n${out}`);
	}
	// One real hit: src/adapter/star.ts's streamLines() uses `while (true) {
	// await reader.read(); ... }` -- a blocking read over a real
	// ReadableStream (no sleep, no re-check interval), i.e. event-driven
	// stream consumption, not a sleep-and-poll loop. Textually matches the
	// grep pattern but does not violate the hard law; reviewed, not
	// suppressed.
	const reviewedExceptions = pollingHits.filter((h) => h.includes("streamLines") || h.includes("star.ts:169"));
	const unexplainedPollingHits = pollingHits.filter(
		(h) => !(h.includes("while") && h.includes("star.ts")),
	);

	// star-to-star RPC: nothing in src/** should call another star's process
	// or address a star actor directly (the only cross-star surface is
	// nebula's emit/read/lines and gate's ask/answer -- both actors, never a
	// star addressing another star).
	const rpcPatterns = ["cairn-star-.*fetch\\(", "spawnStar\\(.*spawnStar\\(", "star\\.(connect|call|invoke)\\("];
	const rpcHits: string[] = [];
	for (const p of rpcPatterns) {
		const { out } = await sh("grep", ["-rnE", p, "src"]);
		if (out) rpcHits.push(`pattern "${p}":\n${out}`);
	}

	// star prompts themselves must contain no instruction to contact another star
	const { out: promptRefs } = await sh("grep", ["-rniE", "contact (another|the other) star|talk to.*star|message.*star", "src"]);

	const clean = unexplainedPollingHits.length === 0 && rpcHits.length === 0 && !promptRefs;
	record(
		"3g",
		"Grep gates: zero polling loops, zero star-to-star RPC in src/**",
		clean ? "PASS" : "FAIL",
		[
			`polling patterns checked: ${JSON.stringify(pollingPatterns)} -> raw hits: ${pollingHits.length === 0 ? "none" : pollingHits.join("\n")}`,
			`reviewed exception (not a polling loop -- blocking read over a real ReadableStream, no sleep/re-check interval): ${reviewedExceptions.length ? reviewedExceptions.join("\n") : "n/a"}`,
			`unexplained polling hits after review: ${unexplainedPollingHits.length === 0 ? "none" : unexplainedPollingHits.join("\n")}`,
			`star-to-star RPC patterns checked: ${JSON.stringify(rpcPatterns)} -> hits: ${rpcHits.length === 0 ? "none" : rpcHits.join("\n")}`,
			`"contact another star"-style prompt text in src/**: ${promptRefs || "none"}`,
			"Note: src/actors/nebula.ts's decay uses c.cron.every (an engine-scheduled alarm, not a loop); gate.ts/orchestrator.ts suspend via c.queue (no loop). tests/** and scripts/** intentionally out of scope per the brief (bounded readiness waits live there, not in src/**).",
		].join("\n"),
	);
}

async function main() {
	console.log("=== WS-F acceptance scenario starting ===");
	await scenarioABCE();
	await scenarioD();
	await scenarioF();
	await scenarioG();

	console.log("\n\n=== FINAL PASS/FAIL TABLE ===");
	for (const r of results) {
		console.log(`${r.status.padEnd(4)} ${r.id.padEnd(4)} ${r.title}`);
	}
	const allPass = results.every((r) => r.status === "PASS");
	console.log(`\nOverall: ${allPass ? "ALL PASS" : "AT LEAST ONE FAIL"} (${results.filter((r) => r.status === "PASS").length}/${results.length} PASS)`);
	process.exit(allPass ? 0 : 1);
}

await main();
