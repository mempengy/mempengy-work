# Stage 3: Mempengy Hub

Stage 3 turns the single-user server into a multi-user Hub: a Control Plane that owns identity, durable state and proxies, and ephemeral headless Compute Plane runtimes that run the agent loop. The host, pairing and managed-model foundations it builds on are described in [self-hosting.md](./self-hosting.md) and `packages/hub-sdk/README.md`.

## Status

This file is the original plan plus "As built" notes. Read the plan text as the intent, and the table below for what exists. Where the plan and the code differ, the code and [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md) win. Administrators should read [provisioning-guide.md](./provisioning-guide.md) instead.

| Step | Topic                          | State                                                                                                                                                                                                                 |
| ---- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.0  | Modules and packaging          | Built. Authenticators and model authorizers are loaded modules. **Provisioners are not**: Docker, Kubernetes and process are bundled code (`packages/core/src/provisioning/`), chosen by `compute.provisioner`.       |
| 3.1  | Authentication and tenancy     | Built (token, OIDC, OAuth2, SAML), with row-level security on Postgres. See [hub-authentication.md](./hub-authentication.md) and [hub-tenancy.md](./hub-tenancy.md).                                                  |
| 3.2  | Storage and quotas             | Built. Gaps: no one-off reconcile of blobs saved before the ledger, no per-group quota.                                                                                                                               |
| 3.3  | Control and compute split      | Built as a **workspace executor** (compute holds files, commands, jobs, search), not as a separate agent loop. A separate `loop` role, LLM proxy and MCP gateway are not built.                                       |
| 3.4  | Provisioner and lifecycle      | Built for process, Docker and Kubernetes, with leases, fencing and resume. Not built: sleeping and waking with kept files, `allowedFor` on profiles, crash cleanup, an awake-time limit. Never run on a real cluster. |
| 3.5  | Org policy and admin           | Partly built: storage limits, git policy, provisioning policy. The other flags and the connector catalog in 3.5 were not checked when this table was written.                                                         |
| 3.6  | Locations and home directories | Built for Docker and Kubernetes with `mount` delivery. Not built: `stage` delivery, per-project locations, the browse check in the interface.                                                                         |
|      | Shared state, replicas         | Built on Postgres (`LISTEN`/`NOTIFY`), tested with two real processes.                                                                                                                                                |
|      | Git credentials                | Built as an injecting egress proxy. Not built: device-flow sign-in, a credential helper, SSH.                                                                                                                         |
|      | Temporary computers            | Built: scratch space only, unsaved-work guard, `outputs/` sync, fresh-computer note, progress line.                                                                                                                   |

## Starting point

- `src/main/storage/` already has pluggable RDBMS (sqlite, postgres, mysql) and blob providers, with per-domain migrations under `src/main/domains/`. S3 is a new blob provider.
- `owner_id` exists on artifacts and comments (default `'local'`). `server/identity.ts` exposes `getUser`, and the model authorizer already takes a namespaced user ID.
- `ServerAuth` is token-only, and its sessions, the pairing codes, the BYOK store and the event hub live in process memory.
- The agent loop reaches stores directly in-process. There is no Control Plane / Compute Plane boundary.

## Decisions

