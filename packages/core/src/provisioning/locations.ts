import { posix } from 'node:path';

/** Whether a location may be written to, and how it may be delivered to a computer. */
export type LocationAccess = 'read-only' | 'read-write';
export type LocationDelivery = 'mount' | 'stage';

/**
 * A place on the server's storage that people may use in place, such as a shared dataset or their home directory. The administrator
 * lists them once for the whole Hub. Nothing here says what backs one: the provisioner's own settings do.
 */
export interface LocationConfig {
  id: string;
  name: string;
  /** Where it appears inside the computer. May hold `{identity.<attribute>}`. */
  path: string;
  access: LocationAccess;
  /** Groups (`group:name`) that may see it. Empty: everyone. */
  visibleTo: string[];
  /** In order of preference. */
  delivery: LocationDelivery[];
  /** `scoped`: only deliver it where the computer cannot reach beyond the person's own directory. */
  isolation?: 'scoped';
}

/** A location as one person gets it: the path is worked out and the person's access is decided. */
export interface MountedLocation {
  id: string;
  name: string;
  path: string;
  access: LocationAccess;
}

/** What a provisioner says about one location, in plain terms. Nothing here names a filesystem. */
export interface LocationService {
  /** Can attach it live, in place. */
  mount: boolean;
  /** Can copy it in and out of scratch space. */
  stage: boolean;
  /** The computer cannot reach beyond the person's own directory, even as root inside it. */
  scoped: boolean;
  /** Read-only is enforced below the computer, not only by convention. */
  enforcesReadOnly: boolean;
  /** In plain words for the administrator, when nothing works. */
  reason?: string;
}

/** What the sign-in said about a person, as far as starting their computer needs it. */
export interface PersonIdentity {
  groups: string[];
  attributes: Record<string, string | number>;
}

export const NO_IDENTITY: PersonIdentity = { groups: [], attributes: {} };

/** Thrown when a template needs a value the person's sign-in did not give, or one that is not safe in a path. */
export class IdentityMissing extends Error {
  constructor(
    readonly name: string,
    message: string
  ) {
    super(message);
  }
}

const PLACEHOLDER = /\{([^{}]*)\}/g;
const IDENTITY_NAME = /^identity\.([A-Za-z][A-Za-z0-9_]*)$/;

/** The values a template may use: `{identity.<attribute>}`, and `{workspaceId}` where a workspace is known. */
export interface TemplateValues {
  attributes: Record<string, string | number>;
  workspaceId?: string;
}

const isUnsafeSegment = (text: string) => text === '' || text === '.' || text === '..' || /[\\/\u0000]/.test(text) || text.includes('..');

/** The names a template uses, or throws for anything it may not use. `{projectId}` is not offered: a computer belongs to a workspace, not a project. */
export function templateNames(template: string): { identity: string[]; usesWorkspace: boolean } {
  const identity: string[] = [];
  let usesWorkspace = false;
  for (const [, inner] of template.matchAll(PLACEHOLDER)) {
    const named = IDENTITY_NAME.exec(inner ?? '');
    if (named?.[1]) {
      identity.push(named[1]);
    } else if (inner === 'workspaceId') {
      usesWorkspace = true;
    } else {
      throw new Error(`Unknown placeholder {${inner}}: use {identity.<attribute>} or {workspaceId}.`);
    }
  }

  if (template.replace(PLACEHOLDER, '').match(/[{}]/)) {
    throw new Error(`Unbalanced braces in "${template}".`);
  }

  return { identity, usesWorkspace };
}

/** Whether a template names the person, so what it gives is theirs alone. */
export const isPerPerson = (template: string): boolean => templateNames(template).identity.length > 0;

/**
 * Fills a template with the person's values. Each value is one safe path segment: a value with a slash, `..` or a NUL byte is refused,
 * so a crafted claim cannot reach another directory. A name the sign-in did not give is an error that says which.
 */
export function renderTemplate(template: string, { attributes, workspaceId }: TemplateValues): string {
  return template.replace(PLACEHOLDER, (_, inner: string) => {
    const key = IDENTITY_NAME.exec(inner)?.[1];
    const name = key ?? inner;
    let value: string | number | undefined;
    if (key) {
      value = attributes[key];
    } else if (inner === 'workspaceId') {
      value = workspaceId || 'default';
    }

    if (value === undefined || value === '') {
      throw new IdentityMissing(name, `Your account has no ${name}. Ask your administrator.`);
    }

    const text = String(value);
    if (isUnsafeSegment(text)) {
      throw new IdentityMissing(name, `Your account's ${name} cannot be used in a path. Ask your administrator.`);
    }

    return text;
  });
}

/** Whether `path` is `parent` or inside it. Both are absolute posix paths. */
export function isInside(path: string, parent: string): boolean {
  const child = posix.normalize(path).replace(/\/+$/, '') || '/';
  const base = posix.normalize(parent).replace(/\/+$/, '') || '/';

  return child === base || base === '/' || child.startsWith(`${base}/`);
}

