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
// Usage: bun src/herdr/doorbell.ts <trajectory>

import type { Registry } from "rivetkit";
import { createClient } from "rivetkit/client";
import type { gate } from "../actors/gate";
import { clearQuestionToken, setQuestionToken } from "./tokens";

type GateRegistry = Registry<{ gate: typeof gate }>;

const trajectory = process.argv[2];
if (!trajectory) {
	console.error("usage: bun src/herdr/doorbell.ts <trajectory>");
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

const client = createClient<typeof GateRegistry>(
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

// `conn.on(...)` above only registers local handlers — it does not wait for
// the WebSocket to be live. Printing "ready" before `conn.ready` resolves is
// a real race: a launcher that treats "ready" as "subscribed" could call
// `ask` before the subscription actually exists server-side, missing the
// broadcast entirely (observed this session as an "opened" line that never
// arrived). `conn.ready` resolves once the connection reaches "connected"
// (WebSocket open + Init message received) — that is the actual readiness
// signal.
await conn.ready;
logLine({ kind: "ready", trajectory });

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
	} finally {
		process.exit(0);
	}
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
