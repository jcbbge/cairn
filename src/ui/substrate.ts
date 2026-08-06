// d015-resilient substrate watcher: the engine's own websockets reset under
// sustained connection churn (container-log-confirmed; see DECISIONS.md
// d015 and ws-i-notes.md) and a one-shot `.connect()` subscription has no
// way to recover from that on its own -- WS-I hit exactly this converting
// tests off single-lifetime push subscriptions. `cairn ui` is a
// long-lived product surface, not a short test, so it re-subscribes
// (dispose the stale connection, never `.disconnect()` -- that call proxies
// into a doomed action per ws-c-notes.md) with backoff, and falls back to
// bounded re-reads while a connection is down so the view never goes stale
// during an outage.
//
// Per trajectory this watches TWO independent connections:
//   - nebula: real trace push (`emit` broadcasts "trace"); also where
//     orchestrator gate markers (`orchestrator:gate-open` / `-answered`)
//     surface, since orchestrator.ts's workflow steps really do call
//     nebula's emit -- never call client.orchestrator.getOrCreate() here,
//     creating that actor with no input is a documented crash.
//   - gate: gate.ts's own nQ questions are NOT nebula traces (they live only
//     in the gate actor's own state) but it DOES broadcast "opened" /
//     "answered" events, exactly what ask.ts/doorbell.ts already subscribe
//     to -- so this is push-based too, seeded with one bounded `.open()`
//     snapshot call on (re)connect to catch pre-existing open questions.
//
// Compost has no broadcast event at all (the decay cron is server-side
// only) -- readCompost is polled on a long, bounded interval; this is the
// one deliberate exception to "no polling loops," documented here rather
// than silently.
import { createClient } from "rivetkit/client";
import { hashClusterPosition } from "./embed";

export type PointKind = "trace" | "claim" | "finding" | "done" | "compost" | "star" | "flare";

export type UiPoint = {
	id: string;
	kind: PointKind;
	ts: string;
	star: string | null;
	topic: string | null;
	trajectory: string;
	weight: number | null;
	text: string;
	pos: [number, number, number];
	embedded: boolean;
	projected: boolean;
	alive?: boolean;
	question?: string;
	answerLine?: string;
	resolved?: boolean;
};

export type PointEvent = { type: "point"; point: UiPoint } | { type: "remove"; id: string };

const NEBULA_FALLBACK_MS = 2500;
const GATE_FALLBACK_MS = 3000;
const COMPOST_POLL_MS = 20_000;
const FLARE_RESOLVE_LINGER_MS = 4000;
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15_000;
const DISPOSE_TIMEOUT_MS = 2000;

// A connection's own dispose() waits on a graceful close round-trip that can
// hang indefinitely against an actor the engine has otherwise wedged (this
// session hit exactly that: a specific actor key permanently stuck on
// "no_envoys" until the shared engine's state was cleared). Teardown --
// SIGINT on `cairn ui`, or a test's afterAll -- must never wait forever on
// one bad connection, so every dispose() call here is bounded and best-effort.
export async function boundedDispose(dispose: () => Promise<void>): Promise<void> {
	await Promise.race([
		dispose().catch(() => {}),
		new Promise<void>((resolve) => setTimeout(resolve, DISPOSE_TIMEOUT_MS)),
	]);
}

type ConnLike = {
	onOpen(cb: () => void): () => void;
	onClose(cb: () => void): () => void;
	onError(cb: (err: unknown) => void): () => void;
	dispose(): Promise<void>;
};

type ResilientOpts = {
	connect: () => ConnLike;
	onReconnect?: () => Promise<void>;
	fallbackPoll?: () => Promise<void>;
	fallbackIntervalMs: number;
	onStatus?: (up: boolean) => void;
};

// Generic reconnect-with-backoff wrapper: never trusts the SDK's own
// reported auto-reconnect to actually recover (empirically it doesn't,
// hence d015) -- on close/error it disposes the stale connection object
// outright and opens a brand new one.
class ResilientConn {
	private conn: ConnLike | null = null;
	private disposed = false;
	private backoffMs = INITIAL_BACKOFF_MS;
	private fallbackTimer: ReturnType<typeof setInterval> | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(private opts: ResilientOpts) {}

	start(): void {
		this.connect();
	}

	private connect(): void {
		if (this.disposed) return;
		let conn: ConnLike;
		try {
			conn = this.opts.connect();
		} catch {
			this.scheduleReconnect();
			return;
		}
		this.conn = conn;
		conn.onOpen(() => {
			this.backoffMs = INITIAL_BACKOFF_MS;
			this.stopFallback();
			this.opts.onStatus?.(true);
			void this.opts.onReconnect?.().catch(() => {});
		});
		conn.onClose(() => this.handleDrop());
		conn.onError(() => this.handleDrop());
	}

	private handleDrop(): void {
		if (this.disposed) return;
		this.opts.onStatus?.(false);
		this.startFallback();
		const stale = this.conn;
		this.conn = null;
		if (stale) void stale.dispose().catch(() => {});
		this.scheduleReconnect();
	}

