// WS-M `cairn top` — one line per trajectory the index actor knows about
// (src/actors/index.ts), enriched live from nebula/gate's own public
// actions. Only trajectories that have emitted at least once since the
// index actor landed are listed; pre-existing trajectories from before this
// feature shipped won't appear (documented, not silently hidden -- see the
// NOTE printed under every render).
import { createClient } from "rivetkit/client";

const NEBULA_ACTOR = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";
const DEFAULT_INTERVAL_MS = 2000;

type TrajectorySummary = {
	trajectory: string;
	firstActivityTs: string;
	lastActivityTs: string;
	traceCount: number;
};

type Row = {
	trajectory: string;
	starsAlive: number;
	traces: number;
	openQuestions: number;
	openGates: number;
	firstActivityTs: string;
	lastActivityTs: string;
};

function parseFlags(args: string[]): { watch: boolean; intervalMs: number } {
	let watch = false;
	let intervalMs = DEFAULT_INTERVAL_MS;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--watch") watch = true;
		else if (args[i] === "--interval-ms") intervalMs = Number(args[++i]) || DEFAULT_INTERVAL_MS;
	}
	return { watch, intervalMs };
}

function relative(ts: string): string {
	const ms = Date.now() - Date.parse(ts);
	if (!Number.isFinite(ms) || ms < 0) return ts;
	const s = Math.floor(ms / 1000);
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.floor(h / 24)}d ago`;
}

function duration(fromTs: string, toTs: string): string {
	const ms = Date.parse(toTs) - Date.parse(fromTs);
	if (!Number.isFinite(ms) || ms < 0) return "?";
	const s = Math.floor(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${s % 60}s`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h${m % 60}m`;
	const d = Math.floor(h / 24);
	return `${d}d${h % 24}h`;
}

// A star is "live" if it has a claim trace with no later done/finding trace
// -- mirrors star.ts's own "exactly one terminal trace" contract, so this
// is reading that guarantee back, not inventing a second one.
function computeLiveStars(traces: any[]): number {
	const alive = new Map<string, boolean>();
	for (const t of traces) {
		if (t.kind === "claim") {
			if (!alive.has(t.star)) alive.set(t.star, true);
		} else if (t.kind === "done" || t.kind === "finding") {
			alive.set(t.star, false);
		}
	}
	let count = 0;
	for (const v of alive.values()) if (v) count++;
	return count;
}

// Derived entirely from the orchestrator's own trace markers
// (orchestrator:gate-open / orchestrator:gate-answered, star="orchestrator")
// -- never by calling the orchestrator actor directly. Calling
// orchestrator.getOrCreate() on a trajectory that never had a plan is a
// documented crash (createState requires real input; see ws-j-notes.md /
// ONBOARDING's "What to Expect"), so this reads the same facts back out of
// the trace store instead of risking that for every trajectory on every
// refresh.
function computeOpenOrchestratorGates(traces: any[]): number {
	const opened = new Set<string>();
	const answered = new Set<string>();
	for (const t of traces) {
		if (t.star !== "orchestrator") continue;
		let body: { marker?: string; gateId?: string } | undefined;
		try {
			body = JSON.parse(t.body);
		} catch {
			continue;
		}
		if (body?.marker === "orchestrator:gate-open" && body.gateId) opened.add(body.gateId);
		if (body?.marker === "orchestrator:gate-answered" && body.gateId) answered.add(body.gateId);
	}
	let open = 0;
	for (const id of opened) if (!answered.has(id)) open++;
	return open;
}

async function collectRow(client: any, summary: TrajectorySummary): Promise<Row> {
	const [traces, openQuestions] = await Promise.all([
		client[NEBULA_ACTOR]
			.getOrCreate([summary.trajectory])
			.read({ limit: 500 })
			.catch(() => [] as any[]),
		client.gate
			.getOrCreate([summary.trajectory])
			.open()
			.catch(() => [] as any[]),
	]);
	return {
		trajectory: summary.trajectory,
		starsAlive: computeLiveStars(traces ?? []),
		traces: summary.traceCount,
		openQuestions: (openQuestions ?? []).length,
		openGates: computeOpenOrchestratorGates(traces ?? []),
		firstActivityTs: summary.firstActivityTs,
		lastActivityTs: summary.lastActivityTs,
	};
}

function render(rows: Row[]): string {
	if (rows.length === 0) {
		return 'no trajectories in the index yet -- run `cairn emit <trajectory> <topic> trace "..."` to register one.';
	}
	const header = ["TRAJECTORY", "STARS", "TRACES", "OPEN-Q", "OPEN-GATES", "LAST-ACTIVITY", "AGE"];
	const body = rows.map((r) => [
		r.trajectory,
		String(r.starsAlive),
		String(r.traces),
		String(r.openQuestions),
		String(r.openGates),
		relative(r.lastActivityTs),
		duration(r.firstActivityTs, r.lastActivityTs),
	]);
	const table = [header, ...body];
	const widths = header.map((_, col) => Math.max(...table.map((row) => row[col].length)));
	return table.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ")).join("\n");
}

async function refreshOnce(client: any): Promise<string> {
	const summaries: TrajectorySummary[] = await client.index.getOrCreate(["global"]).list();
	const rows = await Promise.all(summaries.map((s: TrajectorySummary) => collectRow(client, s)));
	rows.sort((a, b) => Date.parse(b.lastActivityTs) - Date.parse(a.lastActivityTs));
	return render(rows);
}

const NOTE =
	"note: only trajectories with activity since the index actor landed are listed; older, pre-existing trajectories won't appear (by design, not a bug -- see ws-m-notes.md).";

const verb = {
	name: "top",
	description: "top [--watch] -- one line per trajectory: stars alive, traces, open Q/gates, last activity, age",
	run: async (args: string[]): Promise<number> => {
		const { watch, intervalMs } = parseFlags(args);
		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
		const client = createClient(endpoint) as any;
		try {
			if (!watch) {
				console.log(await refreshOnce(client));
				console.log("");
				console.log(NOTE);
				return 0;
			}

			// Bounded repaint loop -- an operator render tool, not product-code
			// polling. Explicitly permitted by the brief: there is no push-based
			// way to learn a BRAND NEW trajectory exists (the index actor has no
			// client-facing subscription, and by construction we don't know a
			// trajectory's name until its first touch lands) -- only a bounded
			// re-query of the index can surface it. Each tick is one bounded
			// round-trip, never a tight spin.
			let running = true;
			const stop = () => {
				running = false;
			};
			process.on("SIGINT", stop);
			process.on("SIGTERM", stop);
			while (running) {
				const rendered = await refreshOnce(client);
				console.clear();
				console.log(`cairn top -- refreshing every ${intervalMs}ms, Ctrl-C to exit`);
				console.log("");
				console.log(rendered);
				console.log("");
				console.log(NOTE);
				await new Promise((r) => setTimeout(r, intervalMs));
			}
			return 0;
		} finally {
			await client.dispose().catch(() => {});
		}
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
