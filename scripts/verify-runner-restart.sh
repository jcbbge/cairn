#!/usr/bin/env bash
# Verification script (not a bun:test) for scripts/run-runner.sh's core claim:
# `docker compose restart cairn-engine` ends with the runner serving actors
# again with NO human intervention. Kept as a standalone script rather than a
# bun test because it drives the REAL long-lived runner process (not each
# test file's own self-contained dev registry), which would collide with
# other test files' actor registrations if run inside the same `bun test`
# process/session.
#
# Usage: scripts/verify-runner-restart.sh
set -uo pipefail
cd "$(dirname "$0")/.."

echo "[verify] starting scripts/run-runner.sh in the background"
./scripts/run-runner.sh > /tmp/verify-runner-restart.log 2>&1 &
SUP_PID=$!

cleanup() {
	echo "[verify] cleaning up (killing supervisor tree)"
	pkill -TERM -P "$SUP_PID" 2>/dev/null
	kill -TERM "$SUP_PID" 2>/dev/null
	sleep 1
	pkill -KILL -f "bun run src/registry.ts" 2>/dev/null
	pkill -KILL -f "run-runner.sh" 2>/dev/null
}
trap cleanup EXIT

echo "[verify] waiting for the runner to report up (bounded, tolerated in a verification script)"
for i in $(seq 1 60); do
	if bun run src/cli/index.ts status 2>/dev/null | grep -q '"runner":"up"'; then
		echo "[verify] runner up after ${i}s"
		break
	fi
	sleep 1
done

RESTART_START=$(date +%s)
echo "[verify] running docker compose restart cairn-engine at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker compose restart cairn-engine

echo "[verify] waiting (bounded, up to 240s) for the runner to serve actors again with NO human intervention"
RECOVERED=0
for i in $(seq 1 240); do
	if bun run src/cli/index.ts status 2>/dev/null | grep -q '"runner":"up"'; then
		NOW=$(date +%s)
		echo "[verify] RECOVERED after $((NOW - RESTART_START))s (no human intervention -- supervisor/process left untouched throughout)"
		RECOVERED=1
		break
	fi
	sleep 1
done

if [ "$RECOVERED" -eq 1 ]; then
	echo "[verify] PASS"
	exit 0
else
	echo "[verify] FAIL -- did not recover within 240s"
	exit 1
fi
