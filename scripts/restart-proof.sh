#!/usr/bin/env bash
# Proves hello-actor durable state survives a `docker compose restart` of cairn-engine.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
source .env
set +a

before=$(bun run scripts/restart-proof-client.ts increment)
echo "counter after increment: $before"

echo "restarting cairn-engine..."
docker compose restart cairn-engine

echo "waiting for engine health..."
health="unknown"
for _ in $(seq 1 30); do
	health=$(docker inspect cairn-engine --format '{{.State.Health.Status}}' 2>/dev/null || echo unknown)
	if [ "$health" = "healthy" ]; then
		break
	fi
	sleep 1
done

if [ "$health" != "healthy" ]; then
	echo "FAIL: engine did not become healthy within timeout" >&2
	exit 1
fi

after=$(bun run scripts/restart-proof-client.ts get)
echo "counter after restart: $after"

if [ "$before" = "$after" ]; then
	echo "PASS: counter value $after survived restart"
	exit 0
else
	echo "FAIL: expected $before, got $after"
	exit 1
fi
