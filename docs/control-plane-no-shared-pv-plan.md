# Control plane without a shared persistent volume

## Goal and scope

Run the container-based control plane with no persistent volume mounted by its pods. PostgreSQL holds durable relational and coordination state, and S3-compatible object storage holds durable blobs. Each pod always has a private, writable ephemeral directory for temporary files and caches. Remove the Helm `persistence` settings rather than offering a persistent control-plane directory as an alternative.

Assume a fresh install. There is no production data to migrate, so this plan does not include copying local blobs, a migration command, or a data cutover. Storage for user computers and projects is separate from the control-plane volume and is not removed by this work.

## Acceptance criteria

- Two or more control-plane replicas use separate, disposable data directories and share PostgreSQL and object storage for durable application state.
- Replacing every control-plane pod leaves committed application data available.
- A replica reads data written through another, including chats, settings, attachments, artifacts, feature data, skills, and plugins.
- A no-PV installation cannot silently fall back to a local blob store.
- The chart always mounts an `emptyDir` at the control-plane data directory, exposes no `persistence` values, and creates or mounts no control-plane PVC.
- Node identity, lease recovery, fencing, authentication, and container routing behave correctly across replicas and restarts.
- The filesystem audit is complete, the tests below pass, and the deployment documentation describes the supported topology and its limits.

## 1. Audit the filesystem and process-local state

Record every reachable control-plane filesystem use in an audit table. For each path or operation, identify its owner, writers and readers, lifecycle, whether it must survive a restart or be shared between replicas, and its disposition: disposable local state, image or mounted configuration, PostgreSQL, or object storage. Trace actual startup and feature-registration call paths; a filesystem search alone does not establish reachability.

Inspect at least:

- `packages/core/src/container/control/server-storage.ts` and `packages/core/src/paths.ts`: created directories, defaults, and any code that reads or writes beneath them.
- `packages/core/src/boot/stores.ts`: `createProcessStores` constructs a filesystem `SnapshotStore`. Determine whether any control-plane operation reaches it; remove unnecessary construction or move required durable behavior through the appropriate storage seam.
- `packages/core/src/run-leases.ts`: the file-backed node-ID fallback. Verify how IDs are assigned outside Helm, their uniqueness across live replicas, and how replacement with a new ID affects recovery.
- Local blob fallback and all owner and feature scopes. Identify every consumer, metadata requirement, deletion path, quota interaction, and any code that bypasses the scoped blob store.
- Headless feature setup and data halves, including `context.dataDir()`, feature databases, kept files, exports, orphan sweeps, and shutdown hooks. Confirm durable control-plane state uses the database or blob store.
- User skills, plugins, and archives, including their indexes and built-in files. Verify that images and read-only configuration are consistent across replicas.
- Temporary files, caches, logs, static assets, Hub and managed-model configuration, and provisioner state. Distinguish the Kubernetes and process provisioners and document any topology-specific assumptions.
- Sessions, callback flows, and other process-local state. In particular, test connector OAuth callbacks across replicas and restarts. The chart currently limits SAML to one replica because request and replay state is process-local.
- Startup, shutdown, database migrations, background cleanup, backups, and repair paths for hidden shared-directory assumptions.

Supplement tracing with integration tests that observe separate, initially empty data directories before and after representative workflows. Resolve every durable or cross-replica dependency and record the supporting test before declaring the topology supported.

### Audit findings from code tracing

| Area | Finding | Follow-up verification |
| --- | --- | --- |
| Control-plane directories | `openServerStorage` creates working directories. Its database is PostgreSQL and the server now requires S3 blobs. A fresh random process ID replaces the file-backed fallback. | Restart with distinct directories and test lease takeover against PostgreSQL. |
| Snapshots | The control plane uses `createBlobStores` and no longer constructs a local `SnapshotStore`; desktop retains its snapshot store. | Keep a regression check for unexpected control-plane filesystem writes. |
| Feature data and settings | `control/feature-host.ts` passes feature data operations, scoped blobs and database-backed documents; user archives keep their blob references in PostgreSQL. | Exercise all enabled features across replicas and replacement pods. |
| Built-in files | Built-in skills, modules, static files and configured provider and Hub files are read from the image or mounted configuration, not the writable data directory. | Deploy matching image and config to every replica. |
| Authentication | Connector OAuth pending states use PostgreSQL and have cross-replica tests. SAML request and replay state remain process-local and the chart refuses multiple SAML replicas. | Run real cross-replica callback and restart tests. |
| Provisioners | Kubernetes agent workspaces are separate from the hub's data directory. The process provisioner places child data beneath it and is for local testing; its children and scratch data are disposable. | Test Kubernetes and process lifecycle separately. |
| Blob consistency | Archives write the blob before its database reference and remove old blobs after the database update; storage and database do not share a transaction. | Test interruption, orphan cleanup and recovery with real services before claiming full fault coverage. |

This is a source-level audit, not proof of every runtime path. Real multi-process PostgreSQL and S3 tests and a Kubernetes staging exercise are still needed.

## 2. Implement the storage and identity contracts

