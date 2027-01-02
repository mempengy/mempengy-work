import { parseGitServersConfig, type GitServersConfig } from '@mempengy/core/git-hosting/admin-config';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import type { StorageLimits } from '@mempengy/core/blob-quota';
import { parseLocations, type LocationConfig } from '@mempengy/core/provisioning/locations';
import { DEFAULT_POD_NAME_PREFIX, isValidPodNamePrefix } from '@mempengy/provisioner-kubernetes';
import { parseBacking, type BackingConfig } from './backing';
import { parseAttributeSpecs, type AttributeSpec } from './attributes';

export interface AuthenticatorConfig {
  id: string;
  module: string;
  displayName: string;
  options: unknown;
  attributes: Record<string, AttributeSpec>;
  /** A session older than this is refreshed with the module. */
  refreshAfterSeconds: number;
  /** If set, a session whose claims are older than this is refreshed before use, and ends if it cannot be. */
  maxClaimAgeSeconds?: number;
}

export interface HubConfig {
  configDir: string;
  /** The address browsers reach this Hub at. Callback URLs are built from it. */
  publicUrl?: string;
  modulesDir?: string;
  allow?: string[];
  authenticators: AuthenticatorConfig[];
  /** Groups whose members are administrators. Everyone else is a member. */
  adminGroups: string[];
  /** What each user may store. */
  storage: StorageLimits;
  /** What people may do with their git credentials. */
  git: GitPolicy;
  /** Whether the server starts computers for people when a chat needs one. */
  compute: ComputeStartConfig;
  /** Places on the server's storage people may use in place, such as shared datasets and home directories. */
  locations: LocationConfig[];
}

/** The Hub config's `compute` section. */
export interface ComputeStartConfig {
  /** What starts a computer. `none` (the default): none configured. `process`: a child of this server. `docker`, `kubernetes`: built-in container/pod provisioners. `module`: an external `@mempengy/hub-sdk` provisioner module named by `module`. */
  provisioner: 'none' | 'process' | 'docker' | 'kubernetes' | 'module';
  /** Module specifier (package name or relative path) when `provisioner` is `module`. */
  module?: string;
  /** Options passed to the external provisioner module factory when `provisioner` is `module`. Supports `{ env: NAME }` references. */
  options?: unknown;
  /** For `docker` and `kubernetes`: the compute image, the address a started computer reaches this server at, and where it runs. */
  image?: string;
  hubUrl?: string;
  /** Docker: the network, and the engine's socket or its http address (a socket proxy). */
  network?: string;
  /** Docker: the addresses users' own containers get their networks from, 16 each (default `10.213.0.0/16`). */
  networkRange?: string;
  socketPath?: string;
  dockerUrl?: string;
  /** Kubernetes: the namespace (default: the server's own), and where pods may run. */
  namespace?: string;
  podNamePrefix?: string;
  nodeSelector?: Record<string, string>;
  runtimeClassName?: string;
  imagePullSecrets?: string[];
  /** Kubernetes: when a node pulls the compute image (`Always`, `IfNotPresent`, `Never`). Left out, Kubernetes decides from the tag. */
  imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never';
  /** Where a started computer keeps projects (default `/workspace`). It is scratch space that goes with the computer unless `backing.workspace` or a location holds it. */
  workspaceRoot?: string;
  /**
   * How the provisioner backs each location, by the location's id, and the person's own projects under the key `workspace`. Which
   * one source: an NFS export, an existing volume claim, or a directory on the host. Paths and `subPath` may name the person.
   */
  backing?: Record<string, BackingConfig>;
  /** The location that holds the person's home directory: the computer's `HOME` is set to it. */
  homeLocation?: string;
  /** Computers run as the person's own `uid` and `gid` from the sign-in; ids below this are refused (default 1000). */
  minUid?: number;
  /** Minutes without a request after which a started computer stops, to be started again when needed (default 30, 0 for never; its files go with it unless they are on storage the administrator named). */
  idleExitMinutes?: number;
  /** The kinds of computer people may ask for by name. */
  profiles?: { id: string; label: string; memoryMb?: number; cpus?: number }[];
  /** Whether a chat may start a computer: `always`, `ask` (the person says yes first), `never`. */
  agentMayProvision: 'always' | 'ask' | 'never';
  maxRuntimesPerUser: number;
  readyTimeoutSec: number;
}

