import { createHash, randomBytes } from 'node:crypto';
import { callApi, type ApiTarget } from './api-client';
import { AgentNetwork } from './docker-network';
import { AGENT_COMMAND, AGENT_LIMITS, computeEnvironment, resourceNameOf, type ComputeProfile } from './compute-profiles';
import type { LocationConfig, LocationService } from './locations';
import { isRootInLocations, planStart, resolveSource, serviceFor, type BackingSource, type ResolvedSource, type StartPlan } from './mounts';
import { DEFAULT_NETWORK_RANGE, SubnetRange } from './subnets';
import { ProvisionRefused, type ComputeProvisioner, type ProvisionStart } from './types';

export interface DockerProvisionerOptions {
  /** The image a computer runs: the server's own, or one built on it. */
  image: string;
  /** The engine: a unix socket (default `/var/run/docker.sock`) or, for a socket proxy, an http address. */
  socketPath?: string;
  baseUrl?: string;
  /** The network the container joins, so it can reach the server by name. */
  network?: string;
  /** The addresses users' containers get their own small networks from, such as `10.213.0.0/16`. */
  networkRange?: string;
  profiles?: ComputeProfile[];
  /** Added to every container, such as `{ team: 'research' }`, so the administrator can find them. */
  labels?: Record<string, string>;
  /** Where each location's files are, by location id (`workspace`: the person's projects). Docker attaches `nfs` and `hostPath`, not `pvc`. */
  backing?: Record<string, BackingSource>;
  /** The location that is the person's home: `HOME` is set to it. */
  homeLocation?: string;
  /** With a user and group id from the sign-in, the container runs as them; lower ids are refused (default 1000). */
  minUid?: number;
  /** Given to users' containers, which reach other hosts through it. */
  outgoingProxy?: string;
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

/** What a container may use, and for a user's container what it may not do: it holds no privilege and can gain none. */
function limitsOf(profile: ComputeProfile | undefined, isAgent: boolean): Record<string, unknown> {
  const { memoryMb, cpus } = { ...(isAgent ? AGENT_LIMITS : {}), ...profile };

  return {
    ...(memoryMb ? { Memory: memoryMb * 1024 * 1024 } : {}),
    ...(cpus ? { NanoCpus: Math.round(cpus * 1e9) } : {}),
    ...(isAgent ? { CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], PidsLimit: AGENT_LIMITS.processes, Init: true } : {})
  };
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
  private readonly networks: AgentNetwork;

  constructor(private readonly options: DockerProvisionerOptions) {
    this.target = options.baseUrl ? { baseUrl: options.baseUrl } : { socketPath: options.socketPath ?? '/var/run/docker.sock' };
    this.networks = new AgentNetwork(this.target, new SubnetRange(options.networkRange ?? DEFAULT_NETWORK_RANGE), options.outgoingProxy);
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

  /**
   * Where the person's projects are when nothing of the administrator's holds them: the container's own scratch space, which goes with
   * it. A container that runs as the person gets a tmpfs they own, since the image's folders belong to another user.
   */
  private projectsStorage({ root, runAs, isOwnStorage }: StartPlan) {
    if (isOwnStorage || !runAs) {
      return {};
    }

    return { Tmpfs: { [root]: `uid=${runAs.uid},gid=${runAs.gid},mode=0755` } };
  }

  async start(request: ProvisionStart): Promise<void> {
    const profile = this.options.profiles?.find((candidate) => candidate.id === request.profile);
    const digest = createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex');
    const plan = planStart(request, this.options);
    const isAgent = request.role === 'agent';
    const environment = computeEnvironment({ ...request, workspaceRoot: plan.root, home: plan.home, outgoingProxy: this.options.outgoingProxy });
    const mounts = this.mountsFor(request, plan.root);
    const projects = this.projectsStorage(plan);
    const name = request.containerId ? `pengy-agent-${request.containerId}` : resourceNameOf('pengy-compute', digest, randomBytes(3).toString('hex'));
    const network = isAgent ? name : this.options.network;
    if (isAgent) {
      await this.networks.create(name, request.hubUrl);
    }

    try {
      await this.launch(name, { network, isAgent, plan, environment, digest, projects, mounts, profile });
    } catch (error) {
      if (isAgent) {
        await this.networks.remove(name);
      }

      throw error;
    }
  }

  private async launch(
    name: string,
    {
      network,
      isAgent,
      plan,
      environment,
      digest,
      projects,
      mounts,
      profile
    }: {
      network?: string;
      isAgent: boolean;
      plan: StartPlan;
      environment: Record<string, string>;
      digest: string;
      projects: object;
      mounts: object[];
      profile?: ComputeProfile;
    }
  ) {
    const created = await callApi<{ Id: string }>(this.target, 'POST', `/containers/create?name=${name}`, {
      Image: this.options.image,
      // The image's health check asks a server; a user's container listens on no port.
      ...(isAgent ? { Cmd: AGENT_COMMAND, Healthcheck: { Test: ['NONE'] } } : {}),
      ...(plan.runAs ? { User: `${plan.runAs.uid}:${plan.runAs.gid}` } : {}),
      Env: Object.entries(environment).map(([name, value]) => `${name}=${value}`),
      Labels: { ...this.options.labels, 'mempengy.compute': 'true', 'mempengy.owner': digest.slice(0, 24) },
      HostConfig: {
        AutoRemove: true,
        ...projects,
        ...(mounts.length > 0 ? { Mounts: mounts } : {}),
        ...(network ? { NetworkMode: network } : {}),
        ...limitsOf(profile, isAgent)
      }
    });
    if (!created?.Id) {
      throw new Error('Docker did not say which container it made.');
    }

    try {
      await callApi(this.target, 'POST', `/containers/${created.Id}/start`);
    } catch (failure) {
      await callApi(this.target, 'DELETE', `/containers/${created.Id}?force=true`).catch(() => undefined);
      throw failure;
    }

    if (!isAgent) {
      this.started.add(created.Id);
    }
  }

  async release(containerId: string): Promise<void> {
    const name = `pengy-agent-${containerId}`;
    await callApi(this.target, 'DELETE', `/containers/${name}?force=true`).catch((error) => {
      if (!isGone(error)) {
        throw error;
      }
    });
    await this.networks.remove(name);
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
