#!/usr/bin/env bash
# Run against a freshly built pengy-phase4:trial image. For Kubernetes, load it into the cluster first.
set -eu
cd "$(dirname "$0")/.."
export PENGY_SMOKE_KIND="${1:?use docker or kubernetes}"
export PENGY_SMOKE_NAME="pengy-smoke-$(openssl rand -hex 4)"
export PENGY_SMOKE_PORT=${PENGY_SMOKE_PORT:-47819}
export PENGY_SMOKE_TOKEN="$(openssl rand -hex 24)"
export PENGY_SECRET_KEY="$(openssl rand -hex 32)"
export PENGY_SESSION_KEY="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_USER=postgres
export POSTGRES_DB=pengy
export PENGY_DATABASE_URL="postgres://pengy:$POSTGRES_PASSWORD@postgres:5432/pengy"
export PENGY_ALLOWED_INTERNAL_HOSTS=vendor
export PENGY_PROXY_HOSTS=registry.npmjs.org
image=pengy-phase4:trial
name="$PENGY_SMOKE_NAME"
folder=$(mktemp -d)
cleanup() {
  if [ "$PENGY_SMOKE_KIND" = docker ]; then
    docker ps -aq --filter "label=pengy.smoke=$name" | while read -r id; do docker rm -fv "$id" >/dev/null; done
    docker network rm "$name" "$name-engine" >/dev/null || true
  else
    kubectl delete namespace "$name" --wait=false >/dev/null || true
  fi
  rm -rf "$folder"
}
vendor="import {existsSync} from 'node:fs'; import {startVendor} from '/vendor.ts'; const vendor = await startVendor(undefined, {port: 8080, address: '0.0.0.0'}); let count = 0; setInterval(() => {if (vendor.held.length > count) { count = vendor.held.length; console.log('holding',count) }; if (existsSync('/tmp/release')) vendor.release()}, 500)"
case "$PENGY_SMOKE_KIND" in
  docker)
    trap cleanup EXIT
    docker network create "$name" >/dev/null
    docker network create --internal "$name-engine" >/dev/null
    run() { docker run -d --label "pengy.smoke=$name" --name "$name-$1" --network "$name" --network-alias "$1" "${@:2}" >/dev/null; }
    run postgres -e POSTGRES_USER -e POSTGRES_PASSWORD -e POSTGRES_DB postgres:16
    run vendor -v "$PWD/tests/support/fake-vendor.ts:/vendor.ts:ro" "$image" node --input-type=module -e "$vendor"
    run proxy -e PENGY_PROXY_HOSTS "$image" node apps/server/dist/index.js outgoing-proxy
    docker run -d --label "pengy.smoke=$name" --name "$name-engine" --network "$name-engine" --user 0 \
      -v /var/run/docker.sock:/var/run/docker.sock:ro -v "$PWD/deploy/docker/agent-socket.cfg:/usr/local/etc/haproxy/haproxy.cfg:ro" haproxy:3.2-alpine >/dev/null
    cat > "$folder/hub.yaml" <<EOF
version: 1
publicUrl: http://127.0.0.1:$PENGY_SMOKE_PORT
authenticators:
  token:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PENGY_SMOKE_TOKEN } }
compute:
  provisioner: docker
  image: $image
  dockerUrl: http://$name-engine:2375
  hubUrl: http://$name-hub:47800
EOF
    chmod 644 "$folder/hub.yaml"
    until docker exec "$name-postgres" pg_isready -h 127.0.0.1 -U postgres -d pengy >/dev/null; do sleep 1; done
    docker exec -i "$name-postgres" psql -U postgres -v ON_ERROR_STOP=1 <<EOF
CREATE ROLE pengy LOGIN PASSWORD '$POSTGRES_PASSWORD' NOSUPERUSER NOBYPASSRLS;
ALTER DATABASE pengy OWNER TO pengy;
EOF
    docker create --label "pengy.smoke=$name" --name "$name-hub" --network "$name" -p "127.0.0.1:$PENGY_SMOKE_PORT:47800" \
      -e PENGY_PRESET=docker -e PENGY_DATABASE_URL -e PENGY_SECRET_KEY -e PENGY_SESSION_KEY \
      -e PENGY_SMOKE_TOKEN -e PENGY_ALLOWED_INTERNAL_HOSTS -e "PENGY_OUTGOING_PROXY=http://$name-proxy:3128" \
      -v "$folder/hub.yaml:/hub.yaml:ro" "$image" node apps/server/dist/index.js --hub-config /hub.yaml >/dev/null
    docker network connect "$name-engine" "$name-hub"
    docker start "$name-hub" >/dev/null
    ;;
  kubernetes)
    kubectl create namespace "$name"
    trap cleanup EXIT
    kubectl -n "$name" create configmap vendor --from-file=vendor.ts=tests/support/fake-vendor.ts
    kubectl -n "$name" apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata: { name: postgres }
stringData: { POSTGRES_USER: postgres, POSTGRES_PASSWORD: "$POSTGRES_PASSWORD", POSTGRES_DB: pengy }
---
apiVersion: v1
kind: Pod
metadata: { name: postgres, labels: { app: postgres } }
spec:
  containers:
    - name: postgres
      image: postgres:16
      envFrom: [{ secretRef: { name: postgres } }]
      readinessProbe: { tcpSocket: { port: 5432 } }
---
apiVersion: v1
kind: Pod
metadata: { name: vendor, labels: { app: vendor } }
spec:
  containers:
    - name: vendor
      image: $image
      imagePullPolicy: Never
      command: [node, --input-type=module, -e, "$vendor"]
      volumeMounts: [{ name: vendor, mountPath: /vendor.ts, subPath: vendor.ts }]
  volumes: [{ name: vendor, configMap: { name: vendor } }]
EOF
    kubectl -n "$name" expose pod postgres --port 5432
    kubectl -n "$name" expose pod vendor --port 8080
    kubectl -n "$name" wait --for=condition=Ready pod/postgres pod/vendor --timeout=120s
    kubectl -n "$name" exec -i postgres -- psql -U postgres -v ON_ERROR_STOP=1 <<EOF
CREATE ROLE pengy LOGIN PASSWORD '$POSTGRES_PASSWORD' NOSUPERUSER NOBYPASSRLS;
ALTER DATABASE pengy OWNER TO pengy;
EOF
    helm install trial deploy/kubernetes/mempengy -n "$name" -f deploy/kubernetes/mempengy/examples/topology-agent-in-container.yaml \
      --set hub.image.repository=pengy-phase4,hub.image.tag=trial,hub.image.pullPolicy=Never,workspace.image.repository=pengy-phase4,workspace.image.tag=trial,workspace.image.pullPolicy=Never,secrets.create=true,database.secretName=trial \
      --set 'workspace.network.allowedHosts={registry.npmjs.org}' --wait --timeout 120s -f - <<EOF
secrets:
  extra:
    TEAM_TOKEN: "$PENGY_SMOKE_TOKEN"
    PENGY_DATABASE_URL: "$PENGY_DATABASE_URL"
    PENGY_ALLOWED_INTERNAL_HOSTS: vendor
EOF
    ;;
  *) exit 2 ;;
esac
node --import tsx tests/support/agent-smoke.ts
