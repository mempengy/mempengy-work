#!/usr/bin/env bash
set -euo pipefail
image=mempengy-work-compute-smoke
docker build -f apps/server/Dockerfile -t "$image" .
docker run --rm --cap-drop ALL --security-opt no-new-privileges --entrypoint /bin/sh "$image" -ec '
  test "$(id -u)" -ne 0
  test -z "$(find /app -writable -print -quit)"
  touch /data/check /workspace/check "$HOME/check"
'
export PENGY_TEST_COMPUTE_IMAGE="$image"
export PENGY_TEST_DOCKER_SOCKET="${PENGY_TEST_DOCKER_SOCKET:-/var/run/docker.sock}"
node --import tsx --test tests/main/compute-server.test.ts