/** The administrator's say over git accounts, as in the Hub config's `git` section. */
export interface GitPolicy {
  /** False hides the feature: nobody can add a credential, and none is used. */
  allowUserCredentials: boolean;
  /** When not empty, the only hosts a credential may be added for and sent to. */
  allowedHosts: string[];
  /** False lets a credential be used without the person's yes in each chat. */
  requireApproval: boolean;
  /** When set, a push may only touch branches whose names start with this, such as `pengy/`. */
  pushBranchPrefix?: string;
  /** The company's git servers, with the OAuth apps registered on them, and whether people may add their own. */
  servers: GitServersConfig;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }

  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${label}`);
  }

  return value;
}

const SIZE_UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

/** A size as a number of bytes, or as text such as `500 MB` or `2gb` (1 KB is 1024 bytes). Left out, there is no limit. */
export function parseSize(value: unknown, label: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }

  const match = typeof value === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb)?\s*$/i.exec(value) : null;
  if (!match || Number(match[1]) <= 0) {
    throw new Error(`Invalid ${label}: write a size such as 500MB or 20GB`);
  }

  return Math.floor(Number(match[1]) * SIZE_UNITS[(match[2] ?? 'b').toLowerCase()]);
}

function parseStorage(value: unknown): StorageLimits {
  const storage = value === undefined ? {} : record(value, 'storage');

  return { quotaBytes: parseSize(storage.quota, 'storage.quota'), maxUploadBytes: parseSize(storage.maxUpload, 'storage.maxUpload') };
}

function parseGit(value: unknown): GitPolicy {
  const git = value === undefined ? {} : record(value, 'git');
  const flag = (name: string, fallback: boolean) => {
    const raw = git[name];
    if (raw === undefined) {
      return fallback;
    }

    if (typeof raw !== 'boolean') {
      throw new Error(`Invalid git.${name}`);
    }

    return raw;
  };

  const pushBranchPrefix = git.pushBranchPrefix;
  if (pushBranchPrefix !== undefined && (typeof pushBranchPrefix !== 'string' || !/^[A-Za-z0-9._-]+\/$/.test(pushBranchPrefix))) {
    throw new Error('Invalid git.pushBranchPrefix: a branch name ending in a slash, such as pengy/');
  }

  const hosts = git.allowedHosts ?? [];
  if (!Array.isArray(hosts) || hosts.some((host) => typeof host !== 'string' || !host.trim())) {
    throw new Error('Invalid git.allowedHosts');
  }

  return {
    allowUserCredentials: flag('allowUserCredentials', true),
    allowedHosts: (hosts as string[]).map((host) => host.trim().toLowerCase()),
    requireApproval: flag('requireApproval', true),
    ...(pushBranchPrefix ? { pushBranchPrefix } : {}),
    servers: parseGitServersConfig(git)
  };
}

function parseProfiles(value: unknown): ComputeStartConfig['profiles'] {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error('Invalid compute.profiles');
  }

  return value.map((entry, i) => {
    const profile = record(entry, `compute.profiles[${i}]`);
    const size = (name: string) => {
      const raw = profile[name];
      if (raw !== undefined && (typeof raw !== 'number' || !(raw > 0))) {
        throw new Error(`Invalid compute.profiles[${i}].${name}`);
      }

      return raw as number | undefined;
    };

    if (typeof profile.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(profile.id) || typeof profile.label !== 'string' || !profile.label.trim()) {
      throw new Error(`Invalid compute.profiles[${i}]: give an id of lowercase letters, digits and dashes, and a label.`);
    }

    return { id: profile.id, label: profile.label.trim(), memoryMb: size('memoryMb'), cpus: size('cpus') };
  });
}

function parsePullPolicy(raw: string | undefined): ComputeStartConfig['imagePullPolicy'] {
  if (raw !== undefined && raw !== 'Always' && raw !== 'IfNotPresent' && raw !== 'Never') {
    throw new Error('Invalid compute.imagePullPolicy');
  }

  return raw;
}

function rejectRemovedComputeKeys(compute: Record<string, unknown>): void {
  for (const removed of ['persistWorkspace', 'volumeSize', 'storageClass']) {
    if (compute[removed] !== undefined) {
      throw new Error(
        `compute.${removed} is gone: a started computer's files are scratch space that goes with it. Keep work in git or blob storage, or give the computer storage with compute.backing.workspace.`
      );
    }
  }
}

