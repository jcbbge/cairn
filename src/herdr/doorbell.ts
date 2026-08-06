#!/usr/bin/env bun
// The gate's Herdr doorbell bridge (task 2 of the WS-C brief).
//
// A small, standalone host-side process — never imported into the actor or
// the engine — that holds one persistent, event-driven connection (WebSocket,
// via rivetkit's `connect()` + `.on()`) to a single gate actor (one
// trajectory). It is the only thing in this repo that calls `herdr
// notification show` on the gate's behalf, and the only thing that sets or
// clears the nQ pane token (src/herdr/tokens.ts).
//
// Trigger mechanism is push-shaped by construction: `.on("opened"/"answered")`
// delivers over the actor's own WebSocket broadcast the instant `ask`/`answer`
// call `c.broadcast(...)` — there is no polling loop anywhere in this file.
//
// Lifecycle: one bridge process per trajectory, spawned by whoever needs
// doorbell coverage for that trajectory (the `ask` CLI verb spawns one for
// the duration of its own blocking wait; tests/gate.test.ts spawns one
// directly to measure notification latency). It exits cleanly on SIGINT/
// SIGTERM (closing its connection first) and prints a single `{"kind":
// "ready", ...}` line once its subscription is live, so a launcher can do a
// bounded readiness wait instead of guessing a sleep duration. It holds no
// state that must survive its own process — the parent is responsible for
// not leaking it (see ask.ts's spawn/kill discipline and the pgrep evidence
// in ws-c-notes.md).
//
// Usage: bun src/herdr/doorbell.ts <trajectory> [--orchestrator]
//
// --orchestrator additionally subscribes to the orchestrator actor's own
// human-gate events (gateOpened/gateAnswered) for the same trajectory,
// alongside gate.ts's ask/answer coverage above (fixes the WS-F acceptance
// report's 3b finding: orchestrator gates rang no doorbell and set no pane
// token). This is opt-in, not automatic, on purpose: the orchestrator
// actor's createState REQUIRES real plan input (OrchestratorInput), and
// rivetkit's client exposes no read-only "connect only if it already
// exists" accessor — only getOrCreate, which creates on ANY call (including
// .connect()) if the actor is missing, with input left undefined absent
// createWithInput. Subscribing unconditionally would silently spin up a
// broken orchestrator actor for every ordinary gate-only trajectory this
// bridge already serves by default (spawned by every plain `cairn ask`) —
// so orchestrator coverage is requested explicitly by a caller that already
// knows an orchestrator plan owns this trajectory.
import type { Registry } from "rivetkit";
import { createClient } from "rivetkit/client";
import type { gate } from "../actors/gate";
import type { orchestrator } from "../actors/orchestrator";
import { clearQuestionToken, setQuestionToken } from "./tokens";

type CairnRegistry = Registry<{ gate: typeof gate; orchestrator: typeof orchestrator }>;

const argv = process.argv.slice(2);
const trajectory = argv[0];
const coverOrchestrator = argv.includes("--orchestrator");
if (!trajectory) {
	console.error("usage: bun src/herdr/doorbell.ts <trajectory> [--orchestrator]");
	process.exit(1);
}

function logLine(obj: Record<string, unknown>) {
	console.log(JSON.stringify({ ts: new Date().toISOString(), ...obj }));
}

function truncate(s: string, max = 200): string {
	return s.length <= max ? s : `${s.slice(0, max - 3)}...`;
}

async function fireNotification(title: string, body: string) {
	try {
		const proc = Bun.spawn(
			["herdr", "notification", "show", title, "--body", body, "--sound", "request"],
			{ stdout: "pipe", stderr: "pipe" },
		);
		const code = await proc.exited;
		if (code !== 0) {
			const stderr = await new Response(proc.stderr).text();
			logLine({ kind: "notification_error", error: stderr.trim() || `exit ${code}` });
		}
	} catch (err) {
		logLine({
			kind: "notification_error",
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

const client = createClient<CairnRegistry>(
	process.env.RIVET_ENDPOINT ?? "http://localhost:6420",
);
const conn = client.gate.getOrCreate([trajectory]).connect();

conn.on(
	"opened",
	(q: { id: string; star: string; topic: string; question: string; options?: { pane?: string }; ts: string }) => {
		logLine({ kind: "opened", id: q.id, star: q.star, topic: q.topic });
		void fireNotification(`cairn: question from ${q.star}`, truncate(q.question));
		if (q.options?.pane) {
			void setQuestionToken(q.options.pane, q.question);
		}
	},
);

conn.on(
	"answered",
	(a: { id: string; star: string; topic: string; pane?: string; answer: string; answeredBy: string; ts: string }) => {
		logLine({ kind: "answered", id: a.id, answeredBy: a.answeredBy });
		if (a.pane) {
			void clearQuestionToken(a.pane);
		}
	},
);

let orchConn: ReturnType<ReturnType<typeof client.orchestrator.getOrCreate>["connect"]> | undefined;
if (coverOrchestrator) {
	const orchHandle = client.orchestrator.getOrCreate(["orchestrator", trajectory]);
	orchConn = orchHandle.connect();

	orchConn.on(
		"gateOpened",
		(g: { id: string; wave: number; question: string; ts: string; pane?: string }) => {
			logLine({ kind: "orchestrator_gate_opened", id: g.id, wave: g.wave });
			void fireNotification(`cairn: orchestrator gate (wave ${g.wave})`, truncate(g.question));
			if (g.pane) {
				void setQuestionToken(g.pane, g.question);
			}
		},
	);

	orchConn.on(
		"gateAnswered",
		(g: { id: string; wave: number; answer: string; answeredBy: string; ts: string; pane?: string }) => {
			logLine({ kind: "orchestrator_gate_answered", id: g.id, answeredBy: g.answeredBy });
			if (g.pane) {
				void clearQuestionToken(g.pane);
			}
		},
	);
}

// `conn.on(...)` above only registers local handlers — it does not wait for
// the WebSocket to be live. Printing "ready" before `conn.ready` resolves is
// a real race: a launcher that treats "ready" as "subscribed" could call
// `ask` before the subscription actually exists server-side, missing the
// broadcast entirely (observed this session as an "opened" line that never
// arrived). `conn.ready` resolves once the connection reaches "connected"
// (WebSocket open + Init message received) — that is the actual readiness
// signal.
await conn.ready;
if (orchConn) await orchConn.ready;
logLine({ kind: "ready", trajectory, orchestrator: coverOrchestrator });

let shuttingDown = false;
async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	try {
		// `dispose()`, not `disconnect()` — the client connection proxy treats
		// any unrecognized method name as a remote action call, so
		// `.disconnect()` would actually try (and fail) to invoke an action
		// named "disconnect" on the gate actor. `dispose()` is the real
		// connection-teardown method.
		await conn.dispose();
		if (orchConn) await orchConn.dispose();
	} finally {
		process.exit(0);
	}
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
