// `cairn ui` server: Bun.serve on 127.0.0.1, serving the single-page
// visualizer plus /state.json (snapshot) and /events (SSE, push-only --
// no polling loop feeds the client; EventSource's own browser-native
// reconnect is the only "retry" in the client/server wire path).
//
// Health and trajectory-discovery both need a bounded periodic check
// (documented, deliberate exceptions -- see substrate.ts's module comment
// for why compost polls, and discovery.ts for why the index list does):
// there is no engine-side push channel for "did the container come back
// up" or "does a brand-new trajectory now exist," so both are re-checked on
// a short bounded interval and only broadcast to clients when the result
// actually changes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkHealth, healthEquals, type Health } from "./health";
import { discoverTrajectories, addManualTrajectory, type TrajectorySummary } from "./discovery";
import { SubstrateHub, type PointEvent, type UiPoint } from "./substrate";
import { Embedder } from "./embed";
import { loadUiConfig } from "./config";

export type UiServerOptions = {
	port?: number;
	host?: string;
	endpoint?: string;
};

export type UiServerHandle = {
	port: number;
	url: string;
	stop: () => Promise<void>;
};

const HEALTH_INTERVAL_MS = 2000;
const DISCOVERY_INTERVAL_MS = 4000;
const APP_HTML_PATH = join(import.meta.dir, "app", "index.html");

function sseFormat(payload: unknown): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

export async function startServer(opts: UiServerOptions = {}): Promise<UiServerHandle> {
	const host = opts.host ?? "127.0.0.1";
	const port = opts.port ?? 6425;
	const endpoint = opts.endpoint ?? process.env.RIVET_ENDPOINT ?? "http://localhost:6420";

	const uiConfig = loadUiConfig();
	const embedConfig = uiConfig.embeddingsUrl && uiConfig.embeddingsModel
		? { url: uiConfig.embeddingsUrl, model: uiConfig.embeddingsModel }
		: null;

	const points = new Map<string, UiPoint>();
	const clients = new Set<ReadableStreamDefaultController>();

	function broadcast(payload: unknown): void {
		const chunk = sseFormat(payload);
		for (const controller of clients) {
			try {
				controller.enqueue(chunk);
			} catch {
				clients.delete(controller);
			}
		}
	}

	const embedder = new Embedder(embedConfig, (id, pos) => {
		const existing = points.get(id);
		if (!existing) return;
		const updated: UiPoint = { ...existing, pos, embedded: true, projected: true };
		points.set(id, updated);
		broadcast({ type: "point", point: updated });
	});

	function handlePointEvent(e: PointEvent): void {
		if (e.type === "remove") {
			points.delete(e.id);
			broadcast(e);
			return;
		}
		points.set(e.point.id, e.point);
		broadcast(e);
		if (embedder.configured && !embedder.isProjected(e.point.id)) {
			embedder.request(e.point.id, e.point.text);
		}
	}

	const hub = new SubstrateHub(endpoint, handlePointEvent);

	let health: Health | null = null;
	async function refreshHealth(): Promise<void> {
		try {
			const next = await checkHealth(endpoint, hub.getClient());
			if (!healthEquals(health, next)) {
				health = next;
				broadcast({ type: "health", health });
			} else {
				health = next;
			}
		} catch {
			// a failed health probe just means the previous known state stands
			// until the next tick -- never crash the server over a flaky check
		}
	}

	let trajectories: TrajectorySummary[] = [];
	let indexAvailable = false;
	async function refreshTrajectories(): Promise<void> {
		try {
			const result = await discoverTrajectories(hub.getClient());
			const changed =
				result.trajectories.length !== trajectories.length ||
				result.trajectories.some((t, i) => t.trajectory !== trajectories[i]?.trajectory || t.traceCount !== trajectories[i]?.traceCount);
			trajectories = result.trajectories;
			indexAvailable = result.indexAvailable;
			hub.setVisibleTrajectories(trajectories.map((t) => t.trajectory));
			if (changed) broadcast({ type: "trajectories", trajectories, indexAvailable });
		} catch {
			// keep the last known list; the next tick tries again
		}
	}

	// Independent bounded checks -- run concurrently so a slow/churned engine
	// costs startServer() the slower of the two, not their sum (both fall
	// through to a documented degraded/fallback state on their own; neither
	// can hang indefinitely).
	await Promise.all([refreshHealth(), refreshTrajectories()]);
	const healthTimer = setInterval(() => void refreshHealth(), HEALTH_INTERVAL_MS);
	const discoveryTimer = setInterval(() => void refreshTrajectories(), DISCOVERY_INTERVAL_MS);

	const appHtml = readFileSync(APP_HTML_PATH, "utf8");

	const server = Bun.serve({
		hostname: host,
		port,
		async fetch(req) {
			const url = new URL(req.url);

			if (url.pathname === "/" || url.pathname === "/index.html") {
				return new Response(appHtml, { headers: { "Content-Type": "text/html; charset=utf-8" } });
			}

			if (url.pathname === "/state.json") {
				return Response.json({
					generated: new Date().toISOString(),
					port,
					health,
					trajectories,
					indexAvailable,
					points: [...points.values()],
				});
			}

			if (url.pathname === "/events") {
				let ctrl: ReadableStreamDefaultController;
				const stream = new ReadableStream({
					start(controller) {
						ctrl = controller;
						clients.add(controller);
						controller.enqueue(": connected\n\n");
					},
					cancel() {
						clients.delete(ctrl);
					},
				});
				return new Response(stream, {
					headers: {
						"Content-Type": "text/event-stream",
						"Cache-Control": "no-cache",
						Connection: "keep-alive",
					},
				});
			}

			if (url.pathname === "/api/trajectories" && req.method === "POST") {
				try {
					const body = (await req.json()) as { trajectory?: string };
					if (!body?.trajectory || !body.trajectory.trim()) {
						return Response.json({ error: "trajectory required" }, { status: 400 });
					}
					addManualTrajectory(body.trajectory);
					await refreshTrajectories();
					return Response.json({ ok: true });
				} catch (err) {
					return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
				}
			}

			return new Response("not found", { status: 404 });
		},
	});

	async function stop(): Promise<void> {
		clearInterval(healthTimer);
		clearInterval(discoveryTimer);
		for (const controller of clients) {
			try {
				controller.close();
			} catch {
				// already closed
			}
		}
		clients.clear();
		server.stop(true);
		await hub.dispose();
	}

	return { port: server.port ?? port, url: `http://${host}:${server.port ?? port}`, stop };
}
