#!/usr/bin/env bash
# The container smoke test for the `docker` preset: bring up the server and its database, join a compute container with a token,
# see the server use it, kill it, and see the same computer come back. Run from the repository root; needs docker, curl and jq.
set -euo pipefail

compose=(docker compose -f deploy/docker/compose.yaml)
export PENGY_SERVER_TOKEN=smoke-token PENGY_SECRET_KEY=smoke-secret POSTGRES_PASSWORD=smoke-password
url=http://127.0.0.1:47800

cleanup() { "${compose[@]}" --profile compute down -v >/dev/null 2>&1 || true; }
trap cleanup EXIT

call() {
  curl -fsS -X POST "$url/api/rpc" -H "authorization: Bearer $PENGY_SERVER_TOKEN" -H 'content-type: application/json' \
    -d "{\"channel\":\"$1\",\"args\":$2}"
}
wait_for() { # description, command...
  local what=$1; shift
  for _ in $(seq 1 90); do "$@" >/dev/null 2>&1 && return 0; sleep 2; done
  echo "Timed out waiting for: $what" >&2; "${compose[@]}" --profile compute logs --tail 40 >&2; exit 1
}
is_connected() { [ "$(call compute:list '[]' | jq -r '.result[0].isConnected')" = "$1" ]; }

"${compose[@]}" up -d --build hub postgres
wait_for 'the server to be ready' curl -fsS "$url/readyz"

export PENGY_JOIN_TOKEN
PENGY_JOIN_TOKEN=$(call compute:join '["smoke computer"]' | jq -r '.result.joinToken')
"${compose[@]}" --profile compute up -d --build compute
wait_for 'the computer to connect' is_connected true
runtime_id=$(call compute:list '[]' | jq -r '.result[0].runtimeId')

"${compose[@]}" kill -s SIGKILL compute
wait_for 'the server to notice the computer is gone' is_connected false

# The token is spent: this start has only the key the computer saved in its volume.
PENGY_JOIN_TOKEN= "${compose[@]}" --profile compute up -d compute
wait_for 'the same computer to come back' is_connected true
[ "$(call compute:list '[]' | jq -r '.result | length')" = 1 ] || { echo 'A second computer was made.' >&2; exit 1; }
[ "$(call compute:list '[]' | jq -r '.result[0].runtimeId')" = "$runtime_id" ] || { echo 'It is not the same computer.' >&2; exit 1; }
echo 'Smoke test passed.'