	private scheduleReconnect(): void {
		if (this.disposed || this.reconnectTimer) return;
		const delay = this.backoffMs;
		this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 1.8);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
	}

	private startFallback(): void {
		if (this.fallbackTimer || !this.opts.fallbackPoll) return;
		this.fallbackTimer = setInterval(() => {
			void this.opts.fallbackPoll!().catch(() => {});
		}, this.opts.fallbackIntervalMs);
	}

	private stopFallback(): void {
		if (this.fallbackTimer) {
			clearInterval(this.fallbackTimer);
			this.fallbackTimer = null;
		}
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.stopFallback();
		const c = this.conn;
		this.conn = null;
		if (c) await boundedDispose(() => c.dispose());
	}
}

function textOf(topicOrTrajectory: string, body: unknown): string {
	return String(body ?? "").slice(0, 800) === "" ? topicOrTrajectory : `${topicOrTrajectory}: ${String(body ?? "").slice(0, 800)}`;
}

class TrajectoryWatcher {
	private starAlive = new Map<string, boolean>();
	private lastNebulaTs: string | null = null;
	private compostSeen = new Set<string>();
	private compostTimer: ReturnType<typeof setInterval> | null = null;
	private nebulaConn: ResilientConn;
	private gateConn: ResilientConn;

	constructor(
		private client: any,
		private trajectory: string,
		private emit: (e: PointEvent) => void,
	) {
		this.nebulaConn = new ResilientConn({
			connect: () => {
				const conn = this.client.nebula.getOrCreate([this.trajectory]).connect();
				conn.on("trace", (t: any) => this.handleTrace(t));
				return conn;
			},
			onReconnect: () => this.catchUpNebula(),
			fallbackPoll: () => this.catchUpNebula(),
			fallbackIntervalMs: NEBULA_FALLBACK_MS,
		});
		this.gateConn = new ResilientConn({
			connect: () => {
				const conn = this.client.gate.getOrCreate([this.trajectory]).connect();
				conn.on("opened", (q: any) => this.handleGateOpened(q));
				conn.on("answered", (a: any) => this.handleGateAnswered(a?.id ?? a?.questionId));
				return conn;
			},
			onReconnect: () => this.catchUpGate(),
			fallbackPoll: () => this.catchUpGate(),
			fallbackIntervalMs: GATE_FALLBACK_MS,
		});
	}

	start(): void {
		this.nebulaConn.start();
		this.gateConn.start();
		this.startCompost();
	}

	private async catchUpNebula(): Promise<void> {
		const handle = this.client.nebula.getOrCreate([this.trajectory]);
		const traces = await handle.read(this.lastNebulaTs ? { sinceTs: this.lastNebulaTs, limit: 200 } : { limit: 200 });
		for (const t of traces ?? []) this.handleTrace(t);
	}

	private async catchUpGate(): Promise<void> {
		const open = await this.client.gate.getOrCreate([this.trajectory]).open();
		for (const q of open ?? []) this.handleGateOpened(q);
	}

	private startCompost(): void {
		const tick = async () => {
			try {
				const handle = this.client.nebula.getOrCreate([this.trajectory]);
				const compost = await handle.readCompost({ limit: 30 });
				for (const c of compost ?? []) {
					if (this.compostSeen.has(c.id)) continue;
					this.compostSeen.add(c.id);
					this.emitPoint({
						id: `compost:${this.trajectory}:${c.id}`,
						kind: "compost",
						ts: c.ts,
						star: c.star ?? null,
						topic: c.topic ?? null,
						weight: typeof c.weight === "number" ? c.weight : 0,
						text: `${textOf(c.topic ?? this.trajectory, c.body)} (composted)`,
						clusterKey: `${c.topic ?? this.trajectory}:${c.star ?? "?"}`,
					});
				}
			} catch {
				// compost is a nice-to-have ember trail; never let a read failure here matter
			}
		};
		void tick();
		this.compostTimer = setInterval(tick, COMPOST_POLL_MS);
	}

	private handleTrace(t: any): void {
		if (!t) return;
		if (t.ts && (!this.lastNebulaTs || t.ts > this.lastNebulaTs)) this.lastNebulaTs = t.ts;
		const kind: PointKind = t.kind === "done" ? "done" : t.kind === "claim" ? "claim" : t.kind === "finding" ? "finding" : "trace";
		this.emitPoint({
			id: `trace:${this.trajectory}:${t.id}`,
			kind,
			ts: t.ts,
			star: t.star ?? null,
			topic: t.topic ?? null,
			weight: typeof t.weight === "number" ? t.weight : null,
			text: textOf(t.topic ?? this.trajectory, t.body),
			clusterKey: `${t.topic ?? this.trajectory}:${t.star ?? "?"}`,
		});
		this.updateStar(t);
		this.detectOrchestratorMarker(t);
	}

