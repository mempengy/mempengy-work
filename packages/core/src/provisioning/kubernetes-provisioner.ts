import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { callApi, type ApiTarget } from './api-client';
import { computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import type { LocationConfig, LocationService } from './locations';
import { isRootInLocations, planStart, resolveSource, serviceFor, type BackingSource, type ResolvedSource, type RunAs } from './mounts';
import { ProvisionRefused, type ComputeProvisioner, type ProvisionStart } from './types';

export interface KubernetesProvisionerOptions {
  image: string;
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
  /** Keep each person's projects on a volume that outlives the pod. Default true; with false they are lost when the pod ends. */
  persistWorkspace?: boolean;
  /** The volume's size (default `5Gi`) and storage class (default: the cluster's). */
  volumeSize?: string;
  storageClass?: string;
  /** Where each location's files are, by location id; `workspace` is where the person's projects go instead of a generated claim. */
  backing?: Record<string, BackingSource>;
  /** The location that is the person's home: `HOME` is set to it. */
  homeLocation?: string;
  /** With a user and group id from the sign-in, the computer runs as them; lower ids are refused (default 1000). */
  minUid?: number;
}

/** What each kind of source needs from a pod. */
const SOURCES = ['nfs', 'pvc', 'hostPath'] as const;

/**
 * The person's own ids when the sign-in gave them, so the filesystem decides what they may touch. There is no fsGroup for storage that
 * is theirs (network filesystems ignore it); a volume the cluster made is root's, so it needs the group. Without ids, the compute
 * image's user, for the same reason.
 */
function securityContextOf(runAs: RunAs | undefined, hasGeneratedVolume: boolean) {
  if (!runAs) {
    return { runAsUser: COMPUTE_USER, runAsGroup: COMPUTE_USER, fsGroup: COMPUTE_USER };
  }

  return { runAsUser: runAs.uid, runAsGroup: runAs.gid, runAsNonRoot: true, ...(hasGeneratedVolume ? { fsGroup: runAs.gid } : {}) };
}

function resourcesOf(profile: ComputeProfile | undefined) {
  const limits = { ...(profile?.memoryMb ? { memory: `${profile.memoryMb}Mi` } : {}), ...(profile?.cpus ? { cpu: String(profile.cpus) } : {}) };

  return Object.keys(limits).length > 0 ? { resources: { limits, requests: limits } } : {};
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

/** The id of the user the compute image runs as (set in the Dockerfile). */
const COMPUTE_USER = 10001;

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
  private readonly started = new Set<string>();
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
  private storageFor(request: ProvisionStart, root: string, generated: string | undefined) {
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
            volume: { name: 'workspace', ...(generated ? { persistentVolumeClaim: { claimName: generated } } : { emptyDir: {} }) },
            mount: { name: 'workspace', mountPath: root }
          };
      volumes.push(attached.volume);
      mounts.push(attached.mount);
    }

    return { volumes, mounts };
  }

  async start(request: ProvisionStart): Promise<void> {
    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const name = resourceNameOf('pengy-compute', digest, randomBytes(3).toString('hex'));
    const plan = planStart(request, this.options);
    const claim = this.options.persistWorkspace === false || plan.isOwnStorage ? undefined : resourceNameOf('pengy-work', digest, 'files');
    const storage = this.storageFor(request, plan.root, claim);
    if (claim) {
      await this.ensureVolume(claim, digest);
    }

    await callApi(this.target, 'POST', `/api/v1/namespaces/${this.options.namespace}/pods`, {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, labels: { ...this.options.labels, 'app.kubernetes.io/name': 'mempengy-compute', 'mempengy/owner': digest.slice(0, 24) } },
      spec: {
        restartPolicy: 'Never',
        automountServiceAccountToken: false,
        securityContext: securityContextOf(plan.runAs, !!claim),
        ...this.placement(),
        containers: [
          {
            name: 'compute',
            image: this.options.image,
            env: Object.entries(computeEnvironment({ ...request, workspaceRoot: plan.root, home: plan.home })).map(([variable, value]) => ({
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
    this.started.add(name);
  }

  private placement() {
    return {
      ...(this.options.imagePullSecrets?.length ? { imagePullSecrets: this.options.imagePullSecrets.map((secret) => ({ name: secret })) } : {}),
      ...(this.options.nodeSelector ? { nodeSelector: this.options.nodeSelector } : {})
    };
  }

  /** The person's volume, made the first time and found there after: it keeps their projects while no pod runs. */
  private async ensureVolume(claim: string, digest: string): Promise<void> {
    try {
      await callApi(this.target, 'POST', `/api/v1/namespaces/${this.options.namespace}/persistentvolumeclaims`, {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: claim, labels: { ...this.options.labels, 'app.kubernetes.io/name': 'mempengy-workspace', 'mempengy/owner': digest.slice(0, 24) } },
        spec: {
          accessModes: ['ReadWriteOnce'],
          resources: { requests: { storage: this.options.volumeSize || '5Gi' } },
          ...(this.options.storageClass ? { storageClassName: this.options.storageClass } : {})
        }
      });
    } catch (failure) {
      if ((failure as { status?: number }).status !== 409) {
        throw failure;
      }
    }
  }

  stopAll(): void {
    const names = [...this.started];
    this.started.clear();
    for (const name of names) {
      callApi(this.target, 'DELETE', `/api/v1/namespaces/${this.options.namespace}/pods/${name}`).catch((failure) => {
        if ((failure as { status?: number }).status !== 404) {
          console.warn(`[provisioning] Could not delete pod ${name}: ${(failure as Error).message}`);
        }
      });
    }
  }
}
