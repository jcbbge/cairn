// WS-D star-runtime adapter (Cairn). Spawns a worker agent, posts a `claim`
// trace at start, streams meaningful events, and lands EXACTLY ONE terminal
// trace (`done` or `finding`) — so "finished" is a fact in the trace store,
// never an inference from process liveness. No star-to-star RPC; the only
// coordination surface is the nebula actor's `emit` action.
//
// Task 1 smoke verdict (2026-08-06, see .madewell/work/reports/ws-d-notes.md):
// claude works through sandbox-agent embedded mode. pi hangs — `createSession`
// never resolves (GET /v1/agents reports installed=false and sandbox-agent has
// no managed installer for pi, unlike its agent_manager.install_claude). pi
// therefore uses the pre-authorized headless fallback: a direct subprocess of
// the existing `pi` install, with liveness from the OS process exit event,
// never from watching stdout text.
import { createClient } from "rivetkit/client";
import { SandboxAgent } from "sandbox-agent";
import { local } from "sandbox-agent/local";
import { resolveAgentDefault } from "../config";

export type TraceKind = "trace" | "claim" | "finding" | "done";

// Mirrors the frozen shape in .madewell/work/packages/_shared-contract.md.
// Defined locally per the WS-D brief: never import WS-B's src/schema.ts.
export type Trace = {
	id: string;
	ts: string;
	star: string;
	topic: string;
	kind: TraceKind;
	body: string;
	weight: number;
};

export type SpawnAgent = "claude-code" | "pi";

export type SpawnStarOptions = {
	trajectory: string;
	/** Omit to pick up cairn.toml's [agents] default (or role-specific entry, see `role`); falls back to "pi" if no config exists either. */
	agent?: SpawnAgent;
	/** [agents] role key to look up when `agent` is omitted (e.g. "reviewer"). Defaults to "default". */
	role?: string;
	prompt: string;
	cwd?: string;
	/** If this star runs inside an existing Herdr pane, rename it to the star's role. */
	herdrPaneId?: string;
	rivetEndpoint?: string;
};

const FALLBACK_AGENT: SpawnAgent = "pi";

type StarPath = "sandbox-agent" | "headless";

type StarRecord = {
	starId: string;
	agent: SpawnAgent;
	path: StarPath;
	pid?: number;
	sandboxPort?: number;
	terminal: boolean;
};

// Read lazily (not as a module-level const) so a test process can set
// CAIRN_NEBULA_ACTOR after this module is first imported but before spawnStar
// is called — ES module top-level code runs at import time, before any
// statement in the importing file, so a frozen top-level const here would
// have already captured the default before a test got a chance to override it.
function actorName(): string {
	return process.env.CAIRN_NEBULA_ACTOR ?? "nebula";
}
const MAX_BODY_BYTES = 10_000;
// Above the sandbox-agent local provider's own internal SIGTERM-then-wait
// budget (5_000ms, see node_modules/sandbox-agent/dist/providers/local.js's
// handle.dispose()) so our own timeout never races ahead of a kill that is
// already in flight.
const DISPOSE_TIMEOUT_MS = 8_000;

// null = no sandbox-agent mapping for this Cairn agent id; drive it headless instead.
const SANDBOX_AGENT_HARNESS: Record<SpawnAgent, "claude" | null> = {
	"claude-code": "claude",
	pi: null,
};

const activeStars = new Map<string, StarRecord>();

export function getStarProcessId(starId: string): number | undefined {
	return activeStars.get(starId)?.pid;
}

export function getStarRecord(starId: string): Readonly<StarRecord> | undefined {
	const record = activeStars.get(starId);
	return record ? { ...record } : undefined;
}

export function getActiveStarIds(): string[] {
	return [...activeStars.keys()];
}

function truncateBody(body: string): string {
	if (body.length <= MAX_BODY_BYTES) return body;
	return `${body.slice(0, MAX_BODY_BYTES - 30)}...[truncated by ws-d adapter]`;
}

