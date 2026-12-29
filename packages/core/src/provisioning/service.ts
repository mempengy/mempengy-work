import { randomUUID } from 'node:crypto';
import type { Allocations } from './allocations';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RuntimeRegistry } from '../workspace/remote';
import { STARTED_LABEL } from '../workspace/remote/registry';
import type { PersonIdentities } from './identities';
import { isRootInLocations } from './mounts';
import { checkLocations, IdentityMissing, mountedFor, NO_IDENTITY, renderTemplate, templateNames, type LocationConfig } from './locations';
import {
  DEFAULT_PROVISIONING_LIMITS,
  ProvisionRefused,
  type ComputeProvisioner,
  type ProvisionFailureCode,
  type ProvisionResult,
  type ProvisionStarter,
  type ProvisioningLimits
} from './types';

const failed = (code: ProvisionFailureCode, message: string): ProvisionResult => ({ status: 'failed', code, message });

/**
 * Gives a person a computer when something needs one. It is idempotent per person and workspace: a computer that is attached is
 * returned, a start already under way is waited for, and only otherwise is one started. Several calls at once start one.
 */
export class ComputeProvisioning {
  private provisioner?: ComputeProvisioner;
  allocations?: Allocations;

  async retire(ownerId: string, generation: string) {
    await this.provisioner?.stop?.(generation);
    await this.allocations?.release(ownerId, generation);
  }
  private hubUrl = '';
  private limits: ProvisioningLimits;
  private locations: LocationConfig[] = [];
  private keepsWorkspace = false;
  /** What the sign-in said about each person; the server tells it on every request that carries a session. */
  identities?: PersonIdentities;
  private readonly starting = new Map<string, Promise<ProvisionResult>>();
  /** Told about each start, for audit. */
  onStart?: (start: { ownerId: string; workspaceId: string; startedBy: ProvisionStarter; runtimeId: string }) => void;

  constructor(
    private readonly registry: Pick<RuntimeRegistry, 'runtimeFor' | 'list' | 'issueJoinToken'>,
    limits: Partial<ProvisioningLimits> = {}
  ) {
    this.limits = { ...DEFAULT_PROVISIONING_LIMITS, ...limits };
  }

  /**
   * Sets what starts computers, once the address they join is known, and the places people may use in place. Throws, naming the
   * location, when the list is wrong or this provisioner cannot deliver one of them the way it must: better to stop at start-up than
   * to hand a person a computer without their home directory, or with someone else's.
   */
  use(
    provisioner: ComputeProvisioner,
    hubUrl: string,
    limits: Partial<ProvisioningLimits> = {},
    places: { locations?: LocationConfig[]; knownAttributes?: ReadonlySet<string>; keepsWorkspace?: boolean } = {}
  ): void {
    const locations = places.locations ?? [];
    const merged = { ...this.limits, ...limits };
    checkLocations(locations, places.knownAttributes ?? new Set());
    this.checkRoot(merged.workspaceRoot, places.knownAttributes ?? new Set());
    this.checkServed(provisioner, locations);
    this.provisioner = provisioner;
    this.hubUrl = hubUrl;
    this.limits = merged;
    this.locations = locations;
    this.keepsWorkspace = places.keepsWorkspace ?? false;
  }

  private checkRoot(root: string, knownAttributes: ReadonlySet<string>): void {
    for (const name of templateNames(root).identity) {
      if (!knownAttributes.has(name)) {
        throw new Error(`The workspace root uses {identity.${name}}, but no authenticator has an attribute of that name.`);
      }
    }
  }

  private checkServed(provisioner: ComputeProvisioner, locations: LocationConfig[]): void {
    for (const location of locations) {
      const served = provisioner.serves?.(location);
      if (!served?.mount) {
        throw new Error(`Location ${location.id} cannot be delivered: ${served?.reason ?? `the ${provisioner.id} provisioner has nothing to back it with`}.`);
      }

      if (location.isolation === 'scoped' && !served.scoped) {
        throw new Error(
          `Location ${location.id} needs isolation, which the ${provisioner.id} provisioner cannot give it: ${served.reason ?? 'its backing is not per person'}.`
        );
      }

      if (location.access === 'read-only' && !served.enforcesReadOnly) {
        throw new Error(`Location ${location.id} is read-only, which the ${provisioner.id} provisioner cannot enforce below the computer.`);
      }
    }
  }

  /** Whether the server can start a computer at all: the tool is offered only then. */
  isAvailable(): boolean {
    return !!this.provisioner && this.limits.agentMayProvision !== 'never';
  }

  /**
   * Where the server assumes this person's projects are on a computer that has not said yet: what it starts computers with, worked
   * out for them. Undefined when the root names the person and the server has not heard who they are.
   */
  workspaceRootFor(ownerId: string): string | undefined {
    try {
      return renderTemplate(this.limits.workspaceRoot, { attributes: this.identities?.peek(ownerId)?.attributes ?? {} });
    } catch {
      return undefined;
    }
  }

  /**
   * Whether a computer the server starts for this person keeps their projects after it stops: the administrator named storage for them,
   * or their projects' root is inside a location they can see. Otherwise the files are scratch space and go with the computer.
   */
  keepsFilesOf(ownerId: string): boolean {
    if (this.keepsWorkspace) {
      return true;
    }

    try {
      const person = this.identities?.peek(ownerId) ?? NO_IDENTITY;

      return isRootInLocations(renderTemplate(this.limits.workspaceRoot, { attributes: person.attributes }), mountedFor(this.locations, person));
    } catch {
      return false;
    }
  }

