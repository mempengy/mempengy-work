# Helm chart guide

The chart in `deploy/kubernetes/mempengy` installs the hub, provisions workspace pods and can run the shared outgoing proxy. Start with `examples/topology-agent-in-container.yaml`; set the public URL, secret names and image tags. The deployment requires PostgreSQL and a network plugin that enforces Kubernetes NetworkPolicy. The chart does not install PostgreSQL, an ingress controller, an object store or DNS.

The Secret named by `secrets.existingSecret` is exposed to the hub as environment variables. Put `PENGY_SECRET_KEY`, `PENGY_SESSION_KEY`, the sign-in credentials and any referenced model credentials there. Set `database.secretName` to the Secret containing `PENGY_DATABASE_URL`. Avoid putting credentials in values: Helm stores values in release records. `secrets.create` is for trials.

```sh
helm install pengy deploy/kubernetes/mempengy -n pengy -f my-values.yaml
helm test pengy -n pengy
```

The `examples/` directory contains Hub topologies, sign-in methods, storage and policy examples. The chart's `values.schema.json` validates the shape of supported values. `resourceNamePrefix` overrides the Helm release name in resource names; use distinct prefixes for releases in the same namespace.

## Hub and workspace

`hub.replicaCount` controls hub replicas; `proxy.replicaCount` controls outgoing proxy replicas. `hub.image` and `workspace.image` are independent and each defaults to the same server image. Hub `pullSecrets` are Kubernetes image-pull-secret references (`[{name: registry}]`); workspace `pullSecrets` are secret names (`[registry]`). Alternatively set `hub.config.compute.imagePullSecrets`, but not both workspace pull-secret settings. Provisioned pods also need access to those Secrets in their namespace.

`hub.config.compute` is the structured server provisioner configuration. Set `provisioner: kubernetes` to create workspace pods. The chart fills in the workspace image, pull policy, pull secrets, hub address and namespace when absent. Configure `podNamePrefix` there; it defaults to `workspace-` and is followed by a 16-character owner digest (`PENGY_USERNAME` is set in the pod environment so operators can identify the user). It must contain 1–23 lowercase letters, digits or hyphens and start with a letter or digit. Stop existing workspaces before changing the prefix; old pod names are not discovered by the new prefix.

The server starts pods using a namespaced Role and its service account. Set `rbac.provisioner` when `hub.config.rawConfig` chooses a provisioner; the chart cannot inspect raw YAML. `hub.config.rawConfig` replaces the generated Hub configuration and cannot be combined with structured Hub settings. The chart's structured configuration supports `none`, `kubernetes`, and `module` (custom `@mempengy/hub-sdk/provisioner` modules); `process` and `docker` require `hub.config.rawConfig`.

`proxy.enabled` enables the shared restricted outgoing proxy and requires the Kubernetes provisioner, PostgreSQL and NetworkPolicy. `workspace.network.allowedHosts` lists exact allowed public hosts; an empty list allows public destinations. `proxy.allowedPorts` (env `PENGY_PROXY_ALLOWED_PORTS`) overrides the default allowed HTTPS tunnel port (`443`). The proxy checks resolved addresses and permits HTTP on port 80 and HTTPS tunnels on the configured ports. It uses the hub image, without hub secrets or a service account token. Agent pods reach DNS, the hub and proxy. See [the provisioning guide](provisioning-guide.md) for the isolation boundary and lifecycle.

The hub always uses a per-pod ephemeral data directory. For multi-replica deployments, configure PostgreSQL and `PENGY_BLOB_URL` for an S3-compatible object store (using `blob.url` or an environment Secret); single-replica trials can use local SQLite and `file://` blobs. The removed `persistence` values and control-plane PVC are not supported. Replicas need the same database, object-store prefix, secret key and session key (if `PENGY_SESSION_KEY` is omitted, a deterministic key is derived from `PENGY_SECRET_KEY`), and each pod gets a unique node ID. Multi-replica SAML is supported via the database-backed shared cache. `hub.podDisruptionBudget`, pod scheduling and resource settings apply to the hub workload. The chart accepts the `kubernetes` preset. Back up PostgreSQL and the object-store prefix together, and verify that database references resolve after a restore.

## Authenticators and model authorizers

Configure named authenticators under `hub.config.authenticators`. Each entry names a module and its options; secrets use `{ env: NAME }`. See [Hub authentication](hub-authentication.md) and the `auth-*.yaml` examples. `hub.config.modulesDir` and `hub.config.modules.allow` control third-party module lookup and permitted modules.

Configure models under `models.config.providers` (set `autoPopulateModels: true` to discover models from `GET <baseUrl>/models`, with optional `allowedModels` and per-model `models` overrides) and named authorizers under `models.config.modelAuthorizers`; a provider's `authorizer` names an entry. `models.config.modulesDir` and `models.config.modules.allow` apply to model modules. `models.rawConfig` replaces the generated providers document and cannot be combined with structured model settings. The chart creates a providers file only when providers, authorizers or raw configuration are supplied. See [server-managed models](self-hosting.md) for the provider and authorizer contracts.

Custom `.mjs` modules can be provided by a ConfigMap mounted into every hub pod. Modules execute as trusted code in the hub process. For example:

```yaml
hub:
  extraVolumes:
    - name: custom-modules
      configMap:
        name: mempengy-custom-modules
  extraVolumeMounts:
    - name: custom-modules
      mountPath: /opt/mempengy/custom-modules
      readOnly: true
  config:
    enabled: true
    authenticators:
      company:
        module: /opt/mempengy/custom-modules/authenticator.mjs
        options: {}
models:
  config:
    modelAuthorizers:
      company:
        module: /opt/mempengy/custom-modules/authorizer.mjs
        options: {}
    providers: []
```

Create the ConfigMap separately and reference the authorizer from a provider. Modules must export SDK-compatible factories; see the [Hub SDK](../packages/hub-sdk/README.md). ConfigMap contents are not secrets. Restart hub pods after changing module files; the chart's config checksum does not cover external ConfigMaps. A module with dependencies needs those dependencies mounted or included in the image.

No Docker engine, Kubernetes cluster, NFS server or git host is exercised by the chart tests.
