// The administrator's git servers: the `git` section of the Hub configuration, or `git.yaml` in the desktop app's config folder. An entry
// names a provider at an address and, optionally, the OAuth app registered there for this app. Only the shape is checked here: whether the
// provider exists and what its sign-in needs is checked against the providers when git hosting starts (`GitServerDirectory`).
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface AdminGitServer {
  id: string;
  provider: string;
  baseUrl: string;
  label?: string;
  oauth?: { clientId: string; clientSecret?: string; scopes?: string[] };
}

export interface GitServersConfig {
  servers: AdminGitServer[];
  /** False: people may only use the public servers and the administrator's. */
  allowUserServers: boolean;
}

export const NO_ADMIN_SERVERS: GitServersConfig = { servers: [], allowUserServers: true };

type Environment = Record<string, string | undefined>;

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }

  return value as Record<string, unknown>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${label}`);
  }

  return value.trim();
}

/** A secret written as `{ env: NAME }`, so it stays out of the file. A missing variable is an error. */
function secretOf(value: unknown, label: string, environment: Environment): string {
  if (typeof value === 'string') {
    return textOf(value, label);
  }

  const reference = recordOf(value, label);
  const name = textOf(reference.env, `${label}.env`);
  const found = environment[name];
  if (!found) {
    throw new Error(`${label} names the environment variable ${name}, which is not set`);
  }

  return found;
}

function oauthOf(value: unknown, label: string, environment: Environment): AdminGitServer['oauth'] {
  if (value === undefined) {
    return undefined;
  }

  const oauth = recordOf(value, label);
  const scopes = oauth.scopes;
  if (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== 'string' || !scope.trim()))) {
    throw new Error(`Invalid ${label}.scopes`);
  }

  return {
    clientId: textOf(oauth.clientId, `${label}.clientId`),
    ...(oauth.clientSecret !== undefined ? { clientSecret: secretOf(oauth.clientSecret, `${label}.clientSecret`, environment) } : {}),
    ...(scopes ? { scopes: (scopes as string[]).map((scope) => scope.trim()) } : {})
  };
}

/** Reads the `servers` and `allowUserServers` of a `git` section. Throws with a message that is safe to show. */
export function parseGitServersConfig(section: Record<string, unknown>, environment: Environment = process.env): GitServersConfig {
  const raw = section.servers ?? [];
  if (!Array.isArray(raw)) {
    throw new Error('Invalid git.servers');
  }

  const seen = new Set<string>();
  const servers = raw.map((entry, i): AdminGitServer => {
    const label = `git.servers[${i}]`;
    const server = recordOf(entry, label);
    const id = textOf(server.id, `${label}.id`);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) || seen.has(id)) {
      throw new Error(`Invalid ${label}.id: lower case letters, digits, dots and dashes, once each`);
    }

    seen.add(id);

    return {
      id,
      provider: textOf(server.provider, `${label}.provider`),
      baseUrl: textOf(server.baseUrl, `${label}.baseUrl`),
      ...(server.label !== undefined ? { label: textOf(server.label, `${label}.label`) } : {}),
      ...(server.oauth !== undefined ? { oauth: oauthOf(server.oauth, `${label}.oauth`, environment) } : {})
    };
  });
  const allowUserServers = section.allowUserServers ?? true;
  if (typeof allowUserServers !== 'boolean') {
    throw new Error('Invalid git.allowUserServers');
  }

  return { servers, allowUserServers };
}

/**
 * The desktop app's `git.yaml`, when there is one. It holds what a Hub keeps under `git`: `servers` and `allowUserServers`. A file that
 * cannot be read leaves the app without admin servers and says why, so a mistake in it never stops the app.
 */
export function readDesktopGitConfig(file: string, environment: Environment = process.env): { config: GitServersConfig; problem?: string } {
  if (!existsSync(file)) {
    return { config: NO_ADMIN_SERVERS };
  }

  try {
    const document = parse(readFileSync(file, 'utf8'), { uniqueKeys: true }) ?? {};
    const section = recordOf(document, 'git.yaml');

    return { config: parseGitServersConfig(recordOf(section.git ?? section, 'git'), environment) };
  } catch (error) {
    return { config: NO_ADMIN_SERVERS, problem: `${file}: ${error instanceof Error ? error.message : String(error)}` };
  }
}
