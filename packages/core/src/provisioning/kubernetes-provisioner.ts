import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { callApi, type ApiTarget } from './api-client';
import { AGENT_COMMAND, AGENT_LIMITS, computeEnvironment, type ComputeProfile } from './compute-profiles';
import type { LocationConfig, LocationService } from './locations';
import { isRootInLocations, planStart, resolveSource, serviceFor, type BackingSource, type ResolvedSource, type RunAs } from './mounts';
import { ProvisionRefused, type ComputeProvisioner, type ProvisionStart } from './types';

export type ImagePullPolicy = 'Always' | 'IfNotPresent' | 'Never';

export interface KubernetesProvisionerOptions {
  image: string;
  /** When the node pulls the image. Left out, Kubernetes decides: `Always` for the tag `latest`, `IfNotPresent` for any other. */
  imagePullPolicy?: ImagePullPolicy;
  namespace: string;
  /** The API server, such as `https://kubernetes.default.svc`. */
  baseUrl: string;
  /** The service account's token and the cluster's certificate. */
  token: string;
  ca?: string | Buffer;
  profiles?: ComputeProfile[];
  /** Added to every pod, so the administrator can find them. */
  labels?: Record<string, string>;
  /** Pull secret names, when the image is in a private registry. */
  imagePullSecrets?: string[];
  /** Where pods run, such as `{ pool: 'compute' }`. */
  nodeSelector?: Record<string, string>;
  runtimeClassName?: string;
  /** Where each location's files are, by location id; `workspace` is where the person's projects go instead of the pod's scratch space. */
  backing?: Record<string, BackingSource>;
  /** The location that is the person's home: `HOME` is set to it. */
  homeLocation?: string;
  /** With a user and group id from the sign-in, the computer runs as them; lower ids are refused (default 1000). */
  minUid?: number;
  /** Given to users' containers, which reach other hosts through it. */
  outgoingProxy?: string;
}

/** What each kind of source needs from a pod. */
const SOURCES = ['nfs', 'pvc', 'hostPath'] as const;

/**
 * The person's own ids when the sign-in gave them, so the filesystem decides what they may touch; there is no fsGroup, because network
 * filesystems ignore it and the scratch space is writable by anyone. Without ids, the image's user.
 */
function securityContextOf(runAs: RunAs | undefined) {
  if (!runAs) {
    return { runAsUser: COMPUTE_USER, runAsGroup: COMPUTE_USER, fsGroup: COMPUTE_USER };
  }

  return { runAsUser: runAs.uid, runAsGroup: runAs.gid, runAsNonRoot: true };
}

function resourcesOf(profile: ComputeProfile | undefined) {
  const limits = { ...(profile?.memoryMb ? { memory: `${profile.memoryMb}Mi` } : {}), ...(profile?.cpus ? { cpu: String(profile.cpus) } : {}) };
  if (Object.keys(limits).length === 0) {
    // Much less is set aside than may be used, since most of the time a user's container waits.
    return {
      resources: {
        limits: { memory: `${AGENT_LIMITS.memoryMb}Mi`, cpu: String(AGENT_LIMITS.cpus) },
        requests: { memory: `${AGENT_LIMITS.idleMemoryMb}Mi`, cpu: String(AGENT_LIMITS.idleCpus) }
      }
    };
  }

  return { resources: { limits, requests: limits } };
}

/** The pod's volume and mount for a source, mounted at `path`. */
function attach(name: string, source: ResolvedSource, path: string, isReadOnly: boolean) {
  const mount = { name, mountPath: path, ...(isReadOnly ? { readOnly: true } : {}) };
  if (source.kind === 'nfs') {
    return { volume: { name, nfs: { server: source.server, path: source.path, ...(isReadOnly ? { readOnly: true } : {}) } }, mount };
  }

  if (source.kind === 'pvc') {
    return {
      volume: { name, persistentVolumeClaim: { claimName: source.claim, ...(isReadOnly ? { readOnly: true } : {}) } },
      mount: { ...mount, ...(source.subPath ? { subPath: source.subPath } : {}) }
    };
  }

  return { volume: { name, hostPath: { path: source.path, type: 'Directory' } }, mount };
}

/** The id of the user the image runs as (set in the Dockerfile). */
const COMPUTE_USER = 1001;

const SERVICE_ACCOUNT = '/var/run/secrets/kubernetes.io/serviceaccount';

/**
 * The options a server running in a pod can read for itself: the API address from the environment, the token, certificate and namespace
 * from its service account. A value in `options` wins, but only a value that is set: an unset one (such as a namespace the administrator
 * did not give) must not wipe out what the pod knows, which once left the namespace "undefined".
 */