/** Segments of a path with each placeholder segment standing for anything. */
const patternOf = (path: string) =>
  posix
    .normalize(path)
    .split('/')
    .filter(Boolean)
    .map((segment) => (segment.includes('{') ? '*' : segment));

/** Whether two paths, which may hold placeholders, could name the same directory or one inside the other. */
export function overlaps(first: string, second: string): boolean {
  const firstSegments = patternOf(first);
  const secondSegments = patternOf(second);
  const shared = Math.min(firstSegments.length, secondSegments.length);

  return firstSegments.slice(0, shared).every((segment, i) => segment === '*' || secondSegments[i] === '*' || segment === secondSegments[i]);
}

const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const fail = (label: string, field: string, hint: string) => new Error(`Invalid ${label}.${field}${hint ? `: ${hint}` : ''}`);

function parsePath(given: Record<string, unknown>, label: string): string {
  const path = given['path'];
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\u0000') || /(^|\/)\.\.(\/|$)/.test(path)) {
    throw fail(label, 'path', 'an absolute path with no "..".');
  }

  if (templateNames(path).usesWorkspace) {
    throw fail(label, 'path', 'a location is the same in every workspace, so it cannot use {workspaceId}.');
  }

  return path.replace(/\/+$/, '') || '/';
}

function parseChoice<Choice extends string>(given: Record<string, unknown>, label: string, field: string, allowed: readonly Choice[]): Choice {
  const value = given[field] ?? allowed[0];
  if (!allowed.includes(value as Choice)) {
    throw fail(label, field, `use ${allowed.join(' or ')}.`);
  }

  return value as Choice;
}

function parseGroups(given: Record<string, unknown>, label: string): string[] {
  const value = given['visibleTo'] ?? [];
  if (!Array.isArray(value) || !value.every((group) => typeof group === 'string' && group.startsWith('group:') && group.length > 6)) {
    throw fail(label, 'visibleTo', 'a list of group:<name>.');
  }

  return value as string[];
}

function parseDelivery(given: Record<string, unknown>, label: string): LocationDelivery[] {
  const value = given['delivery'] ?? ['mount'];
  if (!Array.isArray(value) || value.length === 0 || !value.every((how) => how === 'mount' || how === 'stage')) {
    throw fail(label, 'delivery', 'a list of mount and stage.');
  }

  return value as LocationDelivery[];
}

function parseLocation(entry: unknown, i: number): LocationConfig {
  const label = `locations[${i}]`;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid ${label}`);
  }

  const given = entry as Record<string, unknown>;
  if (typeof given['id'] !== 'string' || !ID.test(given['id'])) {
    throw fail(label, 'id', 'lowercase letters, digits, dashes and underscores.');
  }

  if (typeof given['name'] !== 'string' || !given['name'].trim()) {
    throw fail(label, 'name', '');
  }

  if (given['isolation'] !== undefined && given['isolation'] !== 'scoped') {
    throw fail(label, 'isolation', 'use scoped, or leave it out.');
  }

  return {
    id: given['id'],
    name: given['name'].trim(),
    path: parsePath(given, label),
    access: parseChoice(given, label, 'access', ['read-only', 'read-write'] as const),
    visibleTo: parseGroups(given, label),
    delivery: parseDelivery(given, label),
    ...(given['isolation'] === 'scoped' ? { isolation: 'scoped' as const } : {})
  };
}

/** Reads the Hub config's `locations` list. Throws a plain message for anything wrong, naming the entry. */
export function parseLocations(value: unknown): LocationConfig[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new Error('Invalid locations: give a list.');
  }

  return value.map(parseLocation);
}

/** Checks the list as a whole, before anything starts: no repeats, no overlap, and no template naming a value no sign-in provides. */
export function checkLocations(locations: LocationConfig[], knownAttributes: ReadonlySet<string>): void {
  const seen = new Set<string>();
  for (const location of locations) {
    if (seen.has(location.id)) {
      throw new Error(`Location ${location.id} is listed twice.`);
    }

    seen.add(location.id);
    for (const name of templateNames(location.path).identity) {
      if (!knownAttributes.has(name)) {
        throw new Error(`Location ${location.id} uses {identity.${name}}, but no authenticator has an attribute of that name.`);
      }
    }
  }

  for (const [i, first] of locations.entries()) {
    for (const second of locations.slice(i + 1)) {
      if (overlaps(first.path, second.path)) {
        throw new Error(`Locations ${first.id} and ${second.id} overlap (${first.path} and ${second.path}).`);
      }
    }
  }
}

/** The locations a person may see, by their groups. */
export function visibleLocations(locations: LocationConfig[], groups: readonly string[]): LocationConfig[] {
  return locations.filter((location) => location.visibleTo.length === 0 || location.visibleTo.some((entry) => groups.includes(entry.slice('group:'.length))));
}

/** The locations as one person gets them: only those they may see, with their paths worked out. */
export function mountedFor(locations: LocationConfig[], identity: PersonIdentity): MountedLocation[] {
  return visibleLocations(locations, identity.groups).map(({ id, name, path, access }) => ({
    id,
    name,
    path: renderTemplate(path, { attributes: identity.attributes }),
    access
  }));
}
