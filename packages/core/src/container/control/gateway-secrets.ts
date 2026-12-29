// The secrets the gateway adds, read for each request: model providers (keys, sign-ins, lent and managed models), connectors,
// features' keys and git host accounts.
import { lentProviderOf } from '@mempengy/shared/model-lend';
import type { ModelProvider } from '../../agent/providers/types';
import type { MainFeature } from '../../contrib-host/types';
import type { UsageCall } from '../../data/types';
import type { TextFiles } from '../../json-file';
import type { Cipher, Settings } from '../../settings';
import { ConnectorSecrets } from './connector-secrets';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import type { GatewayRequest, GatewaySecret, SecretSource } from './gateway';
import { managedSecret, type ManagedRules } from './managed-secrets';
import { lentSecret, ProviderSecrets, type ProviderKey } from './provider-secrets';
import { ContainerRefusal } from './refusal';
import type { Renewals } from './renewals';
import type { StoredSecrets } from './stored-secrets';
import { openSettings } from './user-settings';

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
  lentKey: (ownerId: string, chatId: string, providerId: string) => Promise<ProviderKey | undefined>;
  /** The provider of that ID that the operator configured, if there is one. */
  managed?: (providerId: string) => ManagedRules | undefined;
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
    const files = await documents.read(request.identity.ownerId);
    const settings = openSettings(files, cipher);
    switch (request.kind) {
      case 'provider':
        return this.providerSecret(request, settings);
      case 'connector':
        return this.connectors.secretOf(request, files);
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
      chatId
    } = request;
    const record = this.usageRecord(request);
    const source = lentProviderOf(`${id}:`);
    if (source) {
      const isOwn = !!chatId && (await this.parts.ownsChat(ownerId, chatId));
      const secret = lentSecret(source, isOwn ? await this.parts.lentKey(ownerId, chatId, source) : undefined);

      return secret && { ...secret, record };
    }

    const rules = this.parts.managed?.(id);
    const found = rules ? managedSecret(rules) : await this.providers.storedSecret(request, settings);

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