1. **Replicas.** Hub 1.0 ships with a **single Control Plane replica** backed by Postgres and S3. State that must move out of process for multiple replicas sits behind interfaces from the start (`SessionStore`, `PairingStore`, `EventBus`, `KeyStore`) with in-memory implementations first. Multi-replica HA (shared sessions, cross-replica event fan-out, run ownership leases) is a follow-up that adds implementations, not a rewrite. See [Replica implications](#replica-implications).
2. **Authenticators, provisioners and model authorizers are modules, named by npm package or by file path.** The Hub ships ready-made modules as bundled packages (`@mempengy/authenticator-oidc`, `@mempengy/provisioner-kubernetes`, `@mempengy/model-authorizer-groups`, and so on) that use the same contract as an admin's own module. An admin names a package for the common case, or a file path (`./auth/ldap.mjs`) for something simple. See [3.0 Modules and packaging](#30-modules-and-packaging).
3. **SAML is in scope.** The first release includes a SAML 2.0 service provider.
4. **Bundled modules are separate packages from the start**, even before they are published to npm, so the structure is already publishable and a third party can ship a module with no change to the Hub.

## Replica implications

A single replica keeps one process holding these things:

| State                          | In-process today            | Effect with several replicas                                           |
| ------------------------------ | --------------------------- | ---------------------------------------------------------------------- |
| Web sessions and bearer tokens | `ServerAuth` map            | A request to another replica looks signed out.                         |
| Pairing codes                  | `PairingCodes`              | A code created on one replica cannot be exchanged on another.          |
| In-memory BYOK keys            | `DesktopKeys`               | A run on another replica has no key and pauses.                        |
| Event hub and chat deltas      | `EventHub`, WebSocket sinks | A client on replica A never sees deltas from a run owned by replica B. |
| Run ownership                  | In-process `RunCoordinator` | Two replicas could resume or cancel the same run.                      |
| Model authorization cache      | In-memory                   | Harmless, but stale per replica.                                       |

**Single replica (Hub 1.0).**

- Simplest: no coordination layer, and a restart is the only failure mode.
- A Control Plane restart drops live WebSocket connections and in-memory BYOK keys. Clients reconnect and runs that depended on BYOK pause until the client reconnects, which the brief already specifies.
- The Control Plane is a single point of failure, and rolling upgrades cause a short outage. This suits labs and small orgs; it does not meet an enterprise uptime requirement.
- Compute containers are separate, so a Control Plane restart should not kill running containers. Runs reconnect with their run token.

**Multi-replica HA (later).**

- Needs a shared session store (Postgres or Redis), a pub/sub bus for events (Postgres `LISTEN/NOTIFY` or Redis), and a lease per run so one replica owns it.
- The pairing store moves to the database. BYOK keys can only stay in memory, so a key must live on the replica that holds the client's socket. Runs that need BYOK would be pinned to that replica, or the key re-sent on failover.
- Adds Redis or similar as a dependency, and every feature that keeps a module-level `Map` needs an audit.
- Testing cost goes up: failover tests, split-brain on leases, sticky WebSocket behaviour.

**Cost of deciding now:** hiding the four stores behind interfaces is cheap and prevents the rewrite. Building the shared implementations is the expensive part, and we defer it.

## 3.0 Modules and packaging

Authenticators, provisioners and model authorizers are all loaded as modules by one loader. This step comes first, because every later step builds on it.

**Naming.** `module:` accepts three forms, resolved by one loader:

1. **A path** (starts with `.` or `/`): resolved against the config file. For simple, local modules.
2. **A bundled package** (`@mempengy/authenticator-oidc`, `@mempengy/provisioner-kubernetes`): shipped inside the server and resolved from its own dependencies, so no install step.
3. **Any other package name**: resolved from the admin's `modulesDir` (default `<configDir>/node_modules`).

**Resolution rules.**

- The Hub never runs `npm` and never installs at runtime. Admins install third-party packages themselves, for example in their image build with a lockfile.
- A bare name tries bundled packages first, then `modulesDir`. A bundled name cannot be shadowed from `modulesDir`; an admin can only add names the Hub does not bundle.
- Only modules named in the config are imported, and imports are lazy. The SAML and Kubernetes dependencies are not loaded unless configured, so the single-user server and Desktop stay light.
- At startup the Hub logs each module's resolved path and version, and refuses one whose `apiVersion` it does not support.
- An optional `modules.allow` list in the config restricts which names and paths may load.

**Model authorizers.** The Stage 2 model authorizer (`src/main/server/managed-models.ts`, `model-authorizer.ts`) already loads an administrator module, but only from a path and as a bare `default(options)` factory. It moves onto the shared loader:

- A `modelAuthorizers` entry takes the same `module:` forms as the other two. Existing path modules keep working: a module with no `apiVersion` is treated as version 1, and the factory receives `(options, context)` where older modules simply ignore the second argument.
- The user passed to `authorize` gains `groups` and `attributes` from the Hub identity, alongside the existing `id`, `name`, `email`, `claims`, `issuer` and `sessionGeneration`. Access and refresh tokens still arrive only when the admin sets `userCredentials` for that authorizer. They come from the authenticator's `credentials` result (see 3.1), never from a module's `sessionState`.
- The Stage 2 rules are unchanged and move into the SDK's conformance kit: fail closed, cache keyed by identity, provider and model, TTL cap, header validation, and redaction.
- One bundled package covers the common case without code. `@mempengy/model-authorizer-groups` allows models by group, for example:

```yaml
modelAuthorizers:
  by-group:
    module: '@mempengy/model-authorizer-groups'
    options:
      cacheTtlSeconds: 300
      rules:
        - groups: [researchers]
          models: ['company-models/*']
        - groups: [everyone]
          models: ['company-models/general-assistant']
```

Anything that needs token exchange or a call to an internal service stays an admin-written module, as Stage 2 describes.

**Trust.** A module runs inside the Control Plane process. A provisioner holds cluster credentials and an authenticator decides who is signed in, so a third-party package is fully trusted code. npm install scripts and transitive dependencies widen that exposure. The docs say so plainly and recommend pinning versions and a lockfile.

**Packaging.**

- Move the repo to npm workspaces (a `packages/` folder) with one package per module, plus `@mempengy/hub-sdk`.
- `@mempengy/hub-sdk` holds the TypeScript contract types, the conformance kit and helpers such as `context.render`. Module authors depend on it, so the contract and its tests live in one place.
- Bundled packages carry the Hub's version, which guarantees the contract matches. Publishing to npm can wait, but each package already has a complete `package.json` (name, `exports`, `peerDependencies` on the SDK) so that it can be published without restructuring. Publishing needs a decision on the `@mempengy` scope and a release process.
- The existing single `package.json` build must keep producing the Desktop app and the server image from the same sources.

## 3.1 Authentication and tenancy

### Authenticator contract

An authenticator is administrator-installed code, loaded the same way as a provisioner. An entry in `authenticators` names a module (a package, `module: @mempengy/authenticator-oidc`, or a path, `module: ./auth/ldap.mjs`; see [3.0](#30-modules-and-packaging)), opaque `options`, and the Hub-owned `attributes` map (see [3.6](#admin-configuration)). The module exports a default factory `(options, context) => Authenticator`. `context` has `configDir`, a redacting logger, a `fetch` with a timeout and redirects off by default, and `callbackUrl`, the URL the Hub allocated for this authenticator. Secrets in `options` use `{ env: NAME }` and are resolved before the module sees them. One Hub can enable several authenticators and the login page lists them.

```ts
interface Authenticator {
  readonly apiVersion: 1;
  readonly kind: 'redirect' | 'credentials';
  /** Credentials flows: the fields the Hub renders. A module never renders HTML. */
  readonly fields?: { name: string; label: string; secret?: boolean }[];
  /** Redirect flows: where to send the browser. `state` is kept by the Hub, bound to this browser, single use. */
  begin?(request: { loginHint?: string }): Promise<{ redirectUrl: string; state: Json }>;
  /** Redirect flows: the browser came back (GET or POST). Returns a verified result or throws. */
  complete?(
    request: { method: 'GET' | 'POST'; query: Record<string, string>; form: Record<string, string>; headers: Record<string, string> },
    state: Json
  ): Promise<AuthResult>;
  /** Credentials flows: verify what the user typed. */
  verify?(credentials: Record<string, string>): Promise<AuthResult>;
  /** Optional: new claims for a live session. `null` ends the session. */
  refresh?(session: { subject: string; sessionState: Json }): Promise<AuthResult | null>;
  /** Optional: single logout. */
  logout?(session: { subject: string; sessionState: Json }): Promise<{ redirectUrl?: string }>;
  /** Optional: a public document served at `/auth/<id>/metadata`, for example SAML service provider metadata. */
  metadata?(): { contentType: string; body: string };
}

interface AuthResult {
  subject: string; // stable and unique within this authenticator
  name?: string;
  email?: string;
  groups?: string[];
  claims: Record<string, unknown>; // anything; the Hub's `attributes` map reads from here
  sessionState?: Json; // for example a refresh token; kept encrypted by the Hub
  credentials?: { accessToken?: string; refreshToken?: string }; // only handed to a model authorizer the admin enabled for it; kept encrypted by the Hub
  expiresAt?: number;
}
```

Failures are typed so the Hub can show the right words without leaking detail: `denied` (valid sign-in, not allowed), `invalid` (wrong or tampered), `unavailable` (the identity provider could not be reached) and `expired`.

**What the Hub owns, so a module cannot weaken it:**

- Sessions, cookies, CSRF, rate limiting and lockout for credential flows, pairing, and Desktop sign-in.
- The callback routes (`/auth/<id>/callback`, GET or POST). A module registers no routes of its own.
- The `state` returned by `begin`: stored server-side, bound to the browser that started the flow, single use, with a short lifetime. Replay of a callback is therefore refused by the Hub, whatever the module does.
- The user ID: always `${authenticatorId}:${subject}`. A module cannot choose another authenticator's namespace.
- All HTML. The credential form is built from `fields` on the Hub's own origin. Credentials reach the module in memory only and are never logged.
- Attribute extraction (`attributes` reads `claims`), group handling, sign-in audit events and redaction.

**What the module owns:** proving identity. That includes validating signatures, issuer, audience, nonces and clock skew. A module should return the same `invalid` for an unknown user and a wrong password, so sign-in does not reveal which accounts exist.

**Session freshness.** The module may return `sessionState` (for example a refresh token). The Hub stores it encrypted per user and never sends it to the browser, to compute or to another module. The Hub calls `refresh` once a session is older than `refreshAfterSeconds` (default one hour) and, if `maxClaimAgeSeconds` is set, before a workspace starts with older claims. New claims update the attributes. A running workspace keeps its identity until it sleeps.

**Desktop.** Discovery (`/.well-known/mempengy`) lists each authenticator as `{ id, displayName, kind, fields? }`. For redirect kinds Desktop opens the system browser through the Hub's own PKCE pairing; any OAuth the module does with the upstream provider is separate and invisible to Desktop. For credentials kinds Desktop shows a form built from `fields` and posts it to the Hub over HTTPS.

**Trust and limits.** A module is trusted code in the Control Plane process. It gets per-call timeouts and a concurrency limit, and cannot read other sessions, stores or modules. A conformance kit (tampered response, replay, expired, wrong audience, clock skew, empty and wrong credentials, the same error for unknown user and wrong password) runs against the built-ins and is available to admins writing their own.

### Bundled authenticators in 1.0

Each is its own package under `@mempengy/`, bundled with the Hub, using the contract above with no private access to the Hub.

- **`@mempengy/authenticator-token` (single user):** existing behaviour.
- **`@mempengy/authenticator-oidc`:** discovery document, authorization code with PKCE, ID token validation (issuer, audience, nonce, signature, expiry), groups claim, refresh, RP-initiated logout.
- **`@mempengy/authenticator-oauth2`:** for providers without OIDC discovery, with configurable endpoints and a user-info URL. Lists which user-info fields become claims.
- **`@mempengy/authenticator-saml`:** SP-initiated login, signed assertion and response validation, metadata endpoint, optional encrypted assertions, replay protection, clock-skew limit, single logout best effort. Use a maintained SAML library; do not write XML signature code.
- **LDAP and anything else** are written by the admin. [Appendix B](#appendix-b-a-custom-ldap-authenticator) shows an LDAP module, which also serves as the test of the credentials flow.

### Tenancy

- Add `owner_id` to every core table (threads, projects, workspaces, usage, checkpoints, transcripts) alongside artifacts and comments, and scope every query by the request user. Background jobs and run state take an explicit owner.
- Make settings, provider keys, connector tokens and the BYOK store per user. Connector OAuth tokens are encrypted per user.
- On Postgres, set the user per transaction and enable **row-level security** on owned tables as defence in depth. Tests: a second user cannot read or write the first user's rows, both with RLS on and with it forced off (to catch a missing app-level filter). **Built:** see [Row-level security](database-migration-plan.md#row-level-security). The user is set on each connection as it leaves the pool, which covers transactions; the role must not skip row security.
- First sign-in provisions the user. Admin and member roles come from configured group mappings.

## 3.2 Storage and quotas

- **`S3BlobStore`** (S3, GCS, MinIO, R2) in `src/main/storage/providers/blob/`, content-addressed, streaming, tested against MinIO.
- **Quotas:** per-user storage quota and max upload size, enforced on blob upload, attachments and cloud-folder upload, with a typed friendly error and a usage readout in the UI.
- **State interfaces:** introduce `SessionStore`, `PairingStore`, `EventBus` and `KeyStore` with in-memory implementations and use them in `ServerAuth`, pairing, BYOK and the event hub. No behaviour change on one replica; this is what keeps multi-replica HA open (see [Replica implications](#replica-implications)).

## 3.3 Control Plane and Compute Plane split

Highest-risk step. **Start with a design spike** before building.

- **Spike:** list every store and service call the agent loop makes in-process (artifacts, transcripts, usage, checkpointer, settings, MCP, models). Classify each as control-plane client call, local to compute, or needs redesign. Output: a short design note and an effort estimate. Do not start the rest of 3.3 until it is reviewed. The design that was built is in [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md): three roles (`control`, `loop`, `compute`), the workspace executor as the seam, leases and fencing, and deployment presets. It replaced the run token, the LLM proxy and the Control Plane clients described below, which compute does not need because it never calls the Control Plane for data.
- **Split `bootCore`:** the Control Plane serves the UI, auth, stores and proxies. A headless agent runtime runs the loop, shell, git, LSP, the headless browser and optional stdio MCPs.
- **Run token:** short-lived and scoped to `runId`, the user and the project. It authorizes only the LLM proxy, the MCP gateway and the artifact API. Org keys, BYOK keys and MCP OAuth tokens never enter compute.
- **Client implementations:** compute talks to the Control Plane over the Stage 2 transport for artifacts (keeping `holdCursor` locking and versions), transcripts, usage and checkpoints.
- **Workspace files:** the compute plane owns the mounted volume. File listing, preview and download proxy through the Control Plane and wake the workspace on demand.

## 3.4 Provisioner and lifecycle

- **A provisioner is administrator-installed code**, loaded by the shared module loader like an authenticator or a model authorizer. A compute profile names a module (a package, `module: @mempengy/provisioner-kubernetes`, or a path, `module: ./provisioners/kubernetes.mjs`; see [3.0](#30-modules-and-packaging)) and passes it opaque `options`. The module exports a default factory `(options, context) => Provisioner`, where `context` has `configDir` and a redacting logger. Docker and Kubernetes ship as bundled packages (`@mempengy/provisioner-docker`, `@mempengy/provisioner-kubernetes`) that use the same contract; MicroVM and SLURM are admin-written or community packages.
- **Contract (`apiVersion: 1`):**
  - `serves(location)` answers, per location, whether and how the module can deliver it: `mount`, `stage`, whether the mount is `scoped` to the user, and whether it enforces read-only (see 3.6). The Hub never learns what backs a location (NFS, FUSE, a block device, a bind mount); that is configured in the module's own `options` and is the module's job. An admin cannot claim a capability in the Hub YAML.
  - `spawn(request)` is idempotent on `request.runtimeId`. The request carries the user's `id`, `name`, `email`, `groups` and `attributes` (a map of the named, validated values from the authenticator, such as `username`, `uid` or `gid`; the Hub does not interpret them and never passes raw claims), the `projectId`, the `workspace` and `locations` (each with only `id`, `name`, `path`, `access` and `delivery`), and `env` including an opaque run token. The module never sees claims, org keys, BYOK keys or connector tokens, and does not mint tokens.
  - `status`, `stop` (idempotent), and `list()` for **reconciliation**: after a Control Plane restart the Hub lists what the module created, adopts live runtimes, and reaps orphans. Modules tag everything with the Hub-assigned `runtimeId`.
  - Typed failures (`capacity`, `quota`, `image`, `timeout`, `invalidIdentity`) so the UI can say something friendly and the Hub can retry or queue.
- **Compute profiles** are the named kinds of workspace an admin offers, such as `standard`, `gpu` or `burst`. Each pairs a provisioner module and its options with a workspace volume, so a profile decides where a runtime runs, its size and which locations it can serve. `defaultProfile` applies to new projects. An optional `allowedFor` (groups, as for locations) limits who may pick a profile, and a project stores its profile, which the UI shows as the workspace type. With one profile, nothing about profiles appears in the UI.
- **The runtime dials out** to the Control Plane with its run token, so `spawn` returns no address and works behind NAT and in clusters.
- **Guardrails:** per-call timeouts and concurrency limits, redacted logs and errors, and a documented option to run a module in a child process later. A conformance test kit (spawn, idempotent spawn, status, stop, list, crash-then-adopt) is run against the reference modules and is available to admins writing their own.
- **Contract stability:** `apiVersion` is checked at load; additions are optional fields. The docs say plainly that the contract is small and versioned.
- **States:** `Active`, `Waiting for user`, `Sleeping`, with idle reaping, wake on demand (agent turn, opening workspace files, approving) and a status pill in the UI.
- **Reliability:** a heartbeat and lease detect dead containers (OOM, preemption, wall-time). The turn is marked interrupted and the user can **Resume where Pengy left off** from the checkpoint.
- **Approvals:** a run waiting on approval past the admin grace window (default 15 minutes) is checkpointed and the container sleeps. **Approve** wakes a container and resumes.

## 3.5 Org policy and admin

- Policy flags from a config file, enforced server-side and surfaced to the UI as capabilities: `allow_user_byok`, `allow_custom_connectors`, `allow_custom_stdio_mcp`, max upload size, per-user quota.
- **Connector catalog:** admin-curated one-click apps; users sign in with their own account, never a shared token.
- **Docs and deployment:** `docs/hub.md`, a Kubernetes reference manifest or Helm chart, and an acceptance checklist.

## 3.6 Server locations (shared mounts and home directories)

> **Built for the Docker and Kubernetes provisioners** (not `stage` delivery, per-project locations or the browse check); see "Locations and the person's own identity" in [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md) for what exists and where it differs.

Lets users use files that already live on the server, such as large datasets on a cluster's shared mounts or home directories, without downloading and re-uploading. The main use is reading and analysis; writing is supported but not the focus. Files are used **in place**; there is no import-and-index path in 1.0. A project that uses a location stores the location ID plus a relative path, never an absolute path.

### Admin configuration

A global `locations` list in the Hub config (one list for the whole Hub, no per-project mounts). A single-user Server takes the same list through `--location name=/path[:ro]`.

```yaml
locations:
  - id: shared-data
    name: Lab datasets
    path: /mnt/shared/datasets # path as seen inside compute
    access: read-only # default; or read-write
    visibleTo: [group:lab-members] # authenticator groups; omit for everyone
    delivery: [mount, stage] # preferred order, see below
  - id: home
    name: My home folder
    path: /homes/{identity.username}
    access: read-write
    delivery: [mount]
    isolation: scoped # mount only where the module can confine the user to their own directory
```

A location in the Hub config has only a name, the path where it appears in the workspace, read-only or read-write, who may see it, how it may be delivered, and an optional isolation requirement.

- **Two layers.** The compute profile's module attaches volumes (PVC, NFS, bind mount, SLURM node path), described in the module's own `options`. The `locations` list says who may see them, where they appear and how they are labelled. The full worked example is in [Appendix A](#appendix-a-kubernetes-with-nfs-home-directories-and-oauth2).
- **User attributes.** Each authenticator carries its own `attributes` map, because claim names and meanings differ between identity providers. Each entry names a value the Hub keeps with the session and hands to modules and templates, with a generic type and limits (for example `username: { claim: sub, as: path-segment }`). Types are `string`, `path-segment` and `integer` (with optional `min` and `max`). The Hub has no idea what an attribute means: `uid` and `gid` are just attributes, and it is the module that reads them. Templates may use only `{identity.<attribute>}` (and `{projectId}` for a workspace). A `path-segment` value that contains `/`, `..`, a NUL byte or is empty is rejected, so a crafted claim cannot escape a directory.
- **The Hub stays out of storage details.** It does not know whether a location is NFS, FUSE, a block device or a bind mount, or how a subdirectory is selected. The module's `options` map each location `id` (and the workspace) to its backing source, and the module sets that up. The Hub asks the module `serves(location)` at startup and fails fast if a location names no backing the module knows. A module renders per-user backing paths with `context.render(template, request)`, which uses the same safe `{identity.*}` substitution as the Hub, so a module does not concatenate raw values.
- **Missing attributes.** An attribute may set `fallback: <value>` (a fixed value the admin chooses), `required: true`, and `missingMessage` (plain words shown to the user when a required attribute is missing, for example "Your account has no Linux user ID, ask your administrator"). With none of these, a missing attribute is simply left out and the module applies its own default. A value that is present but fails its type or limits is always an error and never silently falls back, which would hide a misconfigured identity provider. Anything attribute-specific, such as refusing uid 0, belongs to the module (for example a `minUid` option), as do warnings about shared identities.
- **Running as the user.** A module may run the workspace as the user by reading attributes it knows (the Kubernetes module reads `uid` and `gid` into `securityContext`; a SLURM module uses the user's own account). The filesystem then enforces permissions, and `visibleTo` is a convenience on top. Where a module cannot map users, it says so through `serves()` and the location should be `access: read-only`, or `visibleTo` is the only guard, stated plainly in the admin docs.
- **Claim freshness.** Attributes are re-read when the Hub refreshes a session (see [Authenticator contract](#authenticator-contract)). A running workspace keeps its identity until it sleeps.
- **Validation at startup:** fail on overlapping locations, unresolvable templates, or a location no enabled compute profile can serve. An admin check reports whether compute can see each path.
- **Re-checked on every browse and open.** Group changes and revoked access take effect immediately; access is not cached.

### Provisioners that cannot mount filesystems

Provisioners differ. Docker and Kubernetes can mount volumes; a MicroVM or function-style runtime (for example a Lambda-based provisioner) may only offer a network filesystem, a block device, or nothing. So each Provisioner **declares what it can do** and each location **declares how it may be delivered**.

What the module reports (its `serves(location)` and `staging()` answers in the 3.4 contract). Nothing here names a filesystem type:

```ts
interface LocationService {
  mount: boolean; // can attach it live, in place
  stage: boolean; // can copy it in and out of scratch space
  scoped: boolean; // the workspace cannot reach beyond the user's own directory, even as root inside it
  enforcesReadOnly: boolean; // read-only is enforced below the workspace, not just by convention
  reason?: string; // plain words for the admin when nothing works
}

interface StagingLimits {
  maxBytes?: number; // scratch space available for copies
  maxRuntimeSeconds?: number; // short-lived runtimes limit what staging can do
}
```

A location is delivered to a workspace in one of three ways, tried in the order the admin gave in `delivery`:

1. **`mount`:** the volume is attached. Reads and writes are in place. Used when the module's `serves(location)` answer says it can mount it (and, for `isolation: scoped`, that it is `scoped`).
2. **`stage`:** the file is copied on demand into the workspace's scratch space, read there, and (for `read-write` locations) copied back when the user or agent saves. This is **not in place**, so it is bounded by `scratch.maxBytes` and the run time limit, and is labelled as a copy. A broker on the Control Plane or a sidecar does the copy using the user's identity.
3. **`unavailable`:** neither works for this profile (for example a huge directory on a runtime with no mounts and a small scratch).

Resolution happens per location and per compute profile and is computed by the Control Plane, never guessed in the UI. The agent sees the same path layout either way, so tools and prompts do not change.

A location may set `isolation: scoped`. The Hub then picks `mount` only on a profile whose module answers `scoped: true`, and otherwise falls to the next `delivery` entry or `unavailable`. This matters for MicroVMs: a guest that mounts NFS itself can be root in its own kernel and mount the whole export, so the user's subdirectory is protected only by the NFS server's export rules. A module that mounts on the host and shares the directory into the guest, or a deployment using Kerberos, can answer `scoped: true`; a plain in-guest NFS mount should not. The Kubernetes `subPath` mount is scoped, but note that NFS `AUTH_SYS` trusts the uid the client sends, so the filesystem is only as strong as the NFS server's own authentication.

### What users see

- The "From the server" picker lists a location with a short, plain-words badge for how it will be used here: **Live** (mounted, in place), **Copied when used** (staged, with a size note), or greyed out with **Not available in this workspace type** and a tooltip naming a profile that does support it.
- If a project is on a profile that cannot serve a location it already uses, the project shows a calm inline notice with two actions: **Switch workspace type** (if the admin allows more than one) or **Copy needed files instead**. Nothing fails silently.
- Writing to a staged `read-write` location warns that changes are copied back when saved, and that a crash before then can lose them. Read-only is the safe default.
- A removed location or lost access shows "This folder isn't available" without breaking the rest of the project.
- Admin-facing detail (mount types, identity mapping) stays in server configuration, not in everyday UI.

### Browsing and choosing

- The picker reuses the file-browser components and a `locations:*` channel routed through the host router. Directories load lazily, with search by name. Previews stream with range requests so a large file is never loaded whole.
- Three outcomes: **Use this folder** (project folder or extra folder, in place), **Attach a file** (a chat attachment that references the path and is read in place, never loaded into the Control Plane), and an optional **Copy into a document** for small files the user wants to edit as a doc.
- Browsing needs compute, so it wakes the workspace; listings are cached briefly. If wake time is a problem, a small always-on file broker is the follow-up.
- Files used in place do not count against storage quotas; copies into documents do.

### Safety

- Resolve real paths and reject anything outside the location root, including symlinks that point out. Re-check at open time to avoid races.
- The Control Plane acts for a user, so a browse or open request is always checked against that user's identity and visible locations, never a service account.
- Agent writes to a `read-write` location still go through the normal approval flow.

## Order and parallelism

- 3.0 comes first: the loader, the SDK package and the workspace restructure. 3.1 and 3.4 each ship their bundled modules as packages from the start.
- 3.6 needs 3.1 (identity claims and groups) and 3.4 (the capability manifest and volume mapping). The picker UI and `stage` delivery can be built earlier against a single-user Server.
- 3.1 and 3.2 run mostly in parallel. The state-interface work in 3.2 touches the same files as the 3.1 session and pairing changes, so do it first or together.
- The 3.3 spike can start at any time and should start early, since its result may reshape 3.1 and 3.2.
- 3.3 needs 3.1 (the run token needs a user) and 3.2's `KeyStore`. 3.4 needs 3.3. 3.5 needs 3.1.

## Acceptance and verification

- Two users on one Hub cannot read each other's projects, threads, artifacts, files, connectors or keys, including with RLS forced off.
- OIDC, OAuth2 and SAML each sign in from the web and from Desktop against a real or containerized IdP (for example Keycloak), reject a tampered or replayed response, and map groups to roles. A stub credential authenticator passes the same session, pairing and logout tests.
- Stage 2 path-based model authorizers keep working unchanged on the shared loader. `@mempengy/model-authorizer-groups` allows one group's models and denies another group's, without code.
- A bundled package, a path module and an admin-installed package all load through the same loader. A bundled name cannot be shadowed from `modulesDir`, and a module that is installed but not named in the config is never imported.
- A custom authenticator module (the LDAP sample) signs in from the web and Desktop, is refused on a wrong password and on an empty password, and cannot choose another authenticator's user-ID namespace. The conformance kit passes for every built-in.
- A compute container never holds an org key, BYOK key or connector token. Inspect its environment, filesystem and logs.
- A killed container shows an interrupted turn and resumes from the checkpoint. An approval pending past the grace window sleeps the container and resumes on approve.
- Opening a project, reading chats and editing a doc work while the workspace sleeps.
- Quotas and upload limits are enforced and reported clearly.
- A user sees only locations their groups allow, and a path outside a location root (including through a symlink) is refused. A user who loses a group loses access on the next browse.
- Against one profile that can mount and one that cannot, the same location shows as **Live** and **Copied when used** respectively, a read-only location rejects writes, and an unservable location is greyed out with a clear reason.
- The Control Plane restarts without killing running containers, and clients reconnect. After the restart, `list()` adopts live runtimes and reaps orphans.
- A `sub` containing `/` or `..` never reaches a module or a path. A user missing a required attribute gets the admin's message and no compute. The Hub's own code does not refer to `uid` or `gid` (a test checks this).
- A module cannot read claims, org keys, BYOK keys or connector tokens, and the conformance kit passes for the reference modules and a sample admin module.
- Run the checks in `CLAUDE.md`. Test Postgres, MinIO, Keycloak and Kubernetes (kind) in an environment that permits local listeners. Record existing lint failures separately and add none.

## Appendix A: Kubernetes with NFS home directories and OAuth2

> **Design exercise, not what shipped.** It was written against the module-based provisioner of 3.4. The built Kubernetes provisioner takes the same ideas through `compute.*` keys (`backing`, `nodeSelector`, `imagePullSecrets`, `profiles`) instead of a `provisioners/kubernetes.mjs` module and a pod template file. For a working configuration, use the example in [provisioning-guide.md](./provisioning-guide.md); keep this appendix for the network policy and RBAC thinking and for what the exercise found.

A sketch of what an administrator writes. The contract and config keys above are proposed, not built, and the module code is untested. Scenario: sign-in through a plain OAuth2 server (no OIDC), where the user-info endpoint returns `sub`, `uid` and `gid`. Each user's home is `/export/homes/<sub>` on an NFS server, mounted at `/homes/<sub>`, and the workspace runs as the user's own uid and gid.

Files the administrator writes:

| File                          | Purpose                                                                                                                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub.yaml`                    | Authenticator, identity mapping, compute profile, locations.                                                                                                                            |
| `runtime-pod-template.yaml`   | Image, resources and scratch space for the runtime pod. The module adds the security context, mounts and labels.                                                                        |
| `provisioners/kubernetes.mjs` | The provisioner module. This sketch also shows the shape of the bundled `@mempengy/provisioner-kubernetes`; an admin who uses that package writes only `hub.yaml` and the pod template. |
| `hub-rbac.yaml`               | Kubernetes service account and role for the Control Plane to manage runtime pods.                                                                                                       |
| `runtime-networkpolicy.yaml`  | Limits runtime pods to the Control Plane.                                                                                                                                               |

The OAuth2 sign-in needs no code: the bundled `@mempengy/authenticator-oauth2` package copies the listed claims from the user-info response into the identity.

### hub.yaml

```yaml
version: 1
publicUrl: https://pengy.example.org

authenticators:
  - id: company
    module: '@mempengy/authenticator-oauth2'
    displayName: Company sign-in
    options:
      authorizeUrl: https://sso.example.org/oauth/authorize
      tokenUrl: https://sso.example.org/oauth/token
      userinfoUrl: https://sso.example.org/oauth/userinfo
      clientId: mempengy-hub
      clientSecret: { env: PENGY_OAUTH_CLIENT_SECRET }
      scopes: [profile]
      pkce: true
      subjectClaim: sub
      claims: [sub, uid, gid] # copied from the user-info response
    attributes: # values the Hub keeps with the session and hands to modules; it does not interpret them
      username: { claim: sub, as: path-segment }
      uid: { claim: uid, as: integer } # omit for the module's default, or add fallback: 20000 / required: true
      gid: { claim: gid, as: integer }

computeProfiles:
  standard:
    provisioner:
      module: ./provisioners/kubernetes.mjs # or '@mempengy/provisioner-kubernetes', which does the same
      options:
        namespace: mempengy-runtimes
        podTemplate: ./runtime-pod-template.yaml
        homeLocation: home
        minUid: 1000 # this module refuses lower user and group ids
        backing: # how this module backs each location; the Hub never reads it
          workspace:
            pvc: mempengy-workspaces
            subPath: '{identity.username}/{projectId}'
          home:
            nfs: { server: nfs.example.org, path: /export/homes }
            subPath: '{identity.username}'
    workspace:
      path: /workspace

defaultProfile: standard

locations:
  - id: home
    name: My home folder
    path: /homes/{identity.username}
    access: read-write
    delivery: [mount]
    isolation: scoped
```

### runtime-pod-template.yaml

```yaml
apiVersion: v1
kind: Pod
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: runtime
      image: ghcr.io/example/mempengy-runtime:1.0.0
      resources:
        requests: { cpu: '1', memory: 2Gi }
        limits: { cpu: '4', memory: 8Gi }
      volumeMounts:
        - { name: tmp, mountPath: /tmp }
  volumes:
    - name: tmp
      emptyDir: { sizeLimit: 5Gi }
```

### provisioners/kubernetes.mjs

```js
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { CoreV1Api, KubeConfig } from '@kubernetes/client-node';

const MANAGED_BY = 'app.kubernetes.io/managed-by';

export default async function createProvisioner(options, context) {
  const kube = new KubeConfig();
  kube.loadFromCluster();
  const core = kube.makeApiClient(CoreV1Api);
  const namespace = options.namespace;
  const template = parse(await readFile(join(context.configDir, options.podTemplate), 'utf8'));

  const handleOf = (pod) => ({ runtimeId: pod.metadata.labels['mempengy.io/runtime'], providerId: pod.metadata.name });
  const sourceOf = (backing, readOnly) =>
    backing.nfs ? { nfs: { ...backing.nfs, readOnly } } : { persistentVolumeClaim: { claimName: backing.pvc, readOnly } };

  return {
    apiVersion: 1,

    // The Hub asks this per location. Nothing about NFS or PVCs leaves this file.
    serves: (location) => {
      const backing = options.backing[location.id];
      if (!backing) {
        return { mount: false, stage: false, scoped: false, enforcesReadOnly: false, reason: `No backing configured for "${location.id}"` };
      }

      return { mount: true, stage: false, scoped: Boolean(backing.subPath), enforcesReadOnly: true };
    },

    staging: () => ({}),

    async spawn(request) {
      const { runtimeId, user, workspace, locations, env } = request;
      const { uid, gid } = user.attributes;
      if ((uid !== undefined && uid < options.minUid) || (gid !== undefined && gid < options.minUid)) {
        throw Object.assign(new Error('Invalid user identity'), { kind: 'invalidIdentity' });
      }

      const name = `pengy-${runtimeId}`;
      const existing = await core.readNamespacedPod({ name, namespace }).catch(() => null);
      if (existing) {
        return handleOf(existing);
      }

      const mounts = [{ id: 'workspace', path: workspace.path, access: 'read-write' }, ...locations];
      const home = locations.find((location) => location.id === options.homeLocation);
      const pod = structuredClone(template);
      pod.metadata = { name, labels: { [MANAGED_BY]: 'mempengy-hub', 'mempengy.io/runtime': runtimeId } };
      pod.spec.securityContext = {
        runAsNonRoot: true,
        seccompProfile: { type: 'RuntimeDefault' },
        ...(uid === undefined ? {} : { runAsUser: uid }),
        ...(gid === undefined ? {} : { runAsGroup: gid })
      };
      pod.spec.volumes = [
        ...(pod.spec.volumes ?? []),
        ...mounts.map((mount) => ({ name: `mount-${mount.id}`, ...sourceOf(options.backing[mount.id], mount.access === 'read-only') }))
      ];

      const container = pod.spec.containers[0];
      container.securityContext = { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } };
      container.volumeMounts = [
        ...(container.volumeMounts ?? []),
        ...mounts.map((mount) => {
          const subPath = options.backing[mount.id].subPath;

          return {
            name: `mount-${mount.id}`,
            mountPath: mount.path,
            readOnly: mount.access === 'read-only',
            ...(subPath ? { subPath: context.render(subPath, request) } : {})
          };
        })
      ];
      container.env = [...Object.entries(env).map(([key, value]) => ({ name: key, value })), ...(home ? [{ name: 'HOME', value: home.path }] : [])];

      const created = await core.createNamespacedPod({ namespace, body: pod });

      return handleOf(created);
    },

    async status(handle) {
      const pod = await core.readNamespacedPod({ name: handle.providerId, namespace }).catch(() => null);
      const phase = pod?.status?.phase;
      if (!pod || phase === 'Succeeded') {
        return 'stopped';
      }

      return phase === 'Running' ? 'running' : phase === 'Failed' ? 'failed' : 'starting';
    },

    async stop(handle) {
      await core.deleteNamespacedPod({ name: handle.providerId, namespace }).catch(() => {});
    },

    async list() {
      const pods = await core.listNamespacedPod({ namespace, labelSelector: `${MANAGED_BY}=mempengy-hub` });

      return pods.items.map(handleOf);
    }
  };
}
```

### hub-rbac.yaml

```yaml
apiVersion: v1
kind: ServiceAccount
metadata: { name: mempengy-hub, namespace: mempengy }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: runtime-manager, namespace: mempengy-runtimes }
rules:
  - apiGroups: ['']
    resources: [pods]
    verbs: [get, list, create, delete]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: runtime-manager, namespace: mempengy-runtimes }
subjects:
  - { kind: ServiceAccount, name: mempengy-hub, namespace: mempengy }
roleRef: { kind: Role, name: runtime-manager, apiGroup: rbac.authorization.k8s.io }
```

### runtime-networkpolicy.yaml

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: runtime-egress, namespace: mempengy-runtimes }
spec:
  podSelector: { matchLabels: { app.kubernetes.io/managed-by: mempengy-hub } }
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: mempengy } }
    - to:
        - namespaceSelector: {}
          podSelector: { matchLabels: { k8s-app: kube-dns } }
      ports: [{ protocol: UDP, port: 53 }]
```

Pods reach NFS through the kubelet, not the pod network, so no egress rule is needed for it. Add more egress rules if the agent may fetch from the internet.

### What this exercise found

- Templates needed typed, validated, per-authenticator `attributes` and a rule against path injection. A raw `{sub}` would let a crafted claim escape the home directory.
- The Hub should not know storage details. A location in the Hub config has only a name, a path, access, delivery and isolation. The module maps each location `id` to its backing source in its own `options`, and answers `serves(location)`.
- `context.render` lets a module build per-user backing paths with the Hub's safe substitution, so modules do not concatenate raw values.
- The project workspace is also a per-user mount, so `spawn` takes `workspace` and `projectId`.
- The module needs `context.configDir` to find its pod template.
- The Hub does not know what `uid` or `gid` are. They are attributes it stores in the session and passes on. Fallbacks, required-ness and the message for a missing value are generic per-attribute settings, and rules like "never uid 0" live in the module (`minUid`).
- To verify on a real cluster: whether kubelet creates a missing `subPath` directory (as root, which NFS root squash may reject), that the runtime image works with an arbitrary uid that has no `/etc/passwd` entry, and the `@kubernetes/client-node` call style for the installed version.

## Appendix B: A custom LDAP authenticator

A sketch of an admin-written authenticator for the credentials flow. Like Appendix A, the contract is proposed, and the code is untested. The module is written against `ldapts`; the version and calls need checking.

```yaml
authenticators:
  - id: directory
    module: ./auth/ldap.mjs
    displayName: Directory sign-in
    options:
      url: ldaps://ldap.example.org
      baseDn: ou=people,dc=example,dc=org
      userFilter: '(uid={username})'
      bindDn: cn=svc-mempengy,dc=example,dc=org
      bindPassword: { env: PENGY_LDAP_BIND_PASSWORD }
    attributes:
      username: { claim: uid, as: path-segment, required: true }
      uid: { claim: uidNumber, as: integer }
      gid: { claim: gidNumber, as: integer }
```

```js
import { Client } from 'ldapts';

const escapeFilter = (value) => value.replace(/[\\*()\0]/g, (character) => `\\${character.charCodeAt(0).toString(16).padStart(2, '0')}`);
const invalid = () => Object.assign(new Error('Sign-in failed'), { kind: 'invalid' });

export default function createAuthenticator(options, context) {
  return {
    apiVersion: 1,
    kind: 'credentials',
    fields: [
      { name: 'username', label: 'Username' },
      { name: 'password', label: 'Password', secret: true }
    ],

    async verify({ username, password }) {
      // An empty password makes many LDAP servers accept an anonymous bind, so refuse it first.
      if (!username || !password) {
        throw invalid();
      }

      const client = new Client({ url: options.url, timeout: 5000, connectTimeout: 5000 });
      try {
        await client.bind(options.bindDn, options.bindPassword);
        const { searchEntries } = await client.search(options.baseDn, {
          scope: 'sub',
          filter: options.userFilter.replace('{username}', escapeFilter(username)),
          sizeLimit: 2
        });
        if (searchEntries.length !== 1) {
          throw invalid(); // the same error for an unknown user and a wrong password
        }

        const entry = searchEntries[0];
        await client.bind(entry.dn, password).catch(() => {
          throw invalid();
        });

        return {
          subject: String(entry.uid),
          name: entry.cn ? String(entry.cn) : undefined,
          email: entry.mail ? String(entry.mail) : undefined,
          groups: [entry.memberOf ?? []].flat().map(String),
          claims: entry
        };
      } catch (error) {
        if (error.kind) {
          throw error;
        }

        context.logger.warn('LDAP sign-in failed', { reason: error.name });
        throw Object.assign(new Error('Directory unavailable'), { kind: 'unavailable' });
      } finally {
        await client.unbind().catch(() => {});
      }
    }
  };
}
```

### What this exercise found

- A credentials flow needs the Hub to render the form from `fields`, so a module never produces HTML and a password page is always on the Hub's origin.
- Rate limiting and lockout belong to the Hub, since a module cannot see other attempts.
- An empty password is an easy bug (anonymous bind), so the conformance kit tests it.
- SAML needs a POST callback and a metadata document, so `complete` receives method and form data and `metadata()` is part of the contract.
- A redirect module needs somewhere to keep per-login state between `begin` and `complete`. The Hub holds it, which also gives replay protection for free.
- Refresh tokens live in `sessionState`, owned and encrypted by the Hub, so claim freshness no longer depends on a per-module store.

## As built

Differences and progress found while building 3.0 and the state interfaces:

- **3.0 is complete.** The loader, `modules.allow`, shadow protection, lazy imports, version logging and the model-authorizer move were already in place. The SDK now also has `checkAuthenticatorConformance` and `checkProvisionerConformance` (in `@mempengy/hub-sdk/testing`). They return a list of problems and take fixtures from the module's author, so they run against any module, including an admin's.
- **State interfaces** live in `apps/server/src/state/`, each with an in-memory implementation, and are created together by `createInMemoryState()`.
  - `SessionStore` and `PairingStore` are async, so a shared implementation fits. `ServerAuth`, `PairingCodes` and the HTTP server became async to match. A WebSocket reads its session once at upgrade and then only compares clocks, so a session revoked on another replica does not close an open socket until it expires or the client reconnects. A shared implementation needs a revocation notice on the `EventBus` to close that gap.
  - `PairingStore.take` must be atomic, and `add` enforces the pending-code limit.
  - `KeyStore` is synchronous and meant to stay in memory, because a BYOK key must never be written to a database. With several replicas, runs that need a key are pinned to the replica that holds the client's socket.
  - `EventBus` carries events between replicas. `BusEventHub` extends `EventHub`: it delivers locally as before and publishes each push, and it delivers what other replicas publish. Return values count local deliveries only. A `push` to a client on another replica returns false.
- Not yet built: shared implementations of the four stores.

### As built: authentication (step 3)

Hub sign-in is in `apps/server/src/hub/` (config, `HubAuth`, routes, pages, throttle, secret box) with the token and OIDC authenticators in `modules/`. See [hub-authentication.md](hub-authentication.md). OAuth2 and SAML authenticators are bundled too (`modules/authenticator-oauth2`, `modules/authenticator-saml`; SAML replay memory is per process). Desktop signs in through the browser and the existing pairing exchange; `returnTo` carries the request through the Hub's sign-in pages.

### As built: tenancy

Requests run as a user and the data layer narrows to that user's rows. See [hub-tenancy.md](hub-tenancy.md), including what is not done (Postgres row-level security, feature databases, plugins and skills, workspace folders).

### As built: storage and quotas (3.2)

- **`S3BlobStore`** (`storage/providers/blob/s3`): address `s3://bucket/prefix?endpoint=…&region=…&pathStyle=1`, credentials from the AWS SDK's usual sources (environment, profile, role), not from the address. Streaming reads, paged size and clear, scopes as prefixes, the object's record kept as its own metadata. Keys are random, **not content-addressed** as the plan said: sharing an object between users would tie one user's deletion and quota to another's. The SDK is loaded when a store is first used, so Desktop does not pay for it. It is tested against an in-process S3 fake (the SDK signs real requests against it) and, when `PENGY_TEST_S3_URL` is set, against a real MinIO, R2 or S3.
- **Quotas** (`blob-quota.ts`): a `blob_usage` ledger row per blob gives each user a usage sum; `trackBlobs` refuses a save over `maxUpload` or over the user's `quota` with a `StorageLimitError` (`upload_too_large` or `quota_exceeded`, a message written for people), and records saves and deletions. A user's `size()` and `clear()` on a store are about their own blobs; the local user and system work see the whole store. Set in the Hub file: `storage: { quota: 20GB, maxUpload: 500MB }`. A limit left out is no limit. An upload with a `Content-Length` over `maxUpload` is refused before its body is read (413), a quota refusal is 507, and both carry `code`.
- **Window:** the failure reaches the window as an `RpcError` with its `code`, and Settings, Data shows what the user has stored against the quota.
- **Known limits:** a quota is checked before a save and recorded after it, so simultaneous uploads can pass it by what is in flight. Blobs saved before the ledger existed are in nobody's usage (a one-off reconcile would add them). There is no per-group quota yet (3.5). "Cloud-folder upload" does not exist yet and picks up the same wrapper when it does.
- **Found on the way:** the HTTP blob endpoints did not run as the signed-in user, so on a Hub every upload was `local`'s and any user holding a key could read it. They do now (`storage-limits-server.test.ts`).