export function inClusterOptions(
  options: Pick<KubernetesProvisionerOptions, 'image'> & Partial<KubernetesProvisionerOptions>,
  { serviceAccountDir = SERVICE_ACCOUNT, environment = process.env }: { serviceAccountDir?: string; environment?: NodeJS.ProcessEnv } = {}
): KubernetesProvisionerOptions {
  const host = environment['KUBERNETES_SERVICE_HOST'];
  if (!options.baseUrl && !host) {
    throw new Error('Not running in a cluster: set the Kubernetes API address.');
  }

  const given = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined && value !== ''));

  return {
    baseUrl: `https://${host}:${environment['KUBERNETES_SERVICE_PORT'] ?? '443'}`,
    namespace: readFileSync(`${serviceAccountDir}/namespace`, 'utf8').trim(),
    token: readFileSync(`${serviceAccountDir}/token`, 'utf8').trim(),
    ca: readFileSync(`${serviceAccountDir}/ca.crt`),
    ...given
  } as KubernetesProvisionerOptions;
}

/**
 * Starts each computer as a pod through the Kubernetes API, with the server's service account (which needs to create, delete and list
 * pods in its namespace, nothing more). The pod never restarts: a computer that stops is started again by the next request.
 */
export class KubernetesProvisioner implements ComputeProvisioner {
  readonly id = 'kubernetes';
  private readonly target: ApiTarget;

  constructor(private readonly options: KubernetesProvisionerOptions) {
    this.target = { baseUrl: options.baseUrl, token: options.token, ca: options.ca };
  }

  profiles(): { id: string; label: string }[] {
    return (this.options.profiles ?? []).map(({ id, label }) => ({ id, label }));
  }

  serves(location: LocationConfig): LocationService {
    return serviceFor(this.options.backing?.[location.id], SOURCES, location);
  }

  /** The volumes and mounts for the person's locations, and for their projects unless those already sit inside a location. */
  private storageFor(request: ProvisionStart, root: string) {
    const volumes: Record<string, unknown>[] = [];
    const mounts: Record<string, unknown>[] = [];
    for (const [i, location] of (request.locations ?? []).entries()) {
      const backing = this.options.backing?.[location.id];
      if (!backing) {
        throw new ProvisionRefused('failed', `Location ${location.id} has no backing configured.`);
      }

      const attached = attach(`location-${i}`, resolveSource(backing, request.identity, request.workspaceId), location.path, location.access === 'read-only');
      volumes.push(attached.volume);
      mounts.push(attached.mount);
    }

    const projects = this.options.backing?.['workspace'];
    if (!isRootInLocations(root, request.locations)) {
      const attached = projects
        ? attach('workspace', resolveSource(projects, request.identity, request.workspaceId), root, false)
        : {
            volume: { name: 'workspace', emptyDir: {} },
            mount: { name: 'workspace', mountPath: root }
          };
      volumes.push(attached.volume);
      mounts.push(attached.mount);
    }

    return { volumes, mounts };
  }

  async start(request: ProvisionStart): Promise<void> {
    if (!request.containerId) {
      throw new ProvisionRefused('failed', 'A container id is required to start a workspace pod.');
    }

    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const name = `workspace-${request.containerId}`;
    const plan = planStart(request, this.options);
    const storage = this.storageFor(request, plan.root);
    const environment = computeEnvironment({ ...request, role: 'agent', workspaceRoot: plan.root, home: plan.home, outgoingProxy: this.options.outgoingProxy });

    await callApi(this.target, 'POST', `/api/v1/namespaces/${this.options.namespace}/pods`, {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: {
        name,
        labels: {
          ...this.options.labels,
          'app.kubernetes.io/name': 'mempengy-compute',
          'mempengy/owner': digest.slice(0, 24),
          'mempengy/role': 'agent'
        }
      },
      spec: {
        restartPolicy: 'Never',
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        ...(this.options.runtimeClassName ? { runtimeClassName: this.options.runtimeClassName } : {}),
        securityContext: { ...securityContextOf(plan.runAs), runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
        ...this.placement(),
        containers: [
          {
            name: 'compute',
            image: this.options.image,
            ...(this.options.imagePullPolicy ? { imagePullPolicy: this.options.imagePullPolicy } : {}),
            command: AGENT_COMMAND,
            env: Object.entries(environment).map(([variable, value]) => ({
              name: variable,
              value
            })),
            ...resourcesOf(profile),
            securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
            volumeMounts: [{ name: 'data', mountPath: '/data' }, ...storage.mounts]
          }
        ],
        volumes: [{ name: 'data', emptyDir: {} }, ...storage.volumes]
      }
    });
  }

  async release(containerId: string): Promise<void> {
    await callApi(this.target, 'DELETE', `/api/v1/namespaces/${this.options.namespace}/pods/workspace-${containerId}`).catch((failure) => {
      if (failure.status !== 404) {
        throw failure;
      }

      return callApi(this.target, 'DELETE', `/api/v1/namespaces/${this.options.namespace}/pods/pengy-agent-${containerId}`).catch((legacyFailure) => {
        if (legacyFailure.status !== 404) {
          throw legacyFailure;
        }
      });
    });
  }

  private placement() {
    return {
      ...(this.options.imagePullSecrets?.length ? { imagePullSecrets: this.options.imagePullSecrets.map((secret) => ({ name: secret })) } : {}),
      ...(this.options.nodeSelector ? { nodeSelector: this.options.nodeSelector } : {})
    };
  }

  stopAll(): void {
    // Workspace pods outlive a server restart and are released when their leases end.
  }
}
