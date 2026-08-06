#!/usr/bin/env bash
# Restart-on-exit supervisor for `bun run src/registry.ts` (the long-lived
# rivetkit runner). Exists because the runner process itself can die outright
# when the engine restarts (docker compose restart cairn-engine) -- confirmed
# by WS-F's acceptance run (pgrep before/after: silent exit, no crash trace)
# and treated as an intermittent, environment-shaped design assumption (see
# .madewell/work/reports/ws-i-notes.md) rather than something with a
# deterministic repro. Supervision has to live OUTSIDE the process that can
# die -- an in-process watchdog dies with it. This IS pre-authorized by the
# shared contract's hard laws ("a restart-on-exit shell loop is acceptable
# and is not a polling loop"): each iteration blocks on the runner's own
# process exit: it never sleeps while the runner is healthy, only between
# restart attempts.
#
# Usage: scripts/run-runner.sh
set -uo pipefail
cd "$(dirname "$0")/.."

BACKOFF_SECS="${CAIRN_RUNNER_RESTART_BACKOFF_SECS:-2}"
attempt=0

while true; do
	attempt=$((attempt + 1))
	start_ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
	echo "[run-runner] starting attempt ${attempt} at ${start_ts}" >&2
	bun run src/registry.ts
	code=$?
	end_ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
	echo "[run-runner] registry exited code=${code} at ${end_ts}" >&2
	echo "[run-runner] restarting in ${BACKOFF_SECS}s -- note: envoy reconnection to the engine after a restart has been observed to take well over a minute (see README's 'Runner resilience' section), so 'restarted' does not mean 'serving again' yet" >&2
	sleep "${BACKOFF_SECS}"
done