  get policy(): ProvisioningLimits['agentMayProvision'] {
    return this.limits.agentMayProvision;
  }

  profiles(): { id: string; label: string }[] {
    return this.provisioner?.profiles() ?? [];
  }

  /** Whether a computer is attached to this person's workspace and connected. */
  isAttached(ownerId: string, workspaceId: string): boolean {
    return !!this.registry.runtimeFor(ownerId, workspaceId)?.isConnected;
  }

  provision(request: { ownerId: string; workspaceId: string; profile?: string; startedBy: ProvisionStarter }): Promise<ProvisionResult> {
    const key = `${request.ownerId}\n${request.workspaceId}`;
    const running = this.starting.get(key);
    if (running) {
      return running;
    }

    const attempt = this.run(request).finally(() => this.starting.delete(key));
    this.starting.set(key, attempt);

    return attempt;
  }

  private async run({
    ownerId,
    workspaceId,
    profile,
    startedBy
  }: {
    ownerId: string;
    workspaceId: string;
    profile?: string;
    startedBy: ProvisionStarter;
  }): Promise<ProvisionResult> {
    const attached = this.registry.runtimeFor(ownerId, workspaceId);
    if (attached?.isConnected) {
      return { status: 'ready', runtimeId: attached.runtimeId ?? '', wasStarted: false };
    }

    if (attached) {
      return failed(
        'offline',
        'A computer is attached to this project but is not connected right now. It reconnects by itself; try again in a moment, or ask the user to start it.'
      );
    }

    const refusal = this.refusal(ownerId, profile);
    if (refusal || !this.provisioner) {
      return refusal ?? failed('not_configured', 'This server cannot start a computer.');
    }

    const person = await this.identityOf(ownerId);
    let start: { workspaceRoot: string; locations: ReturnType<typeof mountedFor> };
    try {
      start = {
        workspaceRoot: renderTemplate(this.limits.workspaceRoot, { attributes: person.attributes }),
        locations: mountedFor(this.locations, person)
      };
    } catch (failure) {
      if (failure instanceof IdentityMissing) {
        return failed('invalid_identity', failure.message);
      }

      throw failure;
    }

    const generation = randomUUID();
    const expiresAt = Date.now() + this.limits.readyTimeoutMs + 60_000;
    if (this.allocations && !(await this.allocations.reserve(ownerId, workspaceId, generation, expiresAt))) {
      return failed('offline', 'Another server is starting or serving this workspace.');
    }

    try {
      const { token } = await this.registry.issueJoinToken(ownerId, STARTED_LABEL, workspaceId, this.limits.readyTimeoutMs + 60_000, generation);
      await this.provisioner.start({
        ownerId,
        workspaceId,
        generation,
        profile,
        label: STARTED_LABEL,
        hubUrl: this.hubUrl,
        joinToken: token,
        workspaceRoot: start.workspaceRoot,
        identity: person,
        locations: start.locations,
        idleExitMinutes: this.limits.idleExitMinutes
      });
    } catch (failure) {
      await this.allocations?.release(ownerId, generation);
      if (failure instanceof ProvisionRefused) {
        return failed(failure.code, failure.message);
      }

      return failed('failed', `The computer could not be started: ${(failure as Error).message}`);
    }

    const ready = await this.waitForConnection(ownerId, workspaceId);
    if (!ready) {
      await this.retire(ownerId, generation);
      return failed('timeout', 'The computer was started but has not connected yet. Try again in a moment.');
    }

    await this.allocations?.confirm(ownerId, generation);
    this.onStart?.({ ownerId, workspaceId, startedBy, runtimeId: ready });

    return { status: 'ready', runtimeId: ready, wasStarted: true };
  }

  private async identityOf(ownerId: string) {
    return (await this.identities?.get(ownerId).catch(() => undefined)) ?? NO_IDENTITY;
  }

  private refusal(ownerId: string, profile: string | undefined): ProvisionResult | null {
    if (!this.provisioner) {
      return failed('not_configured', 'This server cannot start a computer. Ask the user to join one in Settings.');
    }

    if (this.limits.agentMayProvision === 'never') {
      return failed('not_permitted', 'Your administrator does not let chats start a computer. Ask the user to join one in Settings.');
    }

    if (profile && !this.provisioner.profiles().some((known) => known.id === profile)) {
      return failed(
        'unknown_profile',
        `There is no profile "${profile}". The profiles are: ${
          this.provisioner
            .profiles()
            .map((known) => known.id)
            .join(', ') || 'none'
        }.`
      );
    }

    if (this.registry.list(ownerId).length >= this.limits.maxRuntimesPerUser) {
      return failed('over_quota', `The user already has ${this.limits.maxRuntimesPerUser} computers, the most allowed. Ask them to remove one in Settings.`);
    }

    return null;
  }

  private async waitForConnection(ownerId: string, workspaceId: string): Promise<string | null> {
    const deadline = Date.now() + this.limits.readyTimeoutMs;
    while (Date.now() < deadline) {
      const runtime = this.registry.runtimeFor(ownerId, workspaceId);
      if (runtime?.isConnected) {
        return runtime.runtimeId ?? '';
      }

      await sleep(100);
    }

    return null;
  }

  stopAll(): void {
    this.provisioner?.stopAll();
  }
}
