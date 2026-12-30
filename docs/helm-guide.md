# Helm chart guide

The chart at `deploy/kubernetes/mempengy` installs the server in every shape this repository supports, with every bundled sign-in method. You choose the shape by picking a values file from `deploy/kubernetes/mempengy/examples/` and changing the addresses and names in it. This page says which file to start from, what each one makes, and what every value does.

**Status.** The chart renders and its values are checked by `tests/helm-chart.test.ts`. The experimental agent deployment ran on Rancher Desktop k3s. See the [handover](handover-agent-in-container.md) for the scope of the tests.

## Agent pods (default server topology)

Start from `examples/topology-agent-in-container.yaml`. Set the public URL, image and Secret names. The Secret must contain the usual server keys (`PENGY_SECRET_KEY`, `PENGY_SESSION_KEY`), the PostgreSQL URL (`PENGY_DATABASE_URL`), and the sign-in token. Set `agentInContainer.enabled: true`, `hub.compute.provisioner: kubernetes` and `networkPolicy.enabled: true`. The cluster must enforce NetworkPolicy.

The chart runs a separate outgoing proxy with no server Secret or service account token. Agent pods may reach DNS, the hub and the proxy. `agentInContainer.allowedHosts` lists exact public hostnames. An empty list permits public destinations. The proxy supports HTTP on port 80 and HTTPS tunnels on port 443. Set `hub.compute.runtimeClassName` to an installed RuntimeClass for additional isolation. See the [provisioning guide](provisioning-guide.md) for the lifecycle.

## 1. Install

```bash
# 1. The keys the server reads. Keep the values somewhere safe; losing PENGY_SECRET_KEY loses the stored secrets.
kubectl create namespace pengy
kubectl -n pengy create secret generic mempengy \
  --from-literal=PENGY_SERVER_TOKEN="$(openssl rand -hex 24)" \
  --from-literal=PENGY_SECRET_KEY="$(openssl rand -hex 32)" \
  --from-literal=PENGY_SESSION_KEY="$(openssl rand -hex 32)" \
  --from-literal=OIDC_CLIENT_SECRET='…'          # whatever your values file reads with { env: NAME }

# 2. Install with the example closest to what you want.
helm install pengy deploy/kubernetes/mempengy -n pengy -f my-values.yaml

# 3. Check it.
helm test pengy -n pengy
```

Upgrade with `helm upgrade pengy deploy/kubernetes/mempengy -n pengy -f my-values.yaml`. The Hub config and the providers file are in a ConfigMap, and a change to either restarts the pods. `helm uninstall` keeps the data volume claim only if you named one with `persistence.existingClaim`; otherwise the chart made it and removes it.

The chart does not hold secrets. Every key of the Secret named in `secrets.existingSecret` becomes an environment variable of the server, so the same Secret carries the server's own keys and whatever the Hub config reads with `{ env: NAME }` (client secrets, tokens, a certificate). `secrets.create: true` makes a Secret with random keys for a trial; values you put in a Helm values file end up in the release record, so do not use it for anything real.

## 2. Pick a topology

| You want                                                                  | Start from                         | Presets and roles                                   | Needs                                            |
| ------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| One person, everything in one pod                                         | `topology-solo.yaml`               | `solo`                           | A volume                                         |
| A small trusted group, one server that also runs their commands           | `topology-team-shared-server.yaml` | `team`, `acknowledgeSharedTrust`   | A volume, a way to sign in                       |
| The server only; people join their own machines                           | `topology-control-only.yaml`       | `kubernetes`                       | https, a way to sign in                          |
| The server plus one computer you run in the cluster (build box, GPU node) | `topology-hub-joined-compute.yaml` | `kubernetes`, `joinedCompute`                       | A join code                                      |
| A pod for each person, started by the server (**the usual team setup**)   | `topology-hub-provisioned.yaml`    | `kubernetes`, `hub.compute.provisioner: kubernetes` | A way to sign in, an image registry              |
| Several servers behind one address                                        | `topology-hub-ha.yaml`             | `kubernetes`, `replicas: 3`                         | Postgres, ReadWriteMany storage, an object store |

How the shapes differ, in one sentence each:

- **solo / team** keep the old model: the server process runs people's commands itself. With a Hub that is only safe among people who trust each other, because a command can read the server's keys and other people's files. The chart refuses the combination until you set `acknowledgeSharedTrust: true`.
- **kubernetes** is the server alone (the `control` role). Commands run on _computers_: pods the server starts, a StatefulSet from this chart, or any machine that joins with a code. The server's pod runs no user commands.
- **Provisioned computers** are pods the server starts on demand and stops after `idleExitMinutes` (default 30). Their files are scratch unless you name storage (section 5). Everything about them, the Role, the fill-ins and the network fence, is described in [the provisioning guide](./provisioning-guide.md).
- **Several servers** share state through Postgres (`LISTEN`/`NOTIFY`), so any pod can answer any request. They also share one data volume, because settings and secrets are files on it. The limits that remain are in [the multi-server section of the roles document](./stage-3-roles-and-topology.md).