function makeClient(endpoint?: string) {
	return createClient(endpoint ?? process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
}

async function emit(
	client: any,
	trajectory: string,
	input: { star: string; topic: string; kind: TraceKind; body: string; weight?: number },
): Promise<Trace> {
	const result = await client[actorName()].getOrCreate([trajectory]).emit({
		star: input.star,
		topic: input.topic,
		kind: input.kind,
		body: truncateBody(input.body),
		weight: input.weight ?? 1,
	});
	return result as Trace;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`TIMEOUT after ${ms}ms`)), ms);
		promise.then(
			(v) => {
				clearTimeout(timer);
				resolve(v);
			},
			(e) => {
				clearTimeout(timer);
				reject(e);
			},
		);
	});
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0); // signal 0: no-op liveness probe, throws ESRCH if gone
		return true;
	} catch {
		return false;
	}
}

// `lsof -ti :port` (the original approach here, and sandbox-agent's OWN
// internal child-tracking) finds/kills the WRONG process for this binary.
// Verified empirically this session against the real
// @sandbox-agent/cli-darwin-arm64 binary: the pid lsof attributes to the
// port is consistently the pid the SDK's spawn() itself tracks, but `ps`
// shows the actual long-lived "sandbox-agent server ... --port N" process is
// a DIFFERENT pid (that pid + 1 in every observed run) — the binary forks
// internally after binding, and the parent/wrapper keeps holding the socket
// fd lsof reports while the real worker is a separate process. This is why
// WS-F found a real orphaned server surviving `sandbox.dispose()` (which
// never even tries to kill anything, see below) — and it's also why a naive
// switch to `sandbox.destroySandbox()` alone still doesn't reliably kill it:
// that call succeeds by the SDK's own accounting (its tracked child exits)
// while the actual worker keeps running. The only reliable way to find it is
// to match the real process by its own command-line `--port <port>`
// argument, not by socket ownership or by trusting which pid the spawn call
// itself returned.
async function pidForSandboxAgentServer(port: number): Promise<number | undefined> {
	const proc = Bun.spawn(["ps", "-ax", "-o", "pid,command"], { stdout: "pipe", stderr: "pipe" });
	const out = await new Response(proc.stdout).text();
	await proc.exited;
	for (const line of out.split("\n")) {
		const trimmed = line.trim();
		const spaceIdx = trimmed.indexOf(" ");
		if (spaceIdx === -1) continue;
		const pidStr = trimmed.slice(0, spaceIdx);
		const args = trimmed.slice(spaceIdx + 1).trim().split(/\s+/);
		const portFlagIdx = args.indexOf("--port");
		if (portFlagIdx !== -1 && args[portFlagIdx + 1] === String(port)) {
			return Number(pidStr);
		}
	}
	return undefined;
}

async function renamePane(paneId: string, label: string): Promise<{ ok: boolean; detail: string }> {
	try {
		const proc = Bun.spawn(["herdr", "pane", "rename", paneId, label], { stdout: "pipe", stderr: "pipe" });
		const [out, err] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		const code = await proc.exited;
		if (code === 0) return { ok: true, detail: out.trim() || "renamed" };
		return { ok: false, detail: `exit ${code}: ${(err || out).trim()}` };
	} catch (err) {
		return { ok: false, detail: err instanceof Error ? err.message : String(err) };
	}
}

async function* streamLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += value;
		let idx: number;
		while ((idx = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, idx);
			buffer = buffer.slice(idx + 1);
			if (line.length > 0) yield line;
		}
	}
	if (buffer.length > 0) yield buffer;
}

// Coarse pi --mode json event types worth a trace; per-token text_delta noise
// is dropped to keep the trace store readable and bodies small.
const PI_COARSE_EVENTS = new Set(["agent_start", "turn_start", "turn_end", "agent_end", "agent_settled", "error"]);

function shouldStreamPiEvent(line: string): boolean {
	try {
		const parsed = JSON.parse(line);
		return typeof parsed?.type === "string" && PI_COARSE_EVENTS.has(parsed.type);
	} catch {
		return true; // non-JSON stdout is unexpected — surface it rather than drop it silently
	}
}

