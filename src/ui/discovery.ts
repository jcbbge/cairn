// Trajectory discovery for `cairn ui`. Primary source: WS-M's trajectory
// index actor (["index","global"]).list() -- real and live as of this
// session. Never call client.orchestrator.getOrCreate() here or anywhere
// else in this file: creating that actor with no input is a documented
// crash (ws-j-notes.md / ONBOARDING's "What to Expect"), and per its own
// index.ts, per-trajectory star/gate detail is deliberately NOT this
// actor's job -- substrate.ts derives that from nebula/gate directly.
//
// If the index actor is unreachable (older registry, engine down, or the
// action genuinely doesn't exist yet), this falls back to the nearest
// cairn.toml's trajectory plus anything added through the UI's manual
// "add trajectory" input -- never an empty, dead page.
import { loadUiConfig } from "./config";

// The index actor's own well-known key (["index","global"]) is hit by every
// trajectory's first emit (nebula.ts's fire-and-forget touch call) -- under
// sustained multi-file/multi-worker churn on a shared engine it can end up
// just as wedged as any other actor key this session hit repeatedly
// (no_envoys / actor_ready_timeout). Without a bound here, a stuck call
// would hang forever rather than falling through to the documented
// cairn.toml/manual fallback -- and anything awaiting discoverTrajectories()
// (startServer's own startup sequence) would hang with it.
const INDEX_LIST_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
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

export type TrajectorySummary = {
	trajectory: string;
	firstActivityTs: string;
	lastActivityTs: string;
	traceCount: number;
	source: "index" | "manual" | "config";
};

const manual = new Set<string>();

export function addManualTrajectory(name: string): void {
	const trimmed = name.trim();
	if (trimmed) manual.add(trimmed);
}

export function listManualTrajectories(): string[] {
	return [...manual];
}

export async function discoverTrajectories(
	client: any,
): Promise<{ trajectories: TrajectorySummary[]; indexAvailable: boolean }> {
	try {
		const list = (await withTimeout(
			client.index.getOrCreate(["global"]).list(),
			INDEX_LIST_TIMEOUT_MS,
			"index.list()",
		)) as Array<{
			trajectory: string;
			firstActivityTs: string;
			lastActivityTs: string;
			traceCount: number;
		}>;
		const known = new Set(list.map((t) => t.trajectory));
		const now = new Date().toISOString();
		const extra: TrajectorySummary[] = [];
		for (const name of manual) {
			if (!known.has(name)) {
				extra.push({ trajectory: name, firstActivityTs: now, lastActivityTs: now, traceCount: 0, source: "manual" });
			}
		}
		return {
			trajectories: [...list.map((t) => ({ ...t, source: "index" as const })), ...extra],
			indexAvailable: true,
		};
	} catch {
		const seed = loadUiConfig().seedTrajectory;
		const names = new Set<string>([...(seed ? [seed] : []), ...manual]);
		const now = new Date().toISOString();
		return {
			trajectories: [...names].map((name) => ({
				trajectory: name,
				firstActivityTs: now,
				lastActivityTs: now,
				traceCount: 0,
				source: seed === name ? ("config" as const) : ("manual" as const),
			})),
			indexAvailable: false,
		};
	}
}
