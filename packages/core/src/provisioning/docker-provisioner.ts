import { createHash, randomBytes } from 'node:crypto';
import { callApi, type ApiTarget } from './api-client';
import { computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import type { LocationConfig, LocationService } from './locations';
import { isRootInLocations, planStart, resolveSource, serviceFor, type BackingSource, type ResolvedSource, type StartPlan } from './mounts';
import { ProvisionRefused, type ComputeProvisioner, type ProvisionStart } from './types';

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
  /** Where each location's files are, by location id (`workspace`: the person's projects). Docker attaches `nfs` and `hostPath`, not `pvc`. */
  backing?: Record<string, BackingSource>;
  /** The location that is the person's home: `HOME` is set to it. */
  homeLocation?: string;
  /** With a user and group id from the sign-in, the container runs as them; lower ids are refused (default 1000). */
  minUid?: number;
}

/** The engine's mount for a source. An NFS export becomes a volume the engine mounts itself. */
function mountOf(source: ResolvedSource, target: string, isReadOnly: boolean): Record<string, unknown> {
  if (source.kind === 'nfs') {
    return {
      Type: 'volume',
      Target: target,
      ReadOnly: isReadOnly,
      VolumeOptions: {
        NoCopy: true,
        DriverConfig: { Name: 'local', Options: { type: 'nfs', o: `addr=${source.server},${isReadOnly ? 'ro' : 'rw'}`, device: `:${source.path}` } }
      }
    };
  }

  if (source.kind === 'hostPath') {
    return { Type: 'bind', Source: source.path, Target: target, ReadOnly: isReadOnly };
  }

  throw new ProvisionRefused('failed', 'Docker cannot attach a volume claim.');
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

  serves(location: LocationConfig): LocationService {
    return serviceFor(this.options.backing?.[location.id], ['nfs', 'hostPath'], location);
  }

  /** The engine's mounts for the person's locations and, unless those already hold it, their projects. */
  private mountsFor(request: ProvisionStart, root: string): Record<string, unknown>[] {
    const mounts = (request.locations ?? []).map((location) => {
      const backing = this.options.backing?.[location.id];
      if (!backing) {
        throw new ProvisionRefused('failed', `Location ${location.id} has no backing configured.`);
      }

      return mountOf(resolveSource(backing, request.identity, request.workspaceId), location.path, location.access === 'read-only');
    });
    const projects = this.options.backing?.['workspace'];
    if (projects && !isRootInLocations(root, request.locations)) {
      mounts.push(mountOf(resolveSource(projects, request.identity, request.workspaceId), root, false));
    }

    return mounts;
  }

  /** The engine's volumes for the person's projects: a generated named volume, a tmpfs they own, or none when their storage holds them. */
  private projectsStorage(plan: StartPlan, digest: string) {
    const { root, runAs, isOwnStorage } = plan;
    if (isOwnStorage) {
      return {};
    }

    if (!runAs) {
      return this.options.persistWorkspace === false ? {} : { Binds: [`${resourceNameOf('pengy-work', digest, 'files')}:${root}`] };
    }

    if (this.options.persistWorkspace !== false) {
      // A volume the engine makes belongs to root, so the person could not write to it, and a quiet fallback would lose their files.
      throw new ProvisionRefused(
        'failed',
        'Containers run as the person, so their projects need storage they own: set compute.backing.workspace, put workspaceRoot inside a location, or set persistWorkspace to false.'
      );
    }

    return { Tmpfs: { [root]: `uid=${runAs.uid},gid=${runAs.gid},mode=0755` } };
  }

  async start(request: ProvisionStart): Promise<void> {
    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const plan = planStart(request, this.options);
    const environment = computeEnvironment({ ...request, workspaceRoot: plan.root, home: plan.home });
    const mounts = this.mountsFor(request, plan.root);
    const projects = this.projectsStorage(plan, digest);
    const created = await callApi<{ Id: string }>(
      this.target,
      'POST',
      `/containers/create?name=${resourceNameOf('pengy-compute', digest, randomBytes(3).toString('hex'))}`,
      {
        Image: this.options.image,
        ...(plan.runAs ? { User: `${plan.runAs.uid}:${plan.runAs.gid}` } : {}),
        Env: Object.entries(environment).map(([name, value]) => `${name}=${value}`),
        Labels: { ...this.options.labels, 'mempengy.compute': 'true', 'mempengy.owner': digest.slice(0, 24) },
        HostConfig: {
          AutoRemove: true,
          ...projects,
          ...(mounts.length > 0 ? { Mounts: mounts } : {}),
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
