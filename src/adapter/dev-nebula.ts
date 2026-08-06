// Throwaway actor + registry used ONLY by tests/adapter.test.ts. Never
// imported by star.ts. WS-B's real nebula.ts (src/actors/nebula.ts) exposes
// this exact emit/read shape (confirmed by reading it directly) but isn't
// wired into the shared registry.ts yet (coordinator-owned file) — this
// actor type name is `nebula_dev_d` (never `nebula`) per the WS-D brief, so
// this dev runner can never collide with WS-B's real actor type on the
// shared engine.
import { actor, setup } from "rivetkit";
import type { Trace, TraceKind } from "./star";

type EmitInput = { star: string; topic: string; kind: TraceKind; body: string; weight?: number };
type ReadQuery = { topic?: string; kind?: TraceKind; sinceTs?: string; limit?: number };

export const nebula_dev_d = actor({
	state: { traces: [] as Trace[] },
	actions: {
		emit: (c, input: EmitInput): Trace => {
			const trace: Trace = {
				id: crypto.randomUUID(),
				ts: new Date().toISOString(),
				star: input.star,
				topic: input.topic,
				kind: input.kind,
				body: input.body,
				weight: input.weight ?? 1,
			};
			c.state.traces.push(trace);
			c.broadcast("trace", trace);
			return trace;
		},
		read: (c, query: ReadQuery = {}): Trace[] => {
			const filtered = c.state.traces.filter(
				(t) =>
					(query.topic === undefined || t.topic === query.topic) &&
					(query.kind === undefined || t.kind === query.kind) &&
					(query.sinceTs === undefined || t.ts > query.sinceTs),
			);
			return filtered.slice(0, query.limit ?? 100);
		},
	},
});

export function startDevNebulaRegistry() {
	return setup({ use: { nebula_dev_d } });
}
