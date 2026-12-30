// The secrets the gateway adds, read for each request: model providers (keys, sign-ins, lent and managed models), connectors,
// features' keys and git host accounts.
import { lentProviderOf } from '@mempengy/shared/model-lend';
import type { ModelProvider } from '../../agent/providers/types';
import type { MainFeature } from '../../contrib-host/types';
import type { UsageCall } from '../../data/types';
import type { GitCredentials } from '../../git-credentials';
import type { Cipher, Settings } from '../../settings';
import type { AccessTokens } from './access-tokens';
import { ConnectorSecrets } from './connector-secrets';
import { readDocumentText, type Rows, type UserDocuments } from './documents';
import type { GatewayRequest, GatewaySecret, SecretSource } from './gateway';
import { managedSecret, type ManagedRules } from './managed-secrets';
import { lentSecret, ProviderSecrets, type ProviderKey } from './provider-secrets';
import { ContainerRefusal } from './refusal';
import type { Renewals } from './renewals';
import type { StoredSecrets } from './stored-secrets';
import type { TokenAccess } from './token-access';
import { openSettingsFromRows } from './user-settings';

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
  tokens: Pick<AccessTokens, 'openLentKey'>;
  access: Pick<TokenAccess, 'chatServed'>;
  /** The provider of that ID that the operator configured, if there is one. */
  managed?: (providerId: string) => ManagedRules | undefined;
  /** Unified git credentials store for `git-account` gateway requests (with automatic OAuth refresh). */
  gitCredentials?: Pick<GitCredentials, 'find' | 'use' | 'markNeedsSignIn'>;
}

class GatewaySecrets {
  private readonly providers: ProviderSecrets;
  private readonly connectors: ConnectorSecrets;

  constructor(private readonly parts: GatewaySecretParts) {
    const { stored, renewals, features, signInFetch } = parts;
    this.providers = new ProviderSecrets({ stored, renewals, signInFetch, providers: contributedProviders(features) });
    this.connectors = new ConnectorSecrets({ stored, renewals, signInFetch });
  }

  async secretOf(request: GatewayRequest): Promise<GatewaySecret | undefined> {
    const { documents, cipher } = this.parts;
    const rows = await documents.rows(request.identity.ownerId);
    const settings = openSettingsFromRows(rows, cipher);
    switch (request.kind) {
      case 'provider':
        return this.providerSecret(request, settings);
      case 'connector':
        return this.connectors.secretOf(request, rows);
      case 'feature':
        return this.featureSecret(request, rows, settings);
      case 'git-account':
        return (await this.gitAccountSecret(request)) ?? this.featureSecret(request, rows, settings);
      default:
        throw new ContainerRefusal('not_allowed', 'There is no such kind of secret.');
    }
  }

  /** Resolves a `git-account` gateway request from the unified Core git credentials store. */
  private async gitAccountSecret({ identity, id: host, target }: GatewayRequest): Promise<GatewaySecret | undefined> {
    if (!this.parts.gitCredentials) {
      return undefined;
    }

    const credential = await this.parts.gitCredentials.find(identity.ownerId, host, target.pathname);
    if (!credential) {
      return undefined;
    }

    const resolved = await this.parts.gitCredentials.use(identity.ownerId, credential.id);
    if (!resolved) {
      return undefined;
    }

    const origins =
      credential.kind === 'github' && credential.host === 'github.com'
        ? ['https://api.github.com', 'https://uploads.github.com']
        : [credential.baseUrl ? new URL(credential.baseUrl).origin : `https://${credential.host}`];

    return {
      origins,
      apply: (headers) => {
        headers.authorization = `Bearer ${resolved.secret}`;
      },
      renew: async () => {
        await this.parts.gitCredentials?.markNeedsSignIn(identity.ownerId, credential.id);

        return undefined;
      }
    };
  }

  /** A feature says itself which of its secrets goes where. */
  private featureSecret({ kind, id, target }: GatewayRequest, rows: Rows, settings: Settings): GatewaySecret | undefined {
    for (const { manifest, gatewaySecrets } of this.parts.features) {
      if (gatewaySecrets?.kind !== kind) {
        continue;
      }

      const secrets = settings.featureSecrets(manifest.id);
      const found = gatewaySecrets.find({ id, target }, { secret: (name) => secrets.get(name), file: (name) => readDocumentText(rows, name) });
      if (found) {
        return { origins: found.origins, apply: (headers) => void Object.assign(headers, found.headers) };
      }
    }

    return undefined;
  }

  private async providerSecret(request: GatewayRequest, settings: Settings): Promise<GatewaySecret | undefined> {
    const { id } = request;
    const record = this.usageRecord(request);
    const source = lentProviderOf(`${id}:`);
    if (source) {
      const secret = lentSecret(source, await this.lentKey(request, source));

      return secret && { ...secret, record };
    }

    const rules = this.parts.managed?.(id);
    const found = rules ? managedSecret(rules) : await this.providers.storedSecret(request, settings);

    return found && withRecord(found, record);
  }

  /** The key a Desktop lent, from the token the request brings: for the provider it was lent for, while the chat it was lent to runs. */
  private async lentKey({ identity, chatId, lentKey }: GatewayRequest, source: string): Promise<ProviderKey | undefined> {
    const token = lentKey ? await this.parts.tokens.openLentKey(lentKey) : undefined;
    if (token?.providerId !== source || !(await this.parts.access.chatServed(identity, token, chatId))) {
      return undefined;
    }

    return { key: token.key, kind: token.kind };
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
