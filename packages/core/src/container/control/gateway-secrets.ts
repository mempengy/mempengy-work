// The secrets the gateway adds, read for each request: model providers (keys, sign-ins, lent and managed models), connectors,
// features' keys and git host accounts.
import { isRecord } from '@mempengy/shared/guards';
import type { ModelProvider } from '../../agent/providers/types';
import type { MainFeature } from '../../contrib-host/types';
import type { UsageCall } from '../../data/types';
import { readJson, type TextFiles } from '../../json-file';
import type { Cipher, Settings } from '../../settings';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import type { GatewayRequest, GatewaySecret, SecretSource } from './gateway';
import { lentSecret, ProviderSecrets, type ProviderKey } from './provider-secrets';
import { ContainerRefusal } from './refusal';
import type { Renewals } from './renewals';
import type { StoredSecrets } from './stored-secrets';
import { openSettings, originOf } from './user-settings';

/** A model the operator provides: its address and headers, and whether this person may use it, asked for each request. */
export interface ManagedSecret {
  origins: readonly string[];
  headers: Record<string, string>;
}

export interface GatewaySecretParts {
  documents: UserDocuments;
  stored: StoredSecrets;
  renewals: Renewals;
  cipher: Cipher;
  /** The features of this server, some of which keep keys a container's requests use or contribute providers. */
  features: readonly MainFeature[];
  /** For the sign-ins' own requests. */
  signInFetch: typeof fetch;
  /** Records the tokens of a call, run for its owner. */
  recordUsage: (ownerId: string, call: UsageCall) => Promise<void>;
  /** Whether a chat is the owner's: usage is filed under it only then. */
  ownsChat: (ownerId: string, chatId: string) => Promise<boolean>;
  /** A key a Desktop lent for the turn a chat is running, held by this server. */
  lentKey?: (ownerId: string, chatId: string, providerId: string) => ProviderKey | undefined;
  /** The managed provider of that name, if there is one. Throws `ContainerRefusal` when the person may not use it. */
  managed?: (ownerId: string, providerId: string, target: URL) => Promise<ManagedSecret | undefined>;
}

class GatewaySecrets {
  private readonly providers: ProviderSecrets;

  constructor(private readonly parts: GatewaySecretParts) {
    const { stored, renewals, features, signInFetch } = parts;
    this.providers = new ProviderSecrets({ stored, renewals, signInFetch, providers: contributedProviders(features) });
  }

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
      case 'git-account':
        return this.featureSecret(request, files, settings);
      default:
        throw new ContainerRefusal('not_allowed', 'There is no such kind of secret.');
    }
  }

  /** A feature says itself which of its secrets goes where. */
  private featureSecret({ kind, id, target }: GatewayRequest, files: TextFiles, settings: Settings): GatewaySecret | undefined {
    for (const { manifest, gatewaySecrets } of this.parts.features) {
      if (gatewaySecrets?.kind !== kind) {
        continue;
      }

      const secrets = settings.featureSecrets(manifest.id);
      const found = gatewaySecrets.find({ id, target }, { secret: (name) => secrets.get(name), file: (name) => files.read(`${DOCUMENTS_DIR}/${name}`) });
      if (found) {
        return { origins: found.origins, apply: (headers) => void Object.assign(headers, found.headers) };
      }
    }

    return undefined;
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
      const secret = lentSecret(id, lent);

      return secret && { ...secret, record };
    }

    const operators = await this.parts.managed?.(ownerId, id, target);
    if (operators) {
      return { origins: operators.origins, apply: (headers) => void Object.assign(headers, operators.headers), record };
    }

    const found = await this.providers.storedSecret(request, settings);

    return found && withRecord(found, record);
  }

  private usageRecord({ identity, chatId, id }: GatewayRequest): GatewaySecret['record'] {
    return async (counts, model) => {
      const threadId = chatId && (await this.parts.ownsChat(identity.ownerId, chatId)) ? chatId : null;
      await this.parts.recordUsage(identity.ownerId, { threadId, provider: id, model, ...counts });
    };
  }
}

/** The secret, and its renewals, recording to the same place. */
function withRecord(secret: GatewaySecret, record: GatewaySecret['record']): GatewaySecret {
  const { renew } = secret;

  return {
    ...secret,
    record,
    renew:
      renew &&
      (async (refusal) => {
        const next = await renew(refusal);

        return next && withRecord(next, record);
      })
  };
}

const contributedProviders = (features: readonly MainFeature[]): ModelProvider[] => features.flatMap((feature) => feature.providers?.() ?? []);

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
        headers.authorization = `Bearer ${token}`;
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