/**
 * Spawn a star: a worker agent driving `claude-code` or `pi` against a
 * one-shot prompt. Returns once the `claim` trace has landed and the
 * underlying process/session is confirmed started — the rest (event
 * streaming, the terminal trace) continues in the background so a caller can
 * still observe or kill the star mid-run.
 */
export async function spawnStar(opts: SpawnStarOptions): Promise<string> {
	// Config-read seam (src/config.ts, cairn.toml's [agents] table): only
	// consulted when the caller doesn't specify an agent, so every existing
	// caller that always passes one explicitly is unaffected.
	const agent: SpawnAgent = opts.agent ?? (resolveAgentDefault(opts.role) as SpawnAgent | undefined) ?? FALLBACK_AGENT;
	const resolvedOpts: SpawnStarOptions = { ...opts, agent };

	const starId = `cairn-star-${crypto.randomUUID()}`;
	const path: StarPath = SANDBOX_AGENT_HARNESS[agent] ? "sandbox-agent" : "headless";
	const record: StarRecord = { starId, agent, path, terminal: false };
	activeStars.set(starId, record);

	if (path === "headless") {
		await runHeadless(starId, record, resolvedOpts);
	} else {
		await runSandboxAgent(starId, record, resolvedOpts);
	}

	return starId;
}

async function runHeadless(starId: string, record: StarRecord, opts: SpawnStarOptions): Promise<void> {
	const client = makeClient(opts.rivetEndpoint);
	const child = Bun.spawn(
		["pi", "-p", "--no-extensions", "--no-context-files", "--no-tools", "--mode", "json", opts.prompt],
		{ cwd: opts.cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	record.pid = child.pid;

	await emit(client, opts.trajectory, {
		star: starId,
		topic: opts.trajectory,
		kind: "claim",
		body: JSON.stringify({ starId, agent: opts.agent, path: "headless", pid: child.pid, cwd: opts.cwd ?? process.cwd() }),
	});

	if (opts.herdrPaneId) {
		const rename = await renamePane(opts.herdrPaneId, `star:${starId}`);
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "trace",
			body: `herdr pane rename ${opts.herdrPaneId}: ${rename.ok ? "ok" : "failed"} — ${rename.detail}`,
		}).catch(() => {});
	}

	void finishHeadless(starId, record, client, child, opts);
}

async function finishHeadless(
	starId: string,
	record: StarRecord,
	client: any,
	child: ReturnType<typeof Bun.spawn>,
	opts: SpawnStarOptions,
): Promise<void> {
	try {
		for await (const line of streamLines(child.stdout as ReadableStream<Uint8Array>)) {
			if (shouldStreamPiEvent(line)) {
				await emit(client, opts.trajectory, { star: starId, topic: opts.trajectory, kind: "trace", body: line }).catch(() => {});
			}
		}
	} catch {
		// stdout stream errors (e.g. the process was killed) must never suppress the terminal trace below
	}

	const exitCode = await child.exited;
	const signal = child.signalCode ?? null;
	record.terminal = true;
	// Clear bookkeeping BEFORE emitting the terminal trace: an observer reacting
	// to the trace (via its own emit-await or the actor's broadcast) must never
	// be able to see a "done"/"finding" star still listed as active.
	activeStars.delete(starId);

	if (exitCode === 0 && !signal) {
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "done",
			body: JSON.stringify({ starId, agent: opts.agent, exitCode }),
		}).catch(() => {});
	} else {
		const stderrTail = await new Response(child.stderr as ReadableStream<Uint8Array>).text().catch(() => "");
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "finding",
			body: JSON.stringify({ starId, agent: opts.agent, exitCode, signal, stderrTail: stderrTail.slice(-2000) }),
		}).catch(() => {});
	}

	await client.dispose().catch(() => {});
}

