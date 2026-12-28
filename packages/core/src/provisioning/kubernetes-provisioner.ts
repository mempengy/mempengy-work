import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { callApi, type ApiTarget } from './api-client';
import { computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import type { ComputeProvisioner, ProvisionStart } from './types';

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
}

const SERVICE_ACCOUNT = '/var/run/secrets/kubernetes.io/serviceaccount';

/** The options a server running in a pod can read for itself: the API address from the environment, the token and certificate from its service account. */
export function inClusterOptions(options: Pick<KubernetesProvisionerOptions, 'image'> & Partial<KubernetesProvisionerOptions>): KubernetesProvisionerOptions {
  const host = process.env['KUBERNETES_SERVICE_HOST'];
  if (!options.baseUrl && !host) {
    throw new Error('Not running in a cluster: set the Kubernetes API address.');
  }

  return {
    baseUrl: `https://${host}:${process.env['KUBERNETES_SERVICE_PORT'] ?? '443'}`,
    namespace: options.namespace ?? readFileSync(`${SERVICE_ACCOUNT}/namespace`, 'utf8').trim(),
    token: readFileSync(`${SERVICE_ACCOUNT}/token`, 'utf8').trim(),
    ca: readFileSync(`${SERVICE_ACCOUNT}/ca.crt`),
    ...options
  };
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
    const limits = { ...(profile?.memoryMb ? { memory: `${profile.memoryMb}Mi` } : {}), ...(profile?.cpus ? { cpu: String(profile.cpus) } : {}) };
    await callApi(this.target, 'POST', `/api/v1/namespaces/${this.options.namespace}/pods`, {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, labels: { ...this.options.labels, 'app.kubernetes.io/name': 'mempengy-compute', 'mempengy/owner': digest.slice(0, 24) } },
      spec: {
        restartPolicy: 'Never',
        automountServiceAccountToken: false,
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
              { name: 'workspace', mountPath: '/workspace' }
            ]
          }
        ],
        volumes: [
          { name: 'data', emptyDir: {} },
          { name: 'workspace', emptyDir: {} }
        ]
      }
    });
    this.started.add(name);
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
