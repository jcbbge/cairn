import { actor } from "rivetkit";
import { db } from "rivetkit/db";
import { newTrace, type Trace, type TraceKind } from "../schema";

// Internal row shape held in c.db; `seq` is insertion order, never exposed
// on the wire (the Trace type on the wire is exactly the frozen contract).
type TraceRow = {
	seq: number;
	id: string;
	ts: string;
	star: string;
	topic: string;
	kind: TraceKind;
	body: string;
	weight: number;
};

type CompostRow = TraceRow & { compostedAt: string };

function rowToTrace(row: TraceRow): Trace {
	return {
		id: row.id,
		ts: row.ts,
		star: row.star,
		topic: row.topic,
		kind: row.kind,
		body: row.body,
		weight: row.weight,
	};
}

export type EmitInput = {
	star: string;
	topic: string;
	kind: TraceKind;
	body: string;
	weight?: number;
};

export type ReadQuery = {
	topic?: string;
	kind?: TraceKind;
	sinceTs?: string;
	limit?: number;
};

export type CompostTrace = Trace & { compostedAt: string };

export type DesireLine = {
	star: string;
	count: number;
	totalWeight: number;
	lastTs: string;
};

type NebulaInput = {
	decayIntervalMs?: number;
	decayFactor?: number;
	decayFloor?: number;
};

// Decay config lives in persisted `state`, not `vars`: this rivetkit build's
// native runtime always calls createVars(ctx, undefined) — creation `input`
// never reaches it (see ws-b-notes.md). createState does receive it.
type NebulaState = {
	decayIntervalMs: number;
	decayFactor: number;
	decayFloor: number;
};

const DEFAULT_DECAY_INTERVAL_MS = 60_000;
const DEFAULT_DECAY_FACTOR = 0.9;
const DEFAULT_DECAY_FLOOR = 0.1;

// cron.every() enforces a 5,000ms floor engine-side (see ws-b-notes.md).
const MIN_CRON_INTERVAL_MS = 5_000;

function buildWhere(query: ReadQuery): { where: string; params: unknown[] } {
	const conditions: string[] = [];
	const params: unknown[] = [];
	if (query.topic !== undefined) {
		conditions.push("topic = ?");
		params.push(query.topic);
	}
	if (query.kind !== undefined) {
		conditions.push("kind = ?");
		params.push(query.kind);
	}
	if (query.sinceTs !== undefined) {
		conditions.push("ts > ?");
		params.push(query.sinceTs);
	}
	return {
		where: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
		params,
	};
}

