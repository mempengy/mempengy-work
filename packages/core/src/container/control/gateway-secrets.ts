// The secrets the gateway adds, read from the user's documents at each request: model providers (keys, sign-ins, lent and managed
// models), connectors, features' keys and git host accounts.
import type { OutgoingHttpHeaders } from 'node:http';
import { isRecord } from '@mempengy/shared/guards';
import { LENT_PROVIDER_ORIGINS } from '../../agent/providers/lent';
import { readJson, type TextFiles } from '../../json-file';
import type { Cipher, ProviderCredential, Settings } from '../../settings';
import type { UsageCall } from '../../data/types';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import type { GatewayRequest, GatewaySecret, SecretSource } from './gateway';
import { ContainerRefusal } from './refusal';
import { openSettings, originOf, providerOrigins } from './user-settings';

/** A sign-in that runs out within this long is renewed first. */
const REFRESH_AHEAD_MS = 60_000;

export type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

/** A model the operator provides: its address and headers, and whether this person may use it, asked for each request. */
export interface ManagedSecret {
  origins: readonly string[];
  headers: Record<string, string>;
}

export interface GatewaySecretParts {
  documents: UserDocuments;
  cipher: Cipher;
  /** Records the tokens of a call, run for its owner. */
  recordUsage: (ownerId: string, call: UsageCall) => Promise<void>;
  /** Whether a chat is the owner's: usage is filed under it only then. */
  ownsChat: (ownerId: string, chatId: string) => Promise<boolean>;
  /** A key a Desktop lent for the turn a chat is running, held by this server. */
  lentKey?: (ownerId: string, chatId: string, providerId: string) => { key: string; kind: 'apiKey' | 'oauth' } | undefined;
  /** The managed provider of that name, if there is one. Throws `ContainerRefusal` when the person may not use it. */
  managed?: (ownerId: string, providerId: string, target: URL) => Promise<ManagedSecret | undefined>;
  /** Trades a refresh token for a new sign-in. */
  refresh?: (providerId: string, credential: OAuthCredential) => Promise<OAuthCredential>;
}

/** The hosts whose key opens each search service, and the header it goes in. */
const SEARCH_KEYS: Record<string, { name: string; put: (headers: OutgoingHttpHeaders, key: string) => void }> = {
  'https://api.search.brave.com': { name: 'brave', put: (headers, key) => void (headers['x-subscription-token'] = key) },
  'https://api.tavily.com': { name: 'tavily', put: (headers, key) => void (headers.authorization = `Bearer ${key}`) },
  'https://api.exa.ai': { name: 'exa', put: (headers, key) => void (headers['x-api-key'] = key) }
};

const GITHUB_ORIGINS = ['https://api.github.com', 'https://uploads.github.com'];

const bearer = (headers: OutgoingHttpHeaders, token: string) => {
  headers.authorization = `Bearer ${token}`;
};

/** How each provider wants its key. */
function putProviderKey(providerId: string, key: { key: string; kind: 'apiKey' | 'oauth' }, headers: OutgoingHttpHeaders): void {
  if (providerId === 'anthropic' && key.kind === 'apiKey') {
    headers['x-api-key'] = key.key;
  } else if (providerId === 'google' && key.kind === 'apiKey') {
    headers['x-goog-api-key'] = key.key;
  } else {
    bearer(headers, key.key);
  }
}

class GatewaySecrets {
  /** The sign-ins being renewed, so that several requests at a time renew one once. */
  private readonly renewals = new Map<string, Promise<OAuthCredential>>();

  constructor(private readonly parts: GatewaySecretParts) {}

  async secretOf(request: GatewayRequest): Promise<GatewaySecret | undefined> {
    const { documents, cipher } = this.parts;
    const files = await documents.read(request.identity.ownerId);
    const settings = openSettings(files, cipher);
    switch (request.kind) {
      case 'provider':
        return this.providerSecret(request, settings);
      case 'connector':
        return connectorSecret(files, cipher, request.id);
      case 'feature':
        return request.id === 'search' ? searchSecret(settings, request.target) : undefined;
      case 'git-account':
        return gitAccountSecret(files, settings, request.id);
      default:
        throw new ContainerRefusal('not_allowed', 'There is no such kind of secret.');
    }
  }

  private async providerSecret(request: GatewayRequest, settings: Settings): Promise<GatewaySecret | undefined> {
    const {
      identity: { ownerId },
      id,
      chatId,
      target
    } = request;
    const record = this.usageRecord(request);
    const lent = chatId && (await this.parts.ownsChat(ownerId, chatId)) ? this.parts.lentKey?.(ownerId, chatId, id) : undefined;
    if (lent) {
      // A lent key goes to its provider's own host and nowhere the person configured.
      const origin = LENT_PROVIDER_ORIGINS[id];

      return origin ? { origins: [origin], apply: (headers) => putProviderKey(id, lent, headers), record } : undefined;
    }

    const operators = await this.parts.managed?.(ownerId, id, target);
    if (operators) {
      return { origins: operators.origins, apply: (headers) => void Object.assign(headers, operators.headers), record };
    }

    const origins = providerOrigins(settings, id);
    const credential = await this.freshCredential(ownerId, id, settings.getCredential(id));
    if (!credential) {
      // Ollama and a custom provider on the person's network may take no key at all.
      return id === 'ollama' || settings.customProvider(id) ? { origins, apply: () => undefined, record } : undefined;
    }

    const key = credential.kind === 'oauth' ? { key: credential.accessToken, kind: 'oauth' as const } : { key: credential.apiKey, kind: 'apiKey' as const };

    return { origins, apply: (headers) => putProviderKey(id, key, headers), record };
  }

