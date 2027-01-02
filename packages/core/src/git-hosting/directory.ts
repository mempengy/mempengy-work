// Every git server a person can use: the providers' public ones, the administrator's, and the self-hosted ones the person added. One host
// is one server. The administrator's entry for a public host takes its place, which is how an OAuth app is registered for github.com.
import { randomUUID } from 'node:crypto';
import { isSafeAuthUrl } from '../agent/providers/auth/device-code';
import type { AppDb } from '../domains';
import { runUnscoped } from '../ownership';
import { hostOf, normalizeBaseUrl, pathUnder } from '@mempengy/shared/git-hosting/urls';
import type { GitServerDraft } from '@mempengy/shared/git-hosting/types';
import type { GitServersConfig } from './admin-config';
import type { GitProvider, GitServer } from './contract';

/** A server with its provider, and what is wrong with the administrator's entry for it, if anything. */
export interface ResolvedServer {
  server: GitServer;
  provider: GitProvider;
  problem?: string;
}

export interface GitServerDirectoryOptions {
  providers: readonly GitProvider[];
  admin: GitServersConfig;
  /** Whether sign-ins run on a Hub, which can keep an OAuth client secret. */
  canKeepClientSecrets: boolean;
  /** A Hub stops on a wrong entry; the desktop app shows it in settings and goes on. */
  isStrict: boolean;
}

/** The canonical location key for a server: host plus lowercase base path, so two servers on one host under different subpaths coexist. */
function locationKey(baseUrl: string, fallbackHost: string): string {
  try {
    const parsed = new URL(baseUrl);
    const basePath = parsed.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();

    return `${parsed.hostname.toLowerCase()}/${basePath}`;
  } catch {
    return `${fallbackHost.toLowerCase()}/`;
  }
}

function basePathLength(baseUrl: string): number {
  try {
    return new URL(baseUrl).pathname.replace(/^\/+|\/+$/g, '').length;
  } catch {
    return 0;
  }
}

export class GitServerDirectory {
  private readonly providers = new Map<string, GitProvider>();
  private readonly fixed: ResolvedServer[] = [];
  /** Maps a replaced public server's id to the admin server id at the same location, so existing accounts stay reachable. */
  private readonly replacedPublicIds = new Map<string, string>();

  constructor(
    private readonly db: AppDb,
    private readonly options: GitServerDirectoryOptions
  ) {
    for (const provider of options.providers) {
      if (this.providers.has(provider.id)) {
        throw new Error(`Two features bring the git provider "${provider.id}".`);
      }

      this.providers.set(provider.id, provider);
    }

    const admin = options.admin.servers.map((entry) => this.adminServer(entry));
    const adminByLocation = new Map(admin.map((resolved) => [locationKey(resolved.server.baseUrl, resolved.server.host), resolved.server.id]));
    const publicServers = options.providers.flatMap((provider) =>
      provider.publicServers.map((entry): ResolvedServer => {
        const baseUrl = normalizeBaseUrl(entry.baseUrl);

        return { provider, server: { id: entry.id, providerId: provider.id, baseUrl, host: hostOf(baseUrl), label: entry.label, origin: 'public' } };
      })
    );
    const keptPublic: ResolvedServer[] = [];
    for (const resolved of publicServers) {
      const replacement = adminByLocation.get(locationKey(resolved.server.baseUrl, resolved.server.host));
      if (replacement) {
        if (replacement !== resolved.server.id) {
          this.replacedPublicIds.set(resolved.server.id, replacement);
        }
      } else {
        keptPublic.push(resolved);
      }
    }

    this.fixed = [...admin, ...keptPublic];
  }

  provider(id: string): GitProvider | undefined {
    return this.providers.get(id);
  }

  allProviders(): GitProvider[] {
    return [...this.providers.values()];
  }

  get allowsUserServers(): boolean {
    return this.options.admin.allowUserServers && this.allProviders().some((provider) => provider.canSelfHost);
  }

  /** Whether OAuth can be offered on a server at all: a provider that has it, and a client that can be used here. */
  canOfferOAuth(resolved: ResolvedServer): boolean {
    const oauth = resolved.provider.auth.oauth;
    if (!oauth || resolved.problem || !resolved.provider.auth.methods.includes('oauth')) {
      return false;
    }

    if (oauth.clientType === 'confidential') {
      return this.options.canKeepClientSecrets && !!resolved.server.oauthClient?.clientSecret;
    }

    return !!resolved.server.oauthClient?.clientId || !!oauth.builtInClientId?.(resolved.server) || !!oauth.endpoints(resolved.server).register;
  }

  async list(ownerId: string): Promise<ResolvedServer[]> {
    const fixedLocations = new Set(this.fixed.map((resolved) => locationKey(resolved.server.baseUrl, resolved.server.host)));
    const rows = await runUnscoped(() => this.db.selectFrom('git_servers').selectAll().where('owner_id', '=', ownerId).orderBy('created_at').execute());
    const own = rows.flatMap((row): ResolvedServer[] => {
      const provider = this.providers.get(row.provider_id);
      if (!provider || fixedLocations.has(locationKey(row.base_url, row.host)) || !this.options.admin.allowUserServers) {
        return [];
      }

      return [
        {
          provider,
          server: {
            id: row.id,
            providerId: row.provider_id,
            baseUrl: row.base_url,
            host: row.host,
            label: row.label,
            origin: 'user',
            ...(row.client_id ? { oauthClient: { clientId: row.client_id } } : {})
          }
        }
      ];
    });

    return [...this.fixed, ...own];
  }

  /** Resolves a stored server id, following any admin replacement of a public server so existing accounts stay attached. */
  canonicalId(serverId: string): string {
    return this.replacedPublicIds.get(serverId) ?? serverId;
  }

