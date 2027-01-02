// The secrets the gateway adds, read for each request: model providers (keys, sign-ins, lent and managed models), connectors,
// features' keys and git host accounts.
import { lentProviderOf } from '@mempengy/shared/model-lend';
import type { ModelProvider } from '../../agent/providers/types';
import type { MainFeature } from '../../contrib-host/types';
import type { UsageCall } from '../../data/types';
import type { GitHosting } from '../../git-hosting/hosting';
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

/** An account's id, as opposed to a host name. */
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
  /** The people's git accounts, for `git-account` requests: a feature's call to its host's API, or `gh` in the container. */
  gitHosting?: Pick<GitHosting, 'find' | 'list' | 'use' | 'markNeedsSignIn' | 'apiOriginsOf'>;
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

  /**
   * A `git-account` request: `id` is an account's id (a feature's call, which chose the account), or a host (`gh`, where the account for
   * the path is found). The token goes only to that account's server and its provider's API origins.
   */
  private async gitAccountSecret({ identity, id, target }: GatewayRequest): Promise<GatewaySecret | undefined> {
    const hosting = this.parts.gitHosting;
    if (!hosting) {
      return undefined;
    }

    const { ownerId } = identity;
    const account = ACCOUNT_ID.test(id)
      ? ((await hosting.list(ownerId)).find((candidate) => candidate.id === id && !candidate.needsSignIn) ?? null)
      : await hosting.find(ownerId, id, target.pathname);
    const resolved = account ? await hosting.use(ownerId, account.id) : null;
    if (!account || !resolved) {
      return undefined;
    }

    return {
      origins: await hosting.apiOriginsOf(ownerId, account),
      apply: (headers) => {
        headers.authorization = `Bearer ${resolved.secret}`;
      },
      renew: async () => {
        await hosting.markNeedsSignIn(ownerId, account.id);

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