function parseCompute(value: unknown): ComputeStartConfig {
  const compute = value === undefined ? {} : record(value, 'compute');
  rejectRemovedComputeKeys(compute);

  const provisioner = compute.provisioner ?? 'none';
  if (provisioner !== 'none' && provisioner !== 'process' && provisioner !== 'docker' && provisioner !== 'kubernetes' && provisioner !== 'module') {
    throw new Error('Invalid compute.provisioner: use none, process, docker, kubernetes or module.');
  }

  const moduleSpecifier = compute.module;
  if (provisioner === 'module' && (typeof moduleSpecifier !== 'string' || !moduleSpecifier.trim())) {
    throw new Error('Invalid compute.module: set a module name or path when compute.provisioner is module.');
  }

  if (moduleSpecifier !== undefined && (typeof moduleSpecifier !== 'string' || !moduleSpecifier.trim())) {
    throw new Error('Invalid compute.module');
  }

  const policy = compute.agentMayProvision ?? 'ask';
  if (policy !== 'always' && policy !== 'ask' && policy !== 'never') {
    throw new Error('Invalid compute.agentMayProvision: use always, ask or never.');
  }

  const count = (name: string, fallback: number) => {
    const raw = compute[name];
    if (raw === undefined) {
      return fallback;
    }

    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
      throw new Error(`Invalid compute.${name}`);
    }

    return raw;
  };

  const text = (name: string) => {
    const raw = compute[name];
    if (raw !== undefined && (typeof raw !== 'string' || !raw.trim())) {
      throw new Error(`Invalid compute.${name}`);
    }

    return raw as string | undefined;
  };

  const strings = (name: string) => {
    const raw = compute[name];
    if (raw !== undefined && (!Array.isArray(raw) || raw.some((entry) => typeof entry !== 'string'))) {
      throw new Error(`Invalid compute.${name}`);
    }

    return raw as string[] | undefined;
  };

  const labels = (name: string) => {
    const raw = compute[name];
    if (raw !== undefined && (!raw || typeof raw !== 'object' || Object.values(raw).some((entry) => typeof entry !== 'string'))) {
      throw new Error(`Invalid compute.${name}`);
    }

    return raw as Record<string, string> | undefined;
  };

  const podNamePrefix = text('podNamePrefix') ?? DEFAULT_POD_NAME_PREFIX;
  if (!isValidPodNamePrefix(podNamePrefix)) {
    throw new Error('Invalid compute.podNamePrefix: use 1 to 23 lowercase letters, digits or hyphens, starting with a letter or digit.');
  }

  return {
    provisioner,
    ...(moduleSpecifier !== undefined ? { module: moduleSpecifier.trim() } : {}),
    ...(compute.options !== undefined ? { options: compute.options } : {}),
    agentMayProvision: policy,
    maxRuntimesPerUser: count('maxRuntimesPerUser', 3),
    readyTimeoutSec: count('readyTimeoutSec', 60),
    image: text('image'),
    hubUrl: text('hubUrl'),
    network: text('network'),
    networkRange: text('networkRange'),
    socketPath: text('socketPath'),
    dockerUrl: text('dockerUrl'),
    namespace: text('namespace'),
    podNamePrefix,
    nodeSelector: labels('nodeSelector'),
    runtimeClassName: text('runtimeClassName'),
    imagePullSecrets: strings('imagePullSecrets'),
    imagePullPolicy: parsePullPolicy(text('imagePullPolicy')),
    workspaceRoot: text('workspaceRoot'),
    backing: parseBacking(compute.backing),
    homeLocation: text('homeLocation'),
    minUid: compute.minUid === undefined ? undefined : count('minUid', 1000),
    idleExitMinutes: compute.idleExitMinutes === 0 ? 0 : count('idleExitMinutes', 30),
    profiles: parseProfiles(compute.profiles)
  };
}

