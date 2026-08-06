import { createClient } from "rivetkit/client";
import { dirname } from "node:path";

const ACTOR_NAME = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";
const ENGINE_CONTAINER = "cairn-engine";
const ENGINE_IMAGE_PIN = "rivetdev/engine:2.3.10";
// This install's own root, resolved from this file's location (works
// through `bun link`'s symlink) -- NOT process.cwd(), which is whatever
// directory the caller happens to be in (doctor can run from any project
// that has its own cairn.toml, per `cairn init`). Used to scope the
// runner-process check to THIS install specifically: verified empirically
// this session that a bare `pgrep -f "src/registry.ts"` / "scripts/run-
// runner.sh" matches ANY checkout on the machine using the same relative
// script paths (a second, unrelated Cairn-derived project on this machine
// has its own scripts/run-runner.sh and was a real false positive here).
const REPO_ROOT = dirname(dirname(dirname(import.meta.dir)));

export type CheckResult = { ok: boolean; line: string; remedy?: string };

async function run(cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	try {
		const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { code, stdout: stdout.trim(), stderr: stderr.trim() };
	} catch (err) {
		return { code: 127, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
	}
}

function maskEndpoint(endpoint: string): string {
	return endpoint.replace(/:[^:@/]+@/, ":***@");
}

function checkCairnOnPath(): CheckResult {
	const path = Bun.which("cairn");
	if (path) return { ok: true, line: `cairn on PATH (${path})` };
	return {
		ok: false,
		line: "cairn NOT on PATH",
		remedy: "run `bun link` from the repo root (package.json already declares the bin entry), then re-open your shell.",
	};
}

function checkRivetEndpointSet(): CheckResult {
	const endpoint = process.env.RIVET_ENDPOINT;
	if (endpoint) return { ok: true, line: `RIVET_ENDPOINT set (${maskEndpoint(endpoint)})` };
	return {
		ok: false,
		line: "RIVET_ENDPOINT NOT set (falling back to http://localhost:6420 for the checks below)",
		remedy: "export RIVET_ENDPOINT (see .env -- `bun run` inside the repo loads .env automatically; from another directory or shell, export it yourself).",
	};
}

async function checkDockerDaemon(): Promise<CheckResult> {
	const result = await run(["docker", "info"]);
	if (result.code === 0) return { ok: true, line: "docker daemon reachable" };
	return {
		ok: false,
		line: "docker daemon NOT reachable",
		remedy: "start Docker (e.g. open Docker Desktop) and wait for it to finish starting, then re-run `cairn doctor`.",
	};
}

async function checkEngineContainer(): Promise<CheckResult> {
	const health = await run(["docker", "inspect", ENGINE_CONTAINER, "--format", "{{.State.Health.Status}}"]);
	if (health.code !== 0) {
		return {
			ok: false,
			line: `engine container "${ENGINE_CONTAINER}" NOT found`,
			remedy: "run `docker compose up -d` from the repo root.",
		};
	}
	if (health.stdout !== "healthy") {
		return {
			ok: false,
			line: `engine container "${ENGINE_CONTAINER}" exists but is not healthy (status: ${health.stdout || "unknown"})`,
			remedy: "check `docker compose logs cairn-engine`; give it a few seconds, or `docker compose restart cairn-engine`.",
		};
	}
	const image = await run(["docker", "inspect", ENGINE_CONTAINER, "--format", "{{.Config.Image}}"]);
	const pinned = image.stdout === ENGINE_IMAGE_PIN;
	return {
		ok: true,
		line: pinned
			? `engine container healthy, image pinned to ${ENGINE_IMAGE_PIN}`
			: `engine container healthy, but image is "${image.stdout || "unknown"}" (expected pin: ${ENGINE_IMAGE_PIN})`,
	};
}

// pgrep -f only matches the command line text -- it has no notion of which
// checkout a same-named script belongs to. A pid only counts if its own
// cwd is THIS install's REPO_ROOT (checked via `lsof -d cwd`, the standard
// macOS/Linux way to read a running process's working directory).
async function pidBelongsToThisRepo(pid: string): Promise<boolean> {
	const result = await run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"]);
	const line = result.stdout.split("\n").find((l) => l.startsWith("n"));
	return line?.slice(1) === REPO_ROOT;
}

async function firstMatchingPid(pattern: string): Promise<string | undefined> {
	const matches = await run(["pgrep", "-f", pattern]);
	for (const pid of matches.stdout.split("\n").filter(Boolean)) {
		if (await pidBelongsToThisRepo(pid)) return pid;
	}
	return undefined;
}

async function checkRunnerProcessAlive(): Promise<CheckResult> {
	const supervisedPid = await firstMatchingPid("scripts/run-runner.sh");
	if (supervisedPid) {
		return { ok: true, line: `runner process alive, supervised (pid ${supervisedPid}, cwd verified: ${REPO_ROOT})` };
	}
	const barePid = await firstMatchingPid("src/registry.ts");
	if (barePid) {
		return { ok: true, line: `runner process alive, bare (pid ${barePid}, cwd verified: ${REPO_ROOT}) -- not supervised, will not restart itself if it dies` };
	}
	return {
		ok: false,
		line: `runner process NOT alive for this install (${REPO_ROOT}) -- neither supervised nor bare`,
		remedy: "run `./scripts/run-runner.sh` (recommended, restarts on exit) or `bun run src/registry.ts` (bare) and keep it running.",
	};
}

// Probes a brand-new random actor key on every call, never the same key
// twice. d021 (reproduced live): a FIXED probe key can get permanently
// poisoned by stuck-sqlite engine state after certain restart sequences
// (actor_ready_timeout / no_envoys / "transaction coordinator is closed"
// forever, only cleared by a full .data wipe) -- so a status/doctor check
// pinned to one key can report "down" forever even while the substrate
// itself works fine on every other key. A fresh random key each call can
// never accumulate that poisoned history, so this class of false-down
// report cannot recur. Same probe shape as the pre-existing status.ts
// check: getOrCreate() alone only creates the engine-side record, it
// proves nothing about a runner being attached -- calling a deliberately
// nonexistent action and reading the error code back is what distinguishes
// "no runner" (actor_wake_retries_exceeded) from "runner attached, wrong
// action name" (action_not_found), confirmed empirically against this
// engine.
// Real, empirically-found bug fixed here: rivetkit's `.action()` call takes
// its OWN `signal` option -- a signal passed only to the preceding
// `getOrCreate()` call (the original status.ts's probe, and this file's
// first draft) does NOT bound the action call at all. Verified against
// this engine with the runner down: the engine's own server-side guard
// keeps retrying for its full configured window (~55s, confirmed in
// cairn-engine's own container logs: "PerfMeasure exceeded slow threshold
// elapsed_ms=50046 ... timeout_ms=55000") before finally replying
// actor_ready_timeout, regardless of a 4s signal on getOrCreate -- so the
// old shape made "down" look like a ~55s hang, which is worse than useless
// for a cockpit tool whose entire point is a fast, truthful answer. The fix
// is threading the same signal into `.action()`'s own opts, which rivetkit
// does honor (confirmed by reading node_modules/rivetkit/src/client/
// actor-handle.ts directly: `.action()`'s `opts.signal` flows into the
// actual HTTP request, `getOrCreate()`'s does not extend to it).
const PROBE_TIMEOUT_MS = 5000;

export async function checkRunnerServingFresh(client: any): Promise<CheckResult> {
	const probeKey = `__cairn_doctor_probe_${crypto.randomUUID()}__`;
	try {
		await client[ACTOR_NAME]
			.getOrCreate([probeKey])
			.action({ name: "__cairn_doctor_probe_action__", args: [], signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
		return { ok: true, line: `runner SERVING (fresh actor key "${ACTOR_NAME}" answered directly)` };
	} catch (err) {
		const code = (err as { code?: string })?.code;
		if (code === "action_not_found") {
			return { ok: true, line: `runner SERVING (fresh actor key "${ACTOR_NAME}" has a runner attached)` };
		}
		return {
			ok: false,
			line: `runner NOT serving (fresh-key probe: ${code ?? (err instanceof Error ? err.message : String(err))})`,
			remedy: "no runner answered a brand-new actor key. Start/restart it with `./scripts/run-runner.sh`, or if it's already running, give it time (reconnection after an engine restart has been observed to take up to ~2.5 minutes).",
		};
	}
}

// Emit+read on a low-weight throwaway trajectory: the record self-cleans
// via the normal decay cron (default factor 0.9, floor 0.1 -- starting
// below the floor means the very first tick composts it) rather than
// needing any special-case doctor cleanup path.
//
// Two empirical fixes, found while writing this file's own tests: (1) a
// FIXED trajectory name here re-creates exactly the d021 class of bug this
// whole file exists to kill -- reusing one literal "_doctor" key across
// every call let it accumulate the same kind of stuck-actor state a fixed
// probe key can, observed directly this session (a plain literal "_doctor"
// key started failing "no_envoys" after some churn while a fresh key
// answered fine) -- so the trajectory itself is now randomized per call,
// just prefixed for legibility in `cairn top`/`cairn read`. (2) the `.emit`/
// `.read` shorthand proxy methods have no way to pass a signal (confirmed
// by reading node_modules/rivetkit/src/client/client.ts's createActorProxy:
// the shorthand just forwards to `.action({name, args})` with no options
// slot) -- so this uses the low-level `.action({name, args, signal})` form
// directly, the only shape that actually bounds the call.
export async function checkRoundTrip(client: any): Promise<CheckResult> {
	const trajectory = `_doctor-${crypto.randomUUID().slice(0, 8)}`;
	const marker = crypto.randomUUID();
	try {
		const handle = client[ACTOR_NAME].getOrCreate([trajectory]);
		const emitted: any = await handle.action({
			name: "emit",
			args: [{ star: "doctor", topic: trajectory, kind: "trace", body: marker, weight: 0.05 }],
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		const traces: any = await handle.action({
			name: "read",
			args: [{ topic: trajectory, limit: 500 }],
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		const found = Array.isArray(traces) && traces.some((t: any) => t.id === emitted?.id && t.body === marker);
		if (found) {
			return { ok: true, line: `round-trip proof: emit+read on throwaway "${trajectory}" trajectory succeeded (cleaned up by decay)` };
		}
		return {
			ok: false,
			line: "round-trip proof FAILED: emitted trace did not come back on read",
			remedy: "the runner answered a probe action but a real emit/read against nebula is not round-tripping -- check the engine and runner logs.",
		};
	} catch (err) {
		return {
			ok: false,
			line: `round-trip proof FAILED: ${err instanceof Error ? err.message : String(err)}`,
			remedy: "emit/read against the nebula actor is failing -- check the engine and runner logs.",
		};
	}
}

function printResult(r: CheckResult): void {
	console.log(`${r.ok ? "ok " : "FAIL"} - ${r.line}`);
	if (!r.ok && r.remedy) console.log(`     remedy: ${r.remedy}`);
}

const verb = {
	name: "doctor",
	description: "doctor -- truthful checklist: PATH, endpoint, docker, engine, runner, round-trip. Exits 0 iff all pass.",
	run: async (_args: string[]): Promise<number> => {
		const results: CheckResult[] = [];

		results.push(checkCairnOnPath());
		results.push(checkRivetEndpointSet());
		results.push(await checkDockerDaemon());
		results.push(await checkEngineContainer());
		results.push(await checkRunnerProcessAlive());

		const engineOk = results[3]?.ok === true;
		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";

		if (!engineOk) {
			results.push({
				ok: false,
				line: "runner SERVING: SKIPPED (engine container is not healthy)",
				remedy: "fix the engine container check above first.",
			});
			results.push({
				ok: false,
				line: "round-trip proof: SKIPPED (engine container is not healthy)",
				remedy: "fix the engine container check above first.",
			});
		} else {
			const client = createClient(endpoint) as any;
			try {
				const serving = await checkRunnerServingFresh(client);
				results.push(serving);
				if (serving.ok) {
					results.push(await checkRoundTrip(client));
				} else {
					results.push({
						ok: false,
						line: "round-trip proof: SKIPPED (no runner serving)",
						remedy: "fix the runner-serving check above first.",
					});
				}
			} finally {
				await client.dispose().catch(() => {});
			}
		}

		for (const r of results) printResult(r);

		const allOk = results.every((r) => r.ok);
		console.log("");
		console.log(allOk ? "cairn doctor: all checks passed" : "cairn doctor: one or more checks FAILED (see remedies above)");
		return allOk ? 0 : 1;
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