async function runSandboxAgent(starId: string, record: StarRecord, opts: SpawnStarOptions): Promise<void> {
	const client = makeClient(opts.rivetEndpoint);
	const harnessAgentId = SANDBOX_AGENT_HARNESS[opts.agent];
	if (!harnessAgentId) throw new Error(`spawnStar: no sandbox-agent mapping for agent "${opts.agent}"`);

	const sandbox = await SandboxAgent.start({ sandbox: local({ log: "pipe" }) });
	const port = Number(sandbox.sandboxId?.split(":").pop());
	const pid = Number.isFinite(port) ? await pidForSandboxAgentServer(port) : undefined;
	record.pid = pid;
	record.sandboxPort = Number.isFinite(port) ? port : undefined;

	await emit(client, opts.trajectory, {
		star: starId,
		topic: opts.trajectory,
		kind: "claim",
		body: JSON.stringify({
			starId,
			agent: opts.agent,
			path: "sandbox-agent",
			pid,
			port,
			note: "pid is the sandbox-agent server process; it supervises the claude subprocess it launches internally",
		}),
	});

	if (opts.herdrPaneId) {
		const rename = await renamePane(opts.herdrPaneId, `star:${starId}`);
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "trace",
			body: `herdr pane rename ${opts.herdrPaneId}: ${rename.ok ? "ok" : "failed"} — ${rename.detail}`,
		}).catch(() => {});
	}

	void finishSandboxAgent(starId, record, client, sandbox, harnessAgentId, opts);
}

async function finishSandboxAgent(
	starId: string,
	record: StarRecord,
	client: any,
	sandbox: SandboxAgent,
	harnessAgentId: "claude",
	opts: SpawnStarOptions,
): Promise<void> {
	try {
		const session = await sandbox.createSession({ agent: harnessAgentId, cwd: opts.cwd ?? "/tmp" });
		const unsubscribe = session.onEvent((event) => {
			void emit(client, opts.trajectory, {
				star: starId,
				topic: opts.trajectory,
				kind: "trace",
				body: JSON.stringify({ sender: event.sender, payload: event.payload }),
			}).catch(() => {});
		});

		const result = await session.prompt([{ type: "text", text: opts.prompt }]);
		unsubscribe();
		await sandbox.destroySession(session.id).catch(() => {});

		record.terminal = true;
		activeStars.delete(starId);
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "done",
			body: JSON.stringify({ starId, agent: opts.agent, result }),
		}).catch(() => {});
	} catch (err) {
		record.terminal = true;
		activeStars.delete(starId);
		await emit(client, opts.trajectory, {
			star: starId,
			topic: opts.trajectory,
			kind: "finding",
			body: `sandbox-agent session failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
		}).catch(() => {});
	} finally {
		// The orphaned sandbox-agent server WS-F found (PID 56118 survived a
		// normal session end) has two layered causes, both fixed here:
		// (1) `sandbox.dispose()` (the original call here, SandboxAgent's own
		//     method) only closes THIS client's live HTTP/WS connections — it
		//     never calls into the provider at all, so it never terminates the
		//     spawned server process. `destroySandbox()` is the method that
		//     actually calls `provider.destroy(rawSandboxId)`.
		// (2) Even `destroySandbox()`'s own kill targets the WRONG process:
		//     verified empirically this session against the real
		//     @sandbox-agent/cli-darwin-arm64 binary, the pid the SDK spawns
		//     and tracks internally is NOT the pid that ends up serving
		//     `--port <port>` — `ps` shows the real long-lived worker is a
		//     separate, later pid (see pidForSandboxAgentServer's comment).
		//     destroySandbox() is still called first: it's the SDK's own
		//     documented teardown (closes connections, cancels its own
		//     process-exit safety net cleanly) even though its process kill
		//     doesn't reach the real worker. The actual kill below targets
		//     `record.pid`, which was captured via pidForSandboxAgentServer
		//     (matched by the real process's own `--port` argument, not by
		//     socket/port ownership) at spawn time — a single kill -0 probe,
		//     no loop, since destroySandbox() above has already had its full
		//     timeout to settle.
		await withTimeout(sandbox.destroySandbox(), DISPOSE_TIMEOUT_MS).catch(() => {});
		if (record.pid !== undefined && isPidAlive(record.pid)) {
			try {
				process.kill(record.pid, "SIGKILL");
			} catch {
				// already dead
			}
		}
		await client.dispose().catch(() => {});
	}
}