function seconds(value: unknown, label: string, fallback: number | undefined): number | undefined {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 60 || value > 31 * 86400) {
    throw new Error(`Invalid ${label}`);
  }

  return value;
}

/** Replaces each `{ env: NAME }` with that environment variable, so secrets stay out of the file. A missing variable is an error. */
export function resolveEnvironmentReferences(value: unknown, environment: NodeJS.ProcessEnv = process.env): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => resolveEnvironmentReferences(item, environment));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0][0] === 'env' && typeof entries[0][1] === 'string') {
      const found = environment[entries[0][1]];
      if (found === undefined) {
        throw new Error(`Environment variable ${entries[0][1]} is not set`);
      }

      return found;
    }

    return Object.fromEntries(entries.map(([key, item]) => [key, resolveEnvironmentReferences(item, environment)]));
  }

  return value;
}

/** Parses the Hub configuration. Throws with a message that is safe to show. */
export function parseHubConfig(source: string, configDir: string): HubConfig {
  let parsed: unknown;
  try {
    parsed = parse(source, { uniqueKeys: true });
  } catch {
    throw new Error('Invalid Hub configuration YAML');
  }

  const document = record(parsed, 'Hub configuration');
  if (document.version !== 1) {
    throw new Error('Invalid Hub configuration version');
  }

  const modules = document.modules === undefined ? {} : record(document.modules, 'modules');
  if (modules.allow !== undefined && (!Array.isArray(modules.allow) || modules.allow.some((entry) => typeof entry !== 'string' || !entry.trim()))) {
    throw new Error('Invalid modules.allow');
  }

  const definitions = document.authenticators === undefined ? {} : record(document.authenticators, 'authenticators');
  const authenticators = Object.entries(definitions).map(([id, raw]): AuthenticatorConfig => {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
      throw new Error(`Invalid authenticator ID ${id}`);
    }

    const definition = record(raw, `authenticator ${id}`);

    return {
      id,
      module: text(definition.module, `module of authenticator ${id}`),
      displayName: definition.displayName === undefined ? id : text(definition.displayName, `displayName of authenticator ${id}`),
      options: definition.options ?? {},
      attributes: parseAttributeSpecs(definition.attributes),
      refreshAfterSeconds: seconds(definition.refreshAfterSeconds, 'refreshAfterSeconds', 3600) as number,
      maxClaimAgeSeconds: seconds(definition.maxClaimAgeSeconds, 'maxClaimAgeSeconds', undefined)
    };
  });

  const roles = document.roles === undefined ? {} : record(document.roles, 'roles');
  const admin = roles.admin === undefined ? {} : record(roles.admin, 'roles.admin');
  const adminGroups = admin.groups ?? [];
  if (!Array.isArray(adminGroups) || adminGroups.some((group) => typeof group !== 'string')) {
    throw new Error('Invalid roles.admin.groups');
  }

  let publicUrl: string | undefined;
  if (document.publicUrl !== undefined) {
    publicUrl = new URL(text(document.publicUrl, 'publicUrl')).origin;
  }

  return {
    configDir,
    publicUrl,
    modulesDir: document.modulesDir === undefined ? undefined : resolve(configDir, text(document.modulesDir, 'modulesDir')),
    allow: modules.allow as string[] | undefined,
    authenticators,
    adminGroups: adminGroups as string[],
    storage: parseStorage(document.storage),
    git: parseGit(document.git),
    compute: parseCompute(document.compute),
    locations: parseLocations(document.locations)
  };
}

export async function loadHubConfig(file: string): Promise<HubConfig> {
  return parseHubConfig(await readFile(file, 'utf8'), dirname(resolve(file)));
}