  private usageRecord({ identity, chatId, id }: GatewayRequest): GatewaySecret['record'] {
    return async (counts, model) => {
      const threadId = chatId && (await this.parts.ownsChat(identity.ownerId, chatId)) ? chatId : null;
      await this.parts.recordUsage(identity.ownerId, { threadId, provider: id, model, ...counts });
    };
  }

  /** The sign-in, renewed first when it is about to run out. */
  private async freshCredential(ownerId: string, providerId: string, credential: ProviderCredential | undefined) {
    const isRunningOut = credential?.kind === 'oauth' && (credential.expiresAt ?? Infinity) - Date.now() < REFRESH_AHEAD_MS;
    if (credential?.kind !== 'oauth' || !isRunningOut || !credential.refreshToken || !this.parts.refresh) {
      return credential;
    }

    const key = `${ownerId}\n${providerId}`;
    let renewal = this.renewals.get(key);
    if (!renewal) {
      renewal = this.renew(ownerId, providerId, credential).finally(() => this.renewals.delete(key));
      this.renewals.set(key, renewal);
    }

    return renewal;
  }

  /** The network is asked while nothing is locked. Read again first: it may just have been renewed. */
  private async renew(ownerId: string, providerId: string, credential: OAuthCredential): Promise<OAuthCredential> {
    const { documents, cipher, refresh } = this.parts;
    const current = openSettings(await documents.read(ownerId), cipher).getCredential(providerId);
    if (current?.kind !== 'oauth' || current.accessToken !== credential.accessToken) {
      return current as OAuthCredential;
    }

    const renewed = await refresh!(providerId, current);
    await documents.update(ownerId, (files) => void openSettings(files, cipher).setCredential(providerId, renewed));

    return renewed;
  }
}

export function createSecretSource(parts: GatewaySecretParts): SecretSource {
  const secrets = new GatewaySecrets(parts);

  return (request) => secrets.secretOf(request);
}

/** A connector's address and what it is signed in with. */
function connectorSecret(files: TextFiles, cipher: Cipher, name: string): GatewaySecret | undefined {
  const document = readJson<{ mcpServers?: Record<string, unknown> }>(`${DOCUMENTS_DIR}/mcp.json`, {}, files.read);
  const server = document.mcpServers && Object.hasOwn(document.mcpServers, name) ? document.mcpServers[name] : undefined;
  const origin = isRecord(server) && typeof server.url === 'string' ? originOf(server.url) : undefined;
  if (!isRecord(server) || !origin) {
    return undefined;
  }

  return {
    origins: [origin],
    apply: (headers) => {
      for (const [header, value] of Object.entries(isRecord(server.headers) ? server.headers : {})) {
        if (typeof value === 'string') {
          headers[header.toLowerCase()] = value;
        }
      }

      const token = connectorToken(files, cipher, name);
      if (token) {
        bearer(headers, token);
      }
    }
  };
}

/** The access token a connector was signed in with, from the encrypted record of the sign-ins. */
function connectorToken(files: TextFiles, cipher: Cipher, name: string): string | undefined {
  const sealed = files.read(`${DOCUMENTS_DIR}/mcp-oauth.json`);
  if (!sealed) {
    return undefined;
  }

  try {
    const records = JSON.parse(cipher.decrypt(sealed)) as Record<string, { tokens?: { access_token?: unknown } }>;
    const token = Object.hasOwn(records, name) ? records[name].tokens?.access_token : undefined;

    return typeof token === 'string' ? token : undefined;
  } catch {
    return undefined;
  }
}

function searchSecret(settings: Settings, target: URL): GatewaySecret | undefined {
  const service = SEARCH_KEYS[target.origin];
  const key = service && settings.featureSecrets('web').get(service.name);

  return key ? { origins: [target.origin], apply: (headers) => service.put(headers, key) } : undefined;
}

/** The account the person signed in to for code review, for that host's own API. */
function gitAccountSecret(files: TextFiles, settings: Settings, host: string): GatewaySecret | undefined {
  const secrets = settings.featureSecrets('code-review');
  const tokenOf = (name: string): string | undefined => {
    try {
      const credential = JSON.parse(secrets.get(name) ?? '') as { accessToken?: unknown };

      return typeof credential.accessToken === 'string' ? credential.accessToken : undefined;
    } catch {
      return undefined;
    }
  };

  if (host === 'github.com') {
    const token = tokenOf('github:oauth');

    return token ? { origins: GITHUB_ORIGINS, apply: (headers) => bearer(headers, token) } : undefined;
  }

  const { gitlabServers = [{ id: 'gitlab.com', baseUrl: 'https://gitlab.com' }] } = readJson<{ gitlabServers?: { id: string; baseUrl: string }[] }>(
    `${DOCUMENTS_DIR}/code-review.json`,
    {},
    files.read
  );
  for (const server of gitlabServers) {
    const origin = originOf(server.baseUrl);
    const token = origin && new URL(origin).host === host ? tokenOf(`gitlab:${server.id}:oauth`) : undefined;
    if (origin && token) {
      return { origins: [origin], apply: (headers) => bearer(headers, token) };
    }
  }

  return undefined;
}
