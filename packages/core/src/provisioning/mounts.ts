import { posix } from 'node:path';
import {
  IdentityMissing,
  isInside,
  isPerPerson,
  renderTemplate,
  type LocationConfig,
  type LocationService,
  type MountedLocation,
  type PersonIdentity
} from './locations';
import { DEFAULT_WORKSPACE_ROOT, ProvisionRefused, type ProvisionStart } from './types';

/** Where one location's files really are. Exactly one source. Paths and `subPath` may name the person. */
export interface BackingSource {
  nfs?: { server: string; path: string };
  pvc?: string;
  hostPath?: string;
  subPath?: string;
}

/** A source with the person's values filled in. */
export type ResolvedSource =
  { kind: 'nfs'; server: string; path: string } | { kind: 'pvc'; claim: string; subPath?: string } | { kind: 'hostPath'; path: string };

export type SourceKind = ResolvedSource['kind'];

/** The person's own user and group ids for the computer, from the sign-in. */
export interface RunAs {
  uid: number;
  gid: number;
}

const LOWEST_ID = 1000;

const refused = (message: string) => new ProvisionRefused('invalid_identity', message);

/**
 * The ids the computer runs as, taken from the person's sign-in and from nowhere else. Without a `uid` the computer runs as the
 * image's own user. A `uid` without a `gid` is refused rather than guessed, and so is anything below `minUid` (root included):
 * on a shared filesystem the user id is the only thing keeping one person out of another's files.
 */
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

/** Works out one backing for this person and workspace. A value the sign-in did not give is a refusal that says which. */
export function resolveSource(backing: BackingSource, identity: PersonIdentity | undefined, workspaceId: string): ResolvedSource {
  const values = { attributes: identity?.attributes ?? {}, workspaceId };
  try {
    const subPath = backing.subPath === undefined ? undefined : renderTemplate(backing.subPath, values);
    if (backing.nfs) {
      const path = renderTemplate(backing.nfs.path, values);

      return { kind: 'nfs', server: backing.nfs.server, path: subPath ? posix.join(path, subPath) : path };
    }

    if (backing.pvc) {
      return { kind: 'pvc', claim: backing.pvc, ...(subPath ? { subPath } : {}) };
    }

    const path = renderTemplate(backing.hostPath ?? '/', values);

    return { kind: 'hostPath', path: subPath ? posix.join(path, subPath) : path };
  } catch (failure) {
    if (failure instanceof IdentityMissing) {
      throw refused(failure.message);
    }

    throw failure;
  }
}

/** Whether a backing gives each person their own directory, so the computer cannot reach beyond it. */
export const isBackingPerPerson = (backing: BackingSource): boolean =>
  [backing.nfs?.path, backing.hostPath, backing.subPath].some((template) => template !== undefined && isPerPerson(template));

const kindOf = (backing: BackingSource): SourceKind => {
  if (backing.nfs) {
    return 'nfs';
  }

  return backing.pvc ? 'pvc' : 'hostPath';
};

/** What a provisioner says about a location, from the backing it was given and the source kinds it can attach. */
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

/** The path of the home location, where the person's `HOME` goes, if the administrator named one and it is delivered. */
export function homeOf(locations: MountedLocation[] | undefined, homeLocation: string | undefined): string | undefined {
  return homeLocation ? locations?.find((location) => location.id === homeLocation)?.path : undefined;
}

/** Whether the person's projects already live inside a delivered location, so they need no scratch space of their own. */
export const isRootInLocations = (root: string, locations: MountedLocation[] | undefined): boolean =>
  (locations ?? []).some((location) => isInside(root, location.path));

/** What one start needs worked out before anything is made: where projects are, who the computer runs as, and whether it has storage of its own. */
export interface StartPlan {
  root: string;
  runAs?: RunAs;
  /** `HOME` for the computer: the home location, or a writable place of its own. Set only when it runs as the person. */
  home?: string;
  /** The projects are on storage the person owns (a backing for them, or inside a location), so no volume is generated. */
  isOwnStorage: boolean;
}

export function planStart(request: ProvisionStart, options: { backing?: Record<string, BackingSource>; homeLocation?: string; minUid?: number }): StartPlan {
  const root = request.workspaceRoot || DEFAULT_WORKSPACE_ROOT;
  const runAs = runAsOf(request.identity, options.minUid);
  const targets = [root, ...(request.locations ?? []).map(({ path }) => path)];
  for (const target of targets) {
    if (
      !posix.isAbsolute(target) ||
      ['/app', '/data', '/bin', '/usr', '/lib', '/etc', '/proc', '/sys', '/dev', '/run'].some(
        (reserved) => isInside(posix.resolve(target), reserved) || isInside(reserved, posix.resolve(target))
      )
    ) {
      throw new ProvisionRefused('failed', 'The workspace or location overlaps a protected container path.');
    }
  }

  return {
    root,
    runAs,
    home: runAs ? (homeOf(request.locations, options.homeLocation) ?? '/data') : undefined,
    isOwnStorage: !!options.backing?.['workspace'] || isRootInLocations(root, request.locations)
  };
}
