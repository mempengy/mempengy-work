import { createHash, randomBytes } from 'node:crypto';
import { callApi, type ApiTarget } from './api-client';
import { computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import { DEFAULT_WORKSPACE_ROOT, type ComputeProvisioner, type ProvisionStart } from './types';

export interface DockerProvisionerOptions {
  /** The compute image (the `compute` target of the server's Dockerfile). */
  image: string;
  /** The engine: a unix socket (default `/var/run/docker.sock`) or, for a socket proxy, an http address. */
  socketPath?: string;
  baseUrl?: string;
  /** The network the container joins, so it can reach the server by name. */
  network?: string;
  profiles?: ComputeProfile[];
  /** Added to every container, such as `{ team: 'research' }`, so the administrator can find them. */
  labels?: Record<string, string>;
  /** Keep each person's projects in a named volume that outlives the container. Default true. */
  persistWorkspace?: boolean;
}

/** Docker's refusal that the container is already gone or stopped: not a failure when stopping. */
const isGone = (failure: unknown) =>
  typeof (failure as { status?: number }).status === 'number' && [304, 404, 409].includes((failure as { status: number }).status);

/**
 * Starts each computer as a container through the Docker engine's API. The container is removed when it stops. The engine socket is
 * root-equivalent: the documentation recommends a socket proxy that allows only create, start, stop and remove (decision 12).
 */
export class DockerProvisioner implements ComputeProvisioner {
  readonly id = 'docker';
  private readonly started = new Set<string>();
  private readonly target: ApiTarget;

  constructor(private readonly options: DockerProvisionerOptions) {
    this.target = options.baseUrl ? { baseUrl: options.baseUrl } : { socketPath: options.socketPath ?? '/var/run/docker.sock' };
  }

  profiles(): { id: string; label: string }[] {
    return (this.options.profiles ?? []).map(({ id, label }) => ({ id, label }));
  }

  async start(request: ProvisionStart): Promise<void> {
    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const environment = computeEnvironment(request);
    const created = await callApi<{ Id: string }>(
      this.target,
      'POST',
      `/containers/create?name=${resourceNameOf('pengy-compute', digest, randomBytes(3).toString('hex'))}`,
      {
        Image: this.options.image,
        Env: Object.entries(environment).map(([name, value]) => `${name}=${value}`),
        Labels: { ...this.options.labels, 'mempengy.compute': 'true', 'mempengy.owner': digest.slice(0, 24) },
        HostConfig: {
          AutoRemove: true,
          ...(this.options.persistWorkspace === false
            ? {}
            : { Binds: [`${resourceNameOf('pengy-work', digest, 'files')}:${request.workspaceRoot || DEFAULT_WORKSPACE_ROOT}`] }),
          ...(this.options.network ? { NetworkMode: this.options.network } : {}),
          ...(profile?.memoryMb ? { Memory: profile.memoryMb * 1024 * 1024 } : {}),
          ...(profile?.cpus ? { NanoCpus: Math.round(profile.cpus * 1e9) } : {})
        }
      }
    );
    if (!created?.Id) {
      throw new Error('Docker did not say which container it made.');
    }

    try {
      await callApi(this.target, 'POST', `/containers/${created.Id}/start`);
    } catch (failure) {
      await callApi(this.target, 'DELETE', `/containers/${created.Id}?force=true`).catch(() => undefined);
      throw failure;
    }

    this.started.add(created.Id);
  }

  stopAll(): void {
    const ids = [...this.started];
    this.started.clear();
    // Fire and forget: the server is going down, and each container removes itself when it stops.
    for (const id of ids) {
      callApi(this.target, 'POST', `/containers/${id}/stop?t=5`).catch((failure) => {
        if (!isGone(failure)) {
          console.warn(`[provisioning] Could not stop container ${id.slice(0, 12)}: ${(failure as Error).message}`);
        }
      });
    }
  }
}
