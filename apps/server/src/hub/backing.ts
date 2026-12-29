import { templateNames } from '@mempengy/core/provisioning/locations';

/** Where a location's files really are. Exactly one of `nfs`, `pvc` and `hostPath`. */
export interface BackingConfig {
  nfs?: { server: string; path: string };
  pvc?: string;
  hostPath?: string;
  /** A directory inside the source. */
  subPath?: string;
}

const HOST = /^[A-Za-z0-9]([A-Za-z0-9._:-]{0,251}[A-Za-z0-9])?$/;
const CLAIM = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

function absolutePath(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\u0000') || /(^|\/)\.\.(\/|$)/.test(value)) {
    throw new Error(`Invalid ${label}: an absolute path with no "..".`);
  }

  templateNames(value);

  return value;
}

function parseOne(id: string, raw: unknown): BackingConfig {
  const label = `compute.backing.${id}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid ${label}`);
  }

  const given = raw as Record<string, unknown>;
  const sources = ['nfs', 'pvc', 'hostPath'].filter((name) => given[name] !== undefined);
  if (sources.length !== 1) {
    throw new Error(`Invalid ${label}: give exactly one of nfs, pvc and hostPath.`);
  }

  const backing: BackingConfig = {};
  if (given.nfs !== undefined) {
    const nfs = given.nfs as Record<string, unknown> | null;
    if (!nfs || typeof nfs !== 'object' || typeof nfs.server !== 'string' || !HOST.test(nfs.server)) {
      throw new Error(`Invalid ${label}.nfs: give the server's name or address, and the exported path.`);
    }

    backing.nfs = { server: nfs.server, path: absolutePath(nfs.path, `${label}.nfs.path`) };
  }

  if (given.pvc !== undefined) {
    if (typeof given.pvc !== 'string' || !CLAIM.test(given.pvc)) {
      throw new Error(`Invalid ${label}.pvc: the name of an existing volume claim.`);
    }

    backing.pvc = given.pvc;
  }

  if (given.hostPath !== undefined) {
    backing.hostPath = absolutePath(given.hostPath, `${label}.hostPath`);
  }

  if (given.subPath !== undefined) {
    if (
      typeof given.subPath !== 'string' ||
      !given.subPath ||
      given.subPath.startsWith('/') ||
      given.subPath.includes('\u0000') ||
      /(^|\/)\.\.(\/|$)/.test(given.subPath)
    ) {
      throw new Error(`Invalid ${label}.subPath: a relative path with no "..".`);
    }

    templateNames(given.subPath);
    backing.subPath = given.subPath;
  }

  return backing;
}

/** Reads `compute.backing`: where each location's files really are. Throws a plain message naming the entry. */
export function parseBacking(value: unknown): Record<string, BackingConfig> | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid compute.backing');
  }

  return Object.fromEntries(Object.entries(value).map(([id, raw]) => [id, parseOne(id, raw)]));
}
