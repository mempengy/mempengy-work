import { renderTemplate } from './context.js';
import { TemplateError } from './errors.js';
import type { LocationAccess, LocationService } from './provisioner.js';

/** Where a started computer keeps projects when the administrator does not say. */
export const DEFAULT_WORKSPACE_ROOT = '/workspace';

export type ProvisionFailureCode =
  'not_configured' | 'not_permitted' | 'over_quota' | 'unknown_profile' | 'invalid_identity' | 'offline' | 'timeout' | 'failed';

/** A start the provisioner refuses for a reason the person or administrator can act on. */
export class ProvisionRefused extends Error {
  constructor(
    readonly code: ProvisionFailureCode,
    message: string
  ) {
    super(message);
  }
}

export type LocationDelivery = 'mount' | 'stage';

export interface LocationConfig {
  id: string;
  name: string;
  path: string;
  access: LocationAccess;
  visibleTo: string[];
  delivery: LocationDelivery[];
  isolation?: 'scoped';
}

export interface MountedLocation {
  id: string;
  name: string;
  path: string;
  access: LocationAccess;
}

export interface PersonIdentity {
  groups: string[];
  attributes: Record<string, string | number>;
}

export interface ProvisionStart {
  role?: 'agent';
  containerId?: string;
  ownerId: string;
  workspaceId: string;
  profile?: string;
  label: string;
  hubUrl: string;
  joinToken: string;
  workspaceRoot?: string;
  identity?: PersonIdentity;
  username?: string;
  locations?: MountedLocation[];
  idleExitMinutes?: number;
}

/** Runtime lifecycle interface implemented by bundled and adapted provisioners. */
export interface ComputeProvisioner {
  readonly id: string;
  profiles(): { id: string; label: string }[];
  start(request: ProvisionStart): Promise<void>;
  release?(containerId: string, ownerId: string): Promise<void>;
  sweep?(): Promise<void>;
  stopAll(): void;
  serves?(location: LocationConfig): LocationService;
}

export interface ComputeProfile {
  id: string;
  label: string;
  memoryMb?: number;
  cpus?: number;
}

export function resourceNameOf(prefix: string, digest: string, suffix: string): string {
  return `${prefix}-${digest.slice(0, 12)}-${suffix}`;
}

export const AGENT_COMMAND = [
  '/bin/sh',
  '-c',
  'token="$PENGY_JOIN_TOKEN"; unset PENGY_JOIN_TOKEN; exec node apps/server/dist/index.js container <<END\n$token\nEND'
];

export const AGENT_LIMITS = { memoryMb: 4096, cpus: 2, processes: 4096, idleMemoryMb: 256, idleCpus: 0.1 };

export function computeEnvironment(request: {
  role?: 'agent';
  outgoingProxy?: string;
  hubUrl: string;
  joinToken: string;
  workspaceRoot?: string;
  idleExitMinutes?: number;
  home?: string;
  username?: string;
}): Record<string, string> {
  return {
    PENGY_CONTAINER_HUB_URL: request.hubUrl,
    PENGY_JOIN_TOKEN: request.joinToken,
    PENGY_WORKSPACE_ROOT: request.workspaceRoot || '/workspace',
    ...(request.home ? { HOME: request.home } : {}),
    ...(request.outgoingProxy ? { PENGY_OUTGOING_PROXY: request.outgoingProxy } : {}),
    ...(request.username ? { PENGY_USERNAME: request.username } : {})
  };
}

export interface BackingSource {
  nfs?: { server: string; path: string };
  pvc?: string;
  hostPath?: string;
  subPath?: string;
}

export type ResolvedSource =
  { kind: 'nfs'; server: string; path: string } | { kind: 'pvc'; claim: string; subPath?: string } | { kind: 'hostPath'; path: string };

export type SourceKind = ResolvedSource['kind'];

export interface RunAs {
  uid: number;
  gid: number;
}

const LOWEST_ID = 1000;
const IDENTITY_PLACEHOLDER = /\{identity\.[A-Za-z][A-Za-z0-9_]*\}/;

const refused = (message: string) => new ProvisionRefused('invalid_identity', message);

function normalizePosix(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const stack: string[] = [];
  for (const segment of parts) {
    if (segment === '.') {
      continue;
    }

    if (segment === '..') {
      stack.pop();
    } else {
      stack.push(segment);
    }
  }

  return `/${stack.join('/')}`;
}

