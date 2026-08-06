// WS-H telemetry actor (Cairn) — the odometer, not analytics. Append-only
// usage rows recorded from the orchestrator's observation side (it watches
// nebula traces for usage signals that star.ts's event stream already
// carries — pi's turn_end.message.usage and sandbox-agent's ACP
// session/update usage_update + result.usage — never from star.ts itself).
import { actor, event } from "rivetkit";
import { db } from "rivetkit/db";

export type TelemetryRow = {
	ts: string;
	star: string;
	event: string;
	tokens?: number;
	costUsd?: number;
	meta?: string;
};

export type StarSummary = {
	star: string;
	events: number;
	tokens: number;
	costUsd: number;
	lastTs: string;
};

export type RecordInput = {
	star: string;
	event: string;
	tokens?: number;
	costUsd?: number;
	meta?: string;
	ts?: string;
};

export const telemetry = actor({
	db: db({
		onMigrate: async (client) => {
			await client.execute(`
				CREATE TABLE IF NOT EXISTS telemetry (
					seq INTEGER PRIMARY KEY AUTOINCREMENT,
					ts TEXT NOT NULL,
					star TEXT NOT NULL,
					event TEXT NOT NULL,
					tokens REAL,
					costUsd REAL,
					meta TEXT
				)
			`);
			await client.execute(
				"CREATE INDEX IF NOT EXISTS idx_telemetry_star ON telemetry(star)",
			);
		},
	}),

	events: {
		recorded: event<TelemetryRow>(),
	},

	actions: {
		record: async (c, input: RecordInput): Promise<TelemetryRow> => {
			const row: TelemetryRow = {
				ts: input.ts ?? new Date().toISOString(),
				star: input.star,
				event: input.event,
				tokens: input.tokens,
				costUsd: input.costUsd,
				meta: input.meta,
			};
			await c.db.execute(
				"INSERT INTO telemetry (ts, star, event, tokens, costUsd, meta) VALUES (?, ?, ?, ?, ?, ?)",
				row.ts,
				row.star,
				row.event,
				row.tokens ?? null,
				row.costUsd ?? null,
				row.meta ?? null,
			);
			c.broadcast("recorded", row);
			return row;
		},

		summary: async (c): Promise<StarSummary[]> => {
			const rows = await c.db.execute<{
				star: string;
				events: number;
				tokens: number;
				costUsd: number;
				lastTs: string;
			}>(
				`SELECT star, COUNT(*) as events, COALESCE(SUM(tokens),0) as tokens, COALESCE(SUM(costUsd),0) as costUsd, MAX(ts) as lastTs
				 FROM telemetry GROUP BY star ORDER BY lastTs ASC`,
			);
			return rows.map((row) => ({
				star: row.star,
				events: Number(row.events),
				tokens: Number(row.tokens),
				costUsd: Number(row.costUsd),
				lastTs: row.lastTs,
			}));
		},
	},
});