## 3. Pick how people sign in

Everything under `hub.authenticators` becomes the Hub config's `authenticators`, key for key; see [Hub authentication](./hub-authentication.md) for what each option means. Without `hub.enabled` there is no sign-in layer at all: one person, who uses `PENGY_SERVER_TOKEN`.

| You use                                               | Start from                | Module                           | Register with the provider                                                                               |
| ----------------------------------------------------- | ------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Nothing yet, or one shared password                   | `auth-token.yaml`         | `@mempengy/authenticator-token`  | Nothing                                                                                                  |
| Okta, Entra ID, Keycloak, Authentik, Google, Auth0    | `auth-oidc.yaml`          | `@mempengy/authenticator-oidc`   | Redirect `https://<host>/auth/<id>/callback`                                                             |
| Amazon Cognito                                        | `auth-oidc-cognito.yaml`  | `@mempengy/authenticator-oidc`   | Redirect `https://<host>/auth/cognito/callback`; step by step in [the Cognito guide](./cognito-guide.md) |
| GitHub or another OAuth 2.0 provider with no ID token | `auth-oauth2-github.yaml` | `@mempengy/authenticator-oauth2` | Redirect `https://<host>/auth/<id>/callback`                                                             |
| A SAML 2.0 identity provider                          | `auth-saml.yaml`          | `@mempengy/authenticator-saml`   | Metadata `https://<host>/auth/<id>/metadata`; **one replica**                                            |
| Several of the above at once                          | `auth-multiple.yaml`      | any                              | One entry each                                                                                           |
| Your own module (LDAP, a company SSO)                 | `auth-custom-module.yaml` | yours, from `hub.modulesDir`     | Whatever it needs                                                                                        |

`<id>` is the key under `authenticators` (`sso`, `github`, `corp-saml`). Secrets are never written in values: write `{ env: NAME }` and put `NAME` in the Secret. A user's id is `<authenticator id>:<subject>`, so the same person arriving through two authenticators is two users.

Rules the chart enforces for you: a Hub needs at least one authenticator, `publicUrl` (or `ingress.host`) should be set before any redirect-based sign-in, and SAML refuses more than one replica.

## 4. Policy and models

`policy-git-and-models.yaml` shows the settings that sit on top of any topology.

| Value                            | What it does                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub.roles.admin.groups`         | Groups (from the authenticator's `groupsClaim`) that are administrators.                                                                           |
| `hub.storage.quota`, `maxUpload` | Per-person storage limit and the largest upload (`20GB`, `500MB`).                                                                                 |
| `hub.git.*`                      | Whether people may add git credentials, which hosts they may be sent to, whether each chat needs the person's yes, and a branch prefix for pushes. |
| `modelProviders`                 | The `PENGY_PROVIDERS_FILE` document as YAML: models the server offers without anyone's key. See [self-hosting](./self-hosting.md).                 |
| `allowByok`, `allowByokHttp`     | Let Desktop users lend their own provider key for a session. Kept in memory, never in a database. The second also accepts plain http.              |
| `blob.url`                       | Where uploads go: `s3://bucket/prefix?region=…` (add `&endpoint=…&pathStyle=1` for MinIO). Empty means files on the data volume.                   |

## 5. Where people's files live

A pod the server starts is **scratch space**. Its files go when it stops. To make files last, name storage in the Hub config, as in `storage-nfs-home.yaml`: `hub.locations` says which folders appear in the computer, `hub.compute.backing` says what really holds them (`nfs`, an existing `pvc`, or `hostPath`), `homeLocation` and `workspaceRoot` say which of them is home and where projects live, and the identity attributes (`uid`, `gid`, `username`) make the pod run as the person so file ownership is right. [Provisioning guide, section 8](./provisioning-guide.md) is the reference.

A namespace enforcing Pod Security `baseline` or `restricted` forbids inline `nfs` and `hostPath` volumes: use `pvc` backing there.

## 6. What the chart fills in for you

With `hub.compute.provisioner: kubernetes`, any of these you leave out are set from the release: `image` (the chart's `image`, or `computeImage`), `hubUrl` (`http://<release>-hub.<namespace>.svc:<port>`) and `namespace` (the release's). The chart also makes the `Role` and `RoleBinding` that let the server create, get, list and delete pods in that namespace and nothing else, and the service account then keeps its API token. With no provisioner the service account has no token mounted.

`hub.rawConfig` replaces the whole generated file with your own YAML, for settings the chart does not model, or for `provisioner: docker` or `process` (which the chart otherwise refuses, because a cluster has no Docker socket to give).

## 7. Every value