	// A star is "live" from its claim trace onward, "settled" the moment a
	// done or finding trace from the same star arrives -- reading back
	// star.ts's own "exactly one claim, exactly one terminal trace"
	// guarantee, not inventing a second liveness contract (mirrors `cairn
	// top`'s computeLiveStars).
	private updateStar(t: any): void {
		if (!t?.star) return;
		if (t.kind === "claim") {
			this.starAlive.set(t.star, true);
			this.emitStar(t.star, true, t.ts);
		} else if (t.kind === "done" || t.kind === "finding") {
			this.starAlive.set(t.star, false);
			this.emitStar(t.star, false, t.ts);
		}
	}

	private emitStar(star: string, alive: boolean, ts: string): void {
		this.emitPoint({
			id: `star:${this.trajectory}:${star}`,
			kind: "star",
			ts,
			star,
			topic: null,
			weight: null,
			text: `${star} — ${alive ? "active" : "settled"}`,
			clusterKey: star,
			alive,
		});
	}

	// Orchestrator gates ride the real nebula trace stream (orchestrator.ts
	// really does emit these via a cross-actor call) -- read the fact back
	// out of traces already flowing through handleTrace, never call
	// client.orchestrator.getOrCreate() for a trajectory that may never have
	// had a plan.
	private detectOrchestratorMarker(t: any): void {
		if (t?.star !== "orchestrator" || typeof t?.body !== "string") return;
		let body: { marker?: string; gateId?: string; question?: string } | undefined;
		try {
			body = JSON.parse(t.body);
		} catch {
			return;
		}
		if (body?.marker === "orchestrator:gate-open" && body.gateId) {
			this.handleGateOpened({ id: body.gateId, star: "orchestrator", question: body.question, ts: t.ts });
		} else if (body?.marker === "orchestrator:gate-answered" && body.gateId) {
			this.handleGateAnswered(body.gateId);
		}
	}

	private handleGateOpened(q: { id?: string; star?: string; question?: string; ts?: string }): void {
		if (!q?.id) return;
		const ts = q.ts ?? new Date().toISOString();
		this.emitPoint({
			id: `flare:${this.trajectory}:${q.id}`,
			kind: "flare",
			ts,
			star: q.star ?? null,
			topic: null,
			weight: null,
			text: q.question ?? "(question text unavailable)",
			clusterKey: q.star ?? q.id,
			question: q.question ?? "(question text unavailable)",
			answerLine: `cairn answer "${q.id}" "<answer>" --by <you>`,
		});
	}

	private handleGateAnswered(id: string | undefined): void {
		if (!id) return;
		const pointId = `flare:${this.trajectory}:${id}`;
		this.emit({
			type: "point",
			point: {
				id: pointId,
				kind: "flare",
				ts: new Date().toISOString(),
				star: null,
				topic: null,
				trajectory: this.trajectory,
				weight: null,
				text: "answered",
				pos: [0, 0, 0],
				embedded: false,
				projected: false,
				resolved: true,
			},
		});
		setTimeout(() => this.emit({ type: "remove", id: pointId }), FLARE_RESOLVE_LINGER_MS);
	}

	private emitPoint(input: {
		id: string;
		kind: PointKind;
		ts: string;
		star: string | null;
		topic: string | null;
		weight: number | null;
		text: string;
		clusterKey: string;
		alive?: boolean;
		question?: string;
		answerLine?: string;
	}): void {
		this.emit({
			type: "point",
			point: {
				id: input.id,
				kind: input.kind,
				ts: input.ts,
				star: input.star,
				topic: input.topic,
				trajectory: this.trajectory,
				weight: input.weight,
				text: input.text,
				pos: hashClusterPosition(input.clusterKey, input.id),
				embedded: false,
				projected: false,
				alive: input.alive,
				question: input.question,
				answerLine: input.answerLine,
			},
		});
	}

	async dispose(): Promise<void> {
		if (this.compostTimer) clearInterval(this.compostTimer);
		await Promise.all([this.nebulaConn.dispose(), this.gateConn.dispose()]);
	}
}

export class SubstrateHub {
	private client: any;
	private watchers = new Map<string, TrajectoryWatcher>();

	constructor(
		endpoint: string,
		private onEvent: (e: PointEvent) => void,
	) {
		this.client = createClient(endpoint);
	}

	getClient(): any {
		return this.client;
	}

	setVisibleTrajectories(names: string[]): void {
		const wanted = new Set(names);
		for (const name of wanted) {
			if (this.watchers.has(name)) continue;
			const watcher = new TrajectoryWatcher(this.client, name, this.onEvent);
			watcher.start();
			this.watchers.set(name, watcher);
		}
		for (const [name, watcher] of this.watchers) {
			if (wanted.has(name)) continue;
			void watcher.dispose();
			this.watchers.delete(name);
		}
	}

	async dispose(): Promise<void> {
		await Promise.all([...this.watchers.values()].map((watcher) => watcher.dispose()));
		this.watchers.clear();
		await boundedDispose(() => this.client.dispose());
	}
}