  async get(ownerId: string, serverId: string): Promise<ResolvedServer | undefined> {
    const wanted = this.canonicalId(serverId);

    return (await this.list(ownerId)).find((resolved) => resolved.server.id === wanted);
  }

  async forHost(ownerId: string, host: string): Promise<ResolvedServer | undefined> {
    const wanted = host.toLowerCase();

    return (await this.list(ownerId)).find((resolved) => resolved.server.host === wanted);
  }

  /** Finds the most specific server matching `host` and `requestPath` (longest base path first), or matching one of its `apiOrigins`. */
  async forRequest(ownerId: string, host: string, requestPath: string): Promise<{ resolved: ResolvedServer; relativePath: string } | undefined> {
    const wanted = host.toLowerCase();
    const all = await this.list(ownerId);
    const onHost = all
      .filter((resolved) => !resolved.problem && resolved.server.host === wanted)
      .sort((a, b) => basePathLength(b.server.baseUrl) - basePathLength(a.server.baseUrl));
    for (const resolved of onHost) {
      const relative = pathUnder(resolved.server.baseUrl, requestPath);
      if (relative !== null) {
        return { resolved, relativePath: `/${relative}` };
      }
    }

    for (const resolved of all) {
      if (resolved.problem) {
        continue;
      }

      const matchesApi = resolved.provider.transport.apiOrigins(resolved.server).some((origin) => {
        try {
          return new URL(origin).hostname.toLowerCase() === wanted;
        } catch {
          return false;
        }
      });
      if (matchesApi) {
        return { resolved, relativePath: requestPath };
      }
    }

    return undefined;
  }

  async add(ownerId: string, draft: GitServerDraft): Promise<GitServer> {
    if (!this.options.admin.allowUserServers) {
      throw new Error('Your administrator chooses the git servers here.');
    }

    const provider = this.providers.get(draft.providerId);
    if (!provider?.canSelfHost) {
      throw new Error('That kind of server cannot be added at its own address.');
    }

    const baseUrl = normalizeBaseUrl(draft.baseUrl);
    if (!isSafeAuthUrl(baseUrl)) {
      throw new Error('A server address must use HTTPS (or localhost while developing).');
    }

    const host = hostOf(baseUrl);
    const key = locationKey(baseUrl, host);
    const existing = (await this.list(ownerId)).find((resolved) => locationKey(resolved.server.baseUrl, resolved.server.host) === key);
    if (existing) {
      throw new Error(`${baseUrl} is already a server here.`);
    }

    const row = {
      id: randomUUID(),
      owner_id: ownerId,
      provider_id: provider.id,
      base_url: baseUrl,
      host,
      label: draft.label?.trim().slice(0, 80) || host,
      client_id: draft.clientId?.trim().slice(0, 190) ?? '',
      created_at: Date.now()
    };
    await runUnscoped(() => this.db.insertInto('git_servers').values(row).execute());

    return {
      id: row.id,
      providerId: row.provider_id,
      baseUrl,
      host,
      label: row.label,
      origin: 'user',
      ...(row.client_id ? { oauthClient: { clientId: row.client_id } } : {})
    };
  }

  async remove(ownerId: string, serverId: string): Promise<boolean> {
    const result = await runUnscoped(() => this.db.deleteFrom('git_servers').where('id', '=', serverId).where('owner_id', '=', ownerId).executeTakeFirst());

    return Number(result.numDeletedRows) > 0;
  }

  /** One of the administrator's entries, checked against its provider. A wrong one stops a Hub, and is shown as broken on the desktop. */
  private adminServer(entry: GitServersConfig['servers'][number]): ResolvedServer {
    const provider = this.providers.get(entry.provider);
    const problems: string[] = [];
    let baseUrl = entry.baseUrl;
    try {
      baseUrl = normalizeBaseUrl(entry.baseUrl);
    } catch {
      problems.push('its baseUrl is not an address');
    }

    if (!isSafeAuthUrl(baseUrl)) {
      problems.push('its baseUrl must use HTTPS');
    }

    if (!provider) {
      problems.push(`no feature brings the provider "${entry.provider}"`);
    }

    const oauth = provider?.auth.oauth;
    if (entry.oauth && !oauth) {
      problems.push(`${entry.provider} has no OAuth sign-in`);
    }

    if (oauth?.clientType === 'confidential' && entry.oauth && !entry.oauth.clientSecret) {
      problems.push(`${entry.provider} apps need oauth.clientSecret`);
    }

    const problem = problems.length ? `The git server "${entry.id}" is misconfigured: ${problems.join('; ')}.` : undefined;
    if (problem && this.options.isStrict) {
      throw new Error(problem);
    }

    const server: GitServer = {
      id: entry.id,
      providerId: entry.provider,
      baseUrl,
      host: hostOf(baseUrl),
      label: entry.label ?? hostOf(baseUrl),
      origin: 'admin',
      ...(entry.oauth ? { oauthClient: entry.oauth } : {})
    };

    return { server, provider: provider ?? UNKNOWN_PROVIDER, ...(problem ? { problem } : {}) };
  }
}

/** Stands in for a provider no feature brings, so a broken admin entry can still be listed with its problem. It signs nothing in. */
const UNKNOWN_PROVIDER: GitProvider = {
  id: 'unknown',
  publicServers: [],
  canSelfHost: false,
  auth: { methods: [], setupHelp: () => ({ tokenUrl: '', appRegistrationUrl: '' }) },
  transport: { cloneUsername: '', apiOrigins: () => [], isApiPath: () => false },
  remotes: { parseChangeRequestPath: () => null, repoUrl: () => '', cloneUrl: () => '' },
  identify: () => Promise.reject(new Error('This server is misconfigured.'))
};
