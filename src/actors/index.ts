// WS-M trajectory index actor (Cairn). The public client API has no "list
// actors of this type" method (ActorAccessor exposes get/getOrCreate/
// getForId/create only, confirmed by reading it directly) -- so "what
// trajectories exist" cannot be answered by querying the engine from
// outside. This actor is the registry-side answer: one well-known instance
// (key ["index","global"]) that other actors tell about their own activity
// via a plain internal action call (c.client(), the same mechanism
// orchestrator.ts's workflow steps use as step.client() -- infrastructure,
// not star-to-star RPC; the no-RPC law binds STARS, not the substrate's own
// actors). Everything else `cairn top` needs per-trajectory (live star
// claims, open questions, open orchestrator gates) is derived live from
// nebula/gate's own existing public actions at read time -- deliberately
// NOT pushed into this actor's state, to avoid ever calling
// orchestrator.getOrCreate() for a trajectory that never had a plan (that
// actor's createState requires real input; calling it with none is a known,
// documented crash -- see ws-j-notes.md / ONBOARDING's "What to Expect").
import { actor } from "rivetkit";
import { db } from "rivetkit/db";

type TrajectoryRow = {
	trajectory: string;
	firstActivityTs: string;
	lastActivityTs: string;
	traceCount: number;
};

export type TrajectorySummary = {
	trajectory: string;
	firstActivityTs: string;
	lastActivityTs: string;
	traceCount: number;
};

export type TouchInput = {
	trajectory: string;
	ts?: string;
};

export const trajectoryIndex = actor({
	db: db({
		onMigrate: async (client) => {
			await client.execute(`
				CREATE TABLE IF NOT EXISTS trajectories (
					trajectory TEXT PRIMARY KEY,
					firstActivityTs TEXT NOT NULL,
					lastActivityTs TEXT NOT NULL,
					traceCount INTEGER NOT NULL DEFAULT 0
				)
			`);
		},
	}),

	actions: {
		// Upsert: bumps lastActivityTs + traceCount, sets firstActivityTs only
		// on the trajectory's first-ever touch. Called from nebula.ts's emit
		// action (fire-and-forget, never allowed to fail a real emit).
		touch: async (c, input: TouchInput): Promise<void> => {
			const ts = input.ts ?? new Date().toISOString();
			const existing = await c.db.execute<TrajectoryRow>(
				"SELECT trajectory, firstActivityTs, lastActivityTs, traceCount FROM trajectories WHERE trajectory = ?",
				input.trajectory,
			);
			if (existing.length === 0) {
				await c.db.execute(
					"INSERT INTO trajectories (trajectory, firstActivityTs, lastActivityTs, traceCount) VALUES (?, ?, ?, 1)",
					input.trajectory,
					ts,
					ts,
				);
			} else {
				await c.db.execute(
					"UPDATE trajectories SET lastActivityTs = ?, traceCount = traceCount + 1 WHERE trajectory = ?",
					ts,
					input.trajectory,
				);
			}
		},

		list: async (c): Promise<TrajectorySummary[]> => {
			const rows = await c.db.execute<TrajectoryRow>(
				"SELECT trajectory, firstActivityTs, lastActivityTs, traceCount FROM trajectories ORDER BY lastActivityTs DESC",
			);
			return rows.map((row) => ({
				trajectory: row.trajectory,
				firstActivityTs: row.firstActivityTs,
				lastActivityTs: row.lastActivityTs,
				traceCount: Number(row.traceCount),
			}));
		},
	},
});
