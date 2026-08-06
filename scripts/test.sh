#!/usr/bin/env bash
# Per-file sequential test runner — the CI contract for this repo (ruled by
# the coordinator after the WS-I gate investigation, 2026-08-06): a bare
# `bun test` (every tests/*.test.ts loaded into one process) reliably fails
# 2-4 late-running tests. Root cause is the self-hosted engine's own
# websockets resetting under sustained single-process connection churn
# ("Connection reset without closing handshake" in the engine's own
# container logs) — confirmed engine-level (reproduces on a freshly wiped
# engine, with bun's test concurrency forced to 1, and on a quiet host with
# healthy memory pressure), not something fixable from tests/**. Each test
# FILE here gets its OWN bun process — a standard CI sharding model — so no
# file's connection churn ever accumulates into another's. See README's
# Development section for the short version and ws-i-notes.md for the full
# diagnostic trail.
#
# Usage: scripts/test.sh
set -uo pipefail
cd "$(dirname "$0")/.."

FILES=(tests/*.test.ts)
declare -a ROWS
OVERALL_START=$(date +%s)

for f in "${FILES[@]}"; do
	echo ""
	echo "=== $f ==="
	OUTPUT=$(bun test "$f" 2>&1)
	CODE=$?
	echo "$OUTPUT" | tail -15

	PASS=$(echo "$OUTPUT" | grep -oE "^ [0-9]+ pass" | grep -oE "[0-9]+" | head -1)
	FAIL=$(echo "$OUTPUT" | grep -oE "^ [0-9]+ fail" | grep -oE "[0-9]+" | head -1)
	DURATION=$(echo "$OUTPUT" | grep -oE "\[[0-9.]+m?s\]$" | tail -1 | tr -d '[]')
	PASS=${PASS:-0}
	FAIL=${FAIL:-0}
	DURATION=${DURATION:-?}

	if [ "$CODE" -eq 0 ]; then
		ROWS+=("PASS|$f|$PASS|$FAIL|$DURATION")
	else
		ROWS+=("FAIL|$f|$PASS|$FAIL|$DURATION")
		echo ""
		echo "=== stopping: $f failed (stop-on-first-failure) ==="
		break
	fi
done

OVERALL_END=$(date +%s)

echo ""
echo "=== per-file summary (scripts/test.sh) ==="
printf "%-6s %-32s %6s %6s %10s\n" "RESULT" "FILE" "PASS" "FAIL" "DURATION"
FINAL_CODE=0
for row in "${ROWS[@]}"; do
	IFS='|' read -r result file pass fail duration <<< "$row"
	printf "%-6s %-32s %6s %6s %10s\n" "$result" "$file" "$pass" "$fail" "$duration"
	[ "$result" = "FAIL" ] && FINAL_CODE=1
done
echo ""
echo "total wall time: $((OVERALL_END - OVERALL_START))s"

exit $FINAL_CODE