function joinPosix(base: string, subPath: string): string {
  return normalizePosix(`${base}/${subPath}`);
}

function isInside(path: string, parent: string): boolean {
  const child = normalizePosix(path);
  const base = normalizePosix(parent);

  return child === base || base === '/' || child.startsWith(`${base}/`);
}

export function runAsOf(identity: PersonIdentity | undefined, minUid: number | undefined): RunAs | undefined {
  const { uid, gid } = identity?.attributes ?? {};
  if (uid === undefined && gid === undefined) {
    return undefined;
  }

  if (uid === undefined || gid === undefined) {
    throw refused(
      `Your account has a ${uid === undefined ? 'group id' : 'user id'} but no ${uid === undefined ? 'user id' : 'group id'}. Ask your administrator.`
    );
  }

  const lowest = Math.max(1, minUid ?? LOWEST_ID);
  for (const [name, value] of [
    ['user id', uid],
    ['group id', gid]
  ] as const) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < lowest || value > 2_147_483_647) {
      throw refused(`Your account's ${name} cannot be used to start a computer. Ask your administrator.`);
    }
  }

  return { uid: uid as number, gid: gid as number };
}

export function resolveSource(backing: BackingSource, identity: PersonIdentity | undefined, workspaceId: string): ResolvedSource {
  const scope = { identity: identity?.attributes ?? {}, workspaceId };
  try {
    const subPath = backing.subPath === undefined ? undefined : renderTemplate(backing.subPath, scope);
    if (backing.nfs) {
      const path = renderTemplate(backing.nfs.path, scope);

      return { kind: 'nfs', server: backing.nfs.server, path: subPath ? joinPosix(path, subPath) : path };
    }

    if (backing.pvc) {
      return { kind: 'pvc', claim: backing.pvc, ...(subPath ? { subPath } : {}) };
    }

    const path = renderTemplate(backing.hostPath ?? '/', scope);

    return { kind: 'hostPath', path: subPath ? joinPosix(path, subPath) : path };
  } catch (failure) {
    if (failure instanceof TemplateError) {
      throw refused(failure.message);
    }

    throw failure;
  }
}

export const isBackingPerPerson = (backing: BackingSource): boolean =>
  [backing.nfs?.path, backing.hostPath, backing.subPath].some((template) => template !== undefined && IDENTITY_PLACEHOLDER.test(template));

const kindOf = (backing: BackingSource): SourceKind => {
  if (backing.nfs) {
    return 'nfs';
  }

  return backing.pvc ? 'pvc' : 'hostPath';
};

export function serviceFor(backing: BackingSource | undefined, supported: readonly SourceKind[], location: LocationConfig): LocationService {
  if (!backing) {
    return { mount: false, stage: false, scoped: false, enforcesReadOnly: false, reason: `compute.backing has no entry for ${location.id}` };
  }

  const kind = kindOf(backing);
  if (!supported.includes(kind)) {
    return { mount: false, stage: false, scoped: false, enforcesReadOnly: false, reason: `this provisioner cannot attach a ${kind} source` };
  }

  const isScoped = isBackingPerPerson(backing);

  return {
    mount: true,
    stage: false,
    scoped: isScoped,
    enforcesReadOnly: true,
    ...(isScoped ? {} : { reason: `${location.id} is the same directory for everyone` })
  };
}

export function homeOf(locations: MountedLocation[] | undefined, homeLocation: string | undefined): string | undefined {
  return homeLocation ? locations?.find((location) => location.id === homeLocation)?.path : undefined;
}

export const isRootInLocations = (root: string, locations: MountedLocation[] | undefined): boolean =>
  (locations ?? []).some((location) => isInside(root, location.path));

export interface StartPlan {
  root: string;
  runAs?: RunAs;
  home?: string;
  isOwnStorage: boolean;
}

export function planStart(request: ProvisionStart, options: { backing?: Record<string, BackingSource>; homeLocation?: string; minUid?: number }): StartPlan {
  const root = request.workspaceRoot || DEFAULT_WORKSPACE_ROOT;
  const runAs = runAsOf(request.identity, options.minUid);

  return {
    root,
    runAs,
    home: runAs ? (homeOf(request.locations, options.homeLocation) ?? '/data') : undefined,
    isOwnStorage: !!options.backing?.['workspace'] || isRootInLocations(root, request.locations)
  };
}