| Group             | Values                                                                                                                                                                 | Notes                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Shape             | `preset`, `acknowledgeSharedTrust`, `replicas`, `publicUrl`                                                                                                            | `preset` is `solo`, `team` or `kubernetes`.                                                                                         |
| Images            | `image` (`pullPolicy` defaults to `Always`), `computeImage`, `imagePullSecrets`                                                                                        | One image, `ghcr.io/mempengy/mempengy-work-server`, serves every preset and computer. CI publishes it, or build it with `docker build -f apps/server/Dockerfile .`. For an image you built into the node (Rancher Desktop, kind) set `pullPolicy: Never`. `computeImage` is only for computers that need their own, such as one with more toolchains. |
| Secrets           | `secrets.existingSecret`, `secrets.create`, `serverToken`, `secretKey`, `sessionKey`, `extra`                                                                          | `PENGY_SESSION_KEY` must be the same on every replica.                                                                              |
| State             | `database.secretName`, `database.secretKey`, `blob.url`, `persistence.*`                                                                                               | `persistence.existingClaim` uses a claim you made. `enabled: false` is an `emptyDir`.                                               |
| Hub               | `hub.enabled`, `rawConfig`, `modulesDir`, `modules`, `authenticators`, `roles`, `storage`, `git`, `locations`, `compute`                                               | See sections 3 to 6.                                                                                                                |
| Models            | `modelProviders`, `allowByok`, `allowByokHttp`                                                                                                                         |                                                                                                                                     |
| Computers you run | `joinedCompute.enabled`, `replicas`, `joinTokenSecret`, `workspaceStorage`, `storageClass`, `resources`, `nodeSelector`, `tolerations`                                 | The join code is made in Settings and kept in a Secret under `PENGY_JOIN_TOKEN`.                                                    |
| Access            | `service.*`, `ingress.*`, `serviceAccount.*`, `rbac.create`                                                                                                            | Raise the ingress read and send timeouts: computers and browsers hold a WebSocket open.                                             |
| Isolation         | `networkPolicy.enabled`, `serverIngressFrom`, `computers.internet`, `privateRanges`, `extraEgress`                                                                     | Needs a network plugin that enforces NetworkPolicy (Calico, Cilium, and so on). `serverIngressFrom` limits who reaches the server; computers and `helm test` always can.                                                     |
| Availability      | `podDisruptionBudget.*`, `topologySpreadConstraints`, `affinity`, `resources`, `priorityClassName`                                                                     | A budget of 1 is made for you when `replicas` is above 1.                                                                           |
| Pod               | `podSecurityContext`, `securityContext`, `nodeSelector`, `tolerations`, `podAnnotations`, `podLabels`, `extraEnv`, `extraEnvFrom`, `extraVolumes`, `extraVolumeMounts` | The image runs as user 1001.                                                                           |

`values.yaml` carries a comment on every key, and `values.schema.json` makes Helm refuse a misspelt preset, access mode or provisioner before anything is made.

## 8. What the chart refuses, and why

| You set                                                                         | The chart says                                | Because                                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------- |
| `replicas` above 1 with no `database.secretName`                                | Needs a Postgres database                     | SQLite is one file on one pod.                                              |
| `replicas` above 1 without a ReadWriteMany data volume                          | Needs `persistence.accessMode: ReadWriteMany` | Settings and secrets are files every pod writes.                            |
| `replicas` above 1 with `solo` or `team`                                        | Use `preset: kubernetes`                      | Those presets keep people's files in the pod.                               |
| `replicas` above 1 with a SAML authenticator                                    | Run one replica, or use OIDC                  | SAML keeps its request and replay memory in one process.                    |
| `hub.enabled` with no authenticator                                             | Needs at least one authenticator              | Nobody could sign in.                                                       |
| Hub settings with `hub.enabled: false`                                          | Only apply with `hub.enabled: true`           | They would be ignored silently.                                             |
| Hub with `solo` or `team`, no `acknowledgeSharedTrust`                          | Commands run inside the server's pod          | The server enforces the same rule; this says so before the pod crash-loops. |
| A provisioner with `solo` or `team`                                             | Needs `preset: kubernetes`                    | Those presets run commands in the server's own pod.                         |
| `provisioner: kubernetes` with `rbac.create: false` and no service account name | Needs the right to create pods                | The server could not start anything.                                        |
| No `secrets.existingSecret` and `secrets.create: false`                         | Set one                                       | The server would start with no keys.                                        |

## 9. Not covered

- Cleaning up nonterminal pods a crashed server left behind when their lease cannot be recovered: an administrator can find them by the label `app.kubernetes.io/name=mempengy-compute`. Terminal workspace pods are removed by the provisioner's sweep.
- A `docker` or `process` provisioner in a cluster (use `hub.rawConfig` if you know you want it).
- Certificates and DNS: bring your own ingress controller and issuer.
- A Postgres server or an object store: the chart connects to one, it does not run one.
- Verification on a real cluster. See the status at the top.