- Keep PostgreSQL as the authority for durable application data, coordination, and leases. Keep binary data behind the existing scoped blob store and preserve ownership checks, row security, and run lease fencing.
- Make the control-plane data directory explicitly disposable. Keep a writable ephemeral directory where the process needs one; no replica may depend on another replica's local files.
- Require a shared, durable remote blob provider for the container-based control plane, including single-replica installations. Reject missing, local, and in-memory blob configuration at startup with an actionable error. Preserve local blob providers for other app modes that support them.
- Preserve a unique identity for every concurrently live process. Helm currently supplies `PENGY_NODE_ID` from the pod name; define safe behavior for non-Helm deployments and test recovery when a replacement gets a new ID. Document any change in lease recovery timing.
- Review writes that span PostgreSQL and object storage. Define behavior for a crash or outage between operations, missing referenced objects, orphan cleanup, and quota accounting. Neither system provides a transaction spanning both stores.
- Require replicas to share compatible application configuration, database, object-store bucket and prefix, encryption key, and session key. Do not put credentials in object URLs or logs.
- Retain the existing single-replica SAML restriction unless a separate implementation provides and tests shared request and replay state. Resolve connector OAuth callback behavior based on the audit and cross-replica tests.

## 3. Configure deployment and health checks

- Always mount one `emptyDir` per hub pod at `/data`. Remove `persistence.enabled`, `existingClaim`, `accessMode`, `size`, `storageClass`, and `annotations`, and remove the control-plane PVC template. Keep any independently configured user-computer storage unchanged.
- Require an explicitly configured remote blob store for all control-plane installations. Validate the resolved configuration at server startup, including configuration supplied through environment variables or secrets; chart validation must account for supported ways of supplying it rather than assuming only `blob.url` is used.
- Reject obsolete `persistence` chart values with an actionable message rather than silently ignoring them. This is a breaking chart configuration change, acceptable for fresh installs; document it without adding migration tooling.
- Update startup and `doctor` to report missing or unreachable dependencies and actionable configuration errors without exposing credentials. Consider the resolved provider, not just whether a configuration string is present.
- Decide whether object-store reachability affects `/readyz`. If it does, use a bounded, inexpensive check and specify behavior during transient failures. Do not make process liveness depend on an external service.
- Update the Helm HA example, chart values and tests, `docs/helm-guide.md`, `docs/provisioning-guide.md`, and the relevant package README. Correct conflicting shared-volume guidance and document the writable ephemeral directory, unique node IDs, shared secrets, object-store access, PostgreSQL listener requirements, and authentication limits.
- Document backup and restore for PostgreSQL and object storage together, including how operators verify that restored database references resolve to the intended objects.

## 4. Tests

### Storage and failure behavior

- Cover owner and feature blob scopes, read/write/delete operations, metadata, quotas, and tenant isolation with the configured remote provider.
- Inject failures between object writes and database updates, and during deletion and cleanup. Verify the documented handling of missing references, orphan objects, retries, and quota accounting.
- Use existing S3 test infrastructure for fast provider tests and a real S3-compatible service for interoperability testing.

### Multi-replica integration

Extend `tests/main/container-server.test.ts` or add a focused suite that starts two real server processes with **different empty data directories**, the same PostgreSQL database, and the same object store.

- Create and read chats, settings, attachments, artifacts, feature data, archives, skills, and plugins through opposite replicas; verify tenant isolation.
- Terminate a replica during an active run and a blob-related operation. Verify lease takeover, stale-owner fencing, recovery, and documented failure behavior.
- Replace both replicas with fresh directories. Verify committed data, sessions, and reconnect behavior.
- Exercise routing when a container is connected to the other replica, and verify reconnect after the socket holder exits.
- Test connector OAuth callbacks across replicas and restarts; verify the SAML restriction remains enforced unless separately addressed.
- Test PostgreSQL listener disconnect and recovery and object-store outage and recovery using supported connection configurations.

The opt-in `tests/main/s3-live.test.ts` and `tests/main/control-storage-failover.test.ts` run against an administrator-provided S3-compatible test bucket and PostgreSQL. Set `PENGY_TEST_S3` to the test bucket and prefix, configure the AWS SDK credentials in the environment, and set `PENGY_TEST_POSTGRES_CREATE` to a PostgreSQL role allowed to create databases. The tests use random object prefixes and clean them up; use disposable test services. The control-plane test starts two built server processes with distinct data directories, verifies ownership and cross-replica reads, and replaces both processes before checking the data again. It does not exercise an active run or Kubernetes pod failover.

### Deployment and operations

- Extend `tests/helm-chart.test.ts` to verify `emptyDir` for one and multiple replicas, absence of a control-plane PVC, rejection of obsolete persistence values, remote-provider configuration, unique pod IDs, and secrets and configuration.
- Test `doctor` and startup for missing, local, in-memory, or unreachable blob storage, including single-replica deployments, and for identity configuration errors that can be detected. Verify other app modes retain their supported local providers.
- In staging, use a real Kubernetes cluster, PostgreSQL, and object store, with replicas scheduled on different nodes. Delete individual pods and then replace all pods; verify durable data and active-work recovery.
- Run `npm run format`, `npm run lint`, `npm run typecheck`, and `npm test`. Set `PENGY_TEST_POSTGRES` for PostgreSQL-backed tests and explicitly report skipped tests or unavailable infrastructure.

## 5. Completion gates

1. **Audit:** every reachable filesystem use is classified and no unexplained durable or cross-replica dependency remains.
2. **Implementation:** storage, identity, configuration, and health behavior pass unit and real multi-process integration tests.
3. **Staging:** separate-node pod replacement, authentication, routing, and failure recovery are demonstrated with real services.
4. **Documentation:** fresh-install instructions, operating limits, and backup/restore requirements match the implemented behavior.

A preliminary estimate is about one engineer-week if the audit finds no substantive exceptions; distributed authentication, snapshot behavior, or failure recovery may add time. Revise the estimate after the audit and integration prototype.
