import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { callApi, type ApiTarget } from './api-client';
import { computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import { DEFAULT_WORKSPACE_ROOT, type ComputeProvisioner, type ProvisionStart } from './types';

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

  async start(request: ProvisionStart): Promise<void> {
    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const name = resourceNameOf('pengy-compute', digest, randomBytes(3).toString('hex'));
    const root = request.workspaceRoot || DEFAULT_WORKSPACE_ROOT;
    const claim = this.options.persistWorkspace === false ? undefined : resourceNameOf('pengy-work', digest, 'files');
    if (claim) {
      await this.ensureVolume(claim, digest);
    }

    const limits = { ...(profile?.memoryMb ? { memory: `${profile.memoryMb}Mi` } : {}), ...(profile?.cpus ? { cpu: String(profile.cpus) } : {}) };
    await callApi(this.target, 'POST', `/api/v1/namespaces/${this.options.namespace}/pods`, {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, labels: { ...this.options.labels, 'app.kubernetes.io/name': 'mempengy-compute', 'mempengy/owner': digest.slice(0, 24) } },
      spec: {
        restartPolicy: 'Never',
        automountServiceAccountToken: false,
        // The compute image's user, so a volume (made by the cluster, owned by root) is writable by it.
        securityContext: { runAsUser: COMPUTE_USER, runAsGroup: COMPUTE_USER, fsGroup: COMPUTE_USER },
        ...(this.options.imagePullSecrets?.length ? { imagePullSecrets: this.options.imagePullSecrets.map((secret) => ({ name: secret })) } : {}),
        ...(this.options.nodeSelector ? { nodeSelector: this.options.nodeSelector } : {}),
        containers: [
          {
            name: 'compute',
            image: this.options.image,
            env: Object.entries(computeEnvironment(request)).map(([variable, value]) => ({ name: variable, value })),
            ...(Object.keys(limits).length > 0 ? { resources: { limits, requests: limits } } : {}),
            securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
            volumeMounts: [
              { name: 'data', mountPath: '/data' },
              { name: 'workspace', mountPath: root }
            ]
          }
        ],
        volumes: [
          { name: 'data', emptyDir: {} },
          { name: 'workspace', ...(claim ? { persistentVolumeClaim: { claimName: claim } } : { emptyDir: {} }) }
        ]
      }
    });
    this.started.add(name);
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
