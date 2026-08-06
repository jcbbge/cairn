#!/usr/bin/env bash
# One-click installer: fresh clone -> running engine + runner, ready for the
# quickstart in README.md. Safe to re-run (idempotent): an existing .env is
# never touched, `docker compose up -d` and `bun install` are no-ops when
# already satisfied, and an already-running runner is detected and left
# alone instead of duplicated (a real duplicate-runner bug was found and
# fixed during onboarding verification -- see .madewell/work/reports/ws-j-notes.md).
#
# Usage: ./scripts/setup.sh   (run from anywhere inside the repo, or from its root)
set -uo pipefail
cd "$(dirname "$0")/.."

die() {
	echo "" >&2
	echo "setup.sh: FAILED -- $1" >&2
	exit 1
}

step() {
	echo "==> $1"
}

# --- 1. Prerequisites ------------------------------------------------------

step "Checking prerequisites"

command -v docker >/dev/null 2>&1 ||
	die "Docker is required but not found. Install Docker Desktop (https://docs.docker.com/get-docker/), then re-run ./scripts/setup.sh."

docker info >/dev/null 2>&1 ||
	die "Docker is installed but its daemon isn't reachable. Start Docker (e.g. open Docker Desktop) and wait for it to finish starting, then re-run ./scripts/setup.sh."

docker compose version >/dev/null 2>&1 ||
	die "The 'docker compose' plugin (v2) isn't available. Update Docker Desktop, or install the compose plugin, then re-run ./scripts/setup.sh."

command -v bun >/dev/null 2>&1 ||
	die "Bun is required but not found. Install it: curl -fsSL https://bun.sh/install | bash -- then open a new shell (or 'source' your shell profile) and re-run ./scripts/setup.sh."

command -v openssl >/dev/null 2>&1 ||
	die "openssl is required to generate a local admin token but wasn't found on PATH. Install it via your OS package manager, then re-run ./scripts/setup.sh."

echo "    docker, docker compose, bun, openssl -- all present."

# --- 2. .env ----------------------------------------------------------------

if [ -f .env ]; then
	step ".env already exists -- leaving it untouched"
else
	step "Creating .env with a freshly generated admin token"
	[ -f .env.example ] || die ".env.example is missing from this checkout -- the repo may be incomplete."
	cp .env.example .env
	TOKEN="$(openssl rand -hex 24)"
	sed -i.bak "s/changeme/${TOKEN}/g" .env && rm -f .env.bak
	echo "    .env created; RIVET__AUTH__ADMIN_TOKEN and RIVET_ENDPOINT are wired to the same fresh token."
fi

# --- 3. Engine --------------------------------------------------------------

step "Bringing up the engine (docker compose up -d)"
docker compose up -d || die "docker compose up -d failed -- see the docker output above for the reason."

step "Waiting for the engine to report healthy (bounded, up to 90s)"
health="unknown"
for _ in $(seq 1 90); do
	health="$(docker inspect cairn-engine --format '{{.State.Health.Status}}' 2>/dev/null || echo unknown)"
	[ "$health" = "healthy" ] && break
	sleep 1
done
[ "$health" = "healthy" ] ||
	die "cairn-engine did not become healthy within 90s (last status: ${health}). Check 'docker compose logs cairn-engine'."
echo "    cairn-engine is healthy."

# --- 4. Dependencies ---------------------------------------------------------

step "Installing dependencies (bun install)"
bun install || die "bun install failed -- see the bun output above for the reason."

# --- 5. Runner ----------------------------------------------------------------

RUNNER_LOG="/tmp/cairn-runner-$(basename "$(pwd)").log"

# Uses `cairn doctor`'s exit code, not a grep on `cairn status`'s JSON: d021
# (reproduced live on the machine this fix was written on) showed a status
# check pinned to one FIXED probe key can get permanently poisoned by
# stuck-sqlite engine state after certain restart sequences, reporting
# "down" forever even while the substrate works fine -- doctor (and status,
# now sharing the same probe) uses a brand-new random key every call instead,
# so this wait can never hang on that class of false-down report.
runner_reports_up() {
	bun run src/cli/index.ts doctor >/dev/null 2>&1
}

if runner_reports_up; then
	step "Runner already up -- not starting a second one"
elif pgrep -f "scripts/run-runner.sh" >/dev/null 2>&1; then
	step "scripts/run-runner.sh is already running (reconnecting to the engine) -- not starting a second one"
else
	step "Starting the supervised runner (scripts/run-runner.sh), detached"
	nohup ./scripts/run-runner.sh >"${RUNNER_LOG}" 2>&1 &
	disown
	echo "    runner supervisor started (pid $!), log: ${RUNNER_LOG}"
fi

step "Waiting for 'cairn doctor' to report all-up (bounded, up to 150s -- envoy reconnection after a fresh start can take a while, see README's 'Runner resilience')"
runner_up=0
for _ in $(seq 1 150); do
	if runner_reports_up; then
		runner_up=1
		break
	fi
	sleep 1
done
[ "$runner_up" -eq 1 ] ||
	die "The runner did not report up within 150s. Check ${RUNNER_LOG} for its output, and 'docker compose logs cairn-engine' for the engine side."

# --- 6. Done ------------------------------------------------------------------

cat <<EOF

You're live. Engine and runner are both up.

Try these first:
  bun run src/cli/index.ts doctor
  bun run src/cli/index.ts emit my-trajectory build trace "hello cairn"
  bun run src/cli/index.ts read my-trajectory
  bun run src/cli/index.ts top

Next: docs/ONBOARDING.md walks through a guided first hour.
EOF