export const nebula = actor({
	db: db({
		onMigrate: async (client) => {
			await client.execute(`
				CREATE TABLE IF NOT EXISTS traces (
					seq INTEGER PRIMARY KEY AUTOINCREMENT,
					id TEXT NOT NULL UNIQUE,
					ts TEXT NOT NULL,
					star TEXT NOT NULL,
					topic TEXT NOT NULL,
					kind TEXT NOT NULL,
					body TEXT NOT NULL,
					weight REAL NOT NULL
				)
			`);
			await client.execute(
				"CREATE INDEX IF NOT EXISTS idx_traces_topic ON traces(topic)",
			);
			await client.execute(
				"CREATE INDEX IF NOT EXISTS idx_traces_kind ON traces(kind)",
			);
			await client.execute(`
				CREATE TABLE IF NOT EXISTS compost (
					seq INTEGER PRIMARY KEY AUTOINCREMENT,
					id TEXT NOT NULL UNIQUE,
					ts TEXT NOT NULL,
					star TEXT NOT NULL,
					topic TEXT NOT NULL,
					kind TEXT NOT NULL,
					body TEXT NOT NULL,
					weight REAL NOT NULL,
					compostedAt TEXT NOT NULL
				)
			`);
		},
	}),

	createState: (_c, input: NebulaInput): NebulaState => ({
		decayIntervalMs: Math.max(
			input?.decayIntervalMs ?? DEFAULT_DECAY_INTERVAL_MS,
			MIN_CRON_INTERVAL_MS,
		),
		decayFactor: input?.decayFactor ?? DEFAULT_DECAY_FACTOR,
		decayFloor: input?.decayFloor ?? DEFAULT_DECAY_FLOOR,
	}),

	// Runs on every wake (first boot included): idempotent, so re-asserting
	// the same recurring alarm on every start is safe (cron.every upserts by
	// name), which is how the alarm survives a crash/restart.
	onWake: async (c) => {
		await c.cron.every({
			name: "decay",
			interval: c.state.decayIntervalMs,
			action: "_decayTick",
		});
	},

	actions: {
		emit: async (c, input: EmitInput): Promise<Trace> => {
			const trace = newTrace({
				star: input.star,
				topic: input.topic,
				kind: input.kind,
				body: input.body,
				weight: input.weight,
			});
			await c.db.execute(
				"INSERT INTO traces (id, ts, star, topic, kind, body, weight) VALUES (?, ?, ?, ?, ?, ?, ?)",
				trace.id,
				trace.ts,
				trace.star,
				trace.topic,
				trace.kind,
				trace.body,
				trace.weight,
			);
			c.broadcast("trace", trace);
			// WS-M: fire-and-forget registration with the trajectory index actor
			// (src/actors/index.ts) -- an internal actor-to-actor call, never
			// allowed to fail or slow down a real emit. This actor's own key IS
			// the trajectory (c.key = [trajectory]); it's the only generic,
			// always-hit chokepoint any trajectory's first activity passes
			// through, so it's the one place that can solve "which trajectories
			// exist" without polling or a second, separately-maintained list.
			void c
				.client()
				.index.getOrCreate(["global"])
				.touch({ trajectory: String(c.key[c.key.length - 1] ?? trace.topic), ts: trace.ts })
				.catch(() => {});
			return trace;
		},

		read: async (c, query: ReadQuery = {}): Promise<Trace[]> => {
			const { where, params } = buildWhere(query);
			const limit = query.limit ?? 100;
			const rows = await c.db.execute<TraceRow>(
				`SELECT seq, id, ts, star, topic, kind, body, weight FROM traces ${where} ORDER BY seq ASC LIMIT ?`,
				...params,
				limit,
			);
			return rows.map(rowToTrace);
		},

		readCompost: async (c, query: ReadQuery = {}): Promise<CompostTrace[]> => {
			const { where, params } = buildWhere(query);
			const limit = query.limit ?? 100;
			const rows = await c.db.execute<CompostRow>(
				`SELECT seq, id, ts, star, topic, kind, body, weight, compostedAt FROM compost ${where} ORDER BY seq ASC LIMIT ?`,
				...params,
				limit,
			);
			return rows.map((row) => ({
				...rowToTrace(row),
				compostedAt: row.compostedAt,
			}));
		},

		// Desire lines: which stars have walked this topic's trail most,
		// most-walked first (frequency, ties broken by accumulated weight).
		lines: async (c, topic: string): Promise<DesireLine[]> => {
			const rows = await c.db.execute<{
				star: string;
				count: number;
				totalWeight: number;
				lastTs: string;
			}>(
				`SELECT star, COUNT(*) as count, SUM(weight) as totalWeight, MAX(ts) as lastTs
				 FROM traces WHERE topic = ? GROUP BY star ORDER BY count DESC, totalWeight DESC`,
				topic,
			);
			return rows.map((row) => ({
				star: row.star,
				count: Number(row.count),
				totalWeight: Number(row.totalWeight),
				lastTs: row.lastTs,
			}));
		},

		// Internal: engine-scheduled only (leading underscore excludes it from
		// the client's typed action proxy). Never call this directly.
		_decayTick: async (c) => {
			const { decayFactor, decayFloor } = c.state;
			const compostedAt = new Date().toISOString();
			await c.db.execute("UPDATE traces SET weight = weight * ?", decayFactor);
			await c.db.execute(
				`INSERT INTO compost (id, ts, star, topic, kind, body, weight, compostedAt)
				 SELECT id, ts, star, topic, kind, body, weight, ? FROM traces WHERE weight < ?`,
				compostedAt,
				decayFloor,
			);
			await c.db.execute("DELETE FROM traces WHERE weight < ?", decayFloor);
		},
	},
});
