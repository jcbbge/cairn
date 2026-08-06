import { setup } from "rivetkit";
import { hello } from "./actors/hello";
import { nebula } from "./actors/nebula";
import { gate } from "./actors/gate";
import { orchestrator } from "./actors/orchestrator";
import { telemetry } from "./actors/telemetry";
import { trajectoryIndex } from "./actors/index";

function logRunner(obj: Record<string, unknown>) {
	console.error(JSON.stringify({ ts: new Date().toISOString(), source: "registry", ...obj }));
}

// rivetkit's Registry already installs its own SIGINT/SIGTERM handlers (see
// node_modules/rivetkit's #installSignalHandlers/#drain) and DOES exit
// cleanly on either signal -- but with no `shutdown.gracePeriodMs` set, that
// drain's own bound defaults to the engine's actor-stop-threshold or, absent
// that, 30 MINUTES. That is what WS-F's acceptance run actually hit: SIGTERM
// sent while the runner's engine connection was degraded, a 2s wait looked
// like "no effect," and the process was SIGKILLed -- not because no handler
// existed, but because the default grace window vastly exceeds any
// operator's patience. Bounding it here makes teardown finish quickly
// (verified empirically this session) without changing rivetkit's own
// signal-handling mechanism.
export const registry = setup({
	use: { hello, nebula, gate, orchestrator, telemetry, index: trajectoryIndex },
	shutdown: { gracePeriodMs: 5_000 },
});

// Turns a silent death into a logged one. WS-F's acceptance run observed
// this runner process die outright during `docker compose restart
// cairn-engine` with no crash trace (pgrep-confirmed dead, nothing in its
// own log) -- the death itself is intermittent and environment-shaped (see
// ws-i-notes.md), but an uncaught exception or rejection surfacing from the
// engine-connection layer should never again exit this process without a
// line explaining why.
process.on("uncaughtException", (err) => {
	logRunner({
		kind: "fatal",
		reason: "uncaughtException",
		error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
	});
	process.exit(1);
});

process.on("unhandledRejection", (reason) => {
	logRunner({
		kind: "fatal",
		reason: "unhandledRejection",
		error: reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason),
	});
	process.exit(1);
});

registry.start();
logRunner({ kind: "started", pid: process.pid, actors: Object.keys({ hello, nebula, gate, orchestrator, telemetry, index: trajectoryIndex }) });
