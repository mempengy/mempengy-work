// The secret of a request to a model provider: the person's stored key or sign-in, renewed when it runs out, a key lent for the
// turn, or what the operator provides.
import type { OutgoingHttpHeaders } from 'node:http';
import { LENT_PROVIDER_ORIGINS } from '../../agent/providers/lent';
import { createBuiltinProviders } from '../../agent/providers/registry';
import { canRenewSignIn, requestNewSignIn } from '../../agent/providers/renew';
import { DeviceAuthError } from '../../agent/providers/auth/device-code';
import type { ModelProvider } from '../../agent/providers/types';
import type { ProviderCredential, Settings } from '../../settings';
import type { GatewayRequest, GatewaySecret } from './gateway';
import { ContainerRefusal } from './refusal';
import type { Renewals } from './renewals';
import type { StoredSecrets } from './stored-secrets';
import { providerOrigins } from './user-settings';

/** A sign-in that runs out within this long is renewed first. */
const REFRESH_AHEAD_MS = 60_000;

type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

export interface ProviderKey {
  key: string;
  kind: 'apiKey' | 'oauth';
}

export interface ProviderSecretParts {
  stored: StoredSecrets;
  renewals: Renewals;
  /** The providers that features contribute, beside the built-in ones. */
  providers: readonly ModelProvider[];
  /** For the sign-ins' own requests. */
  signInFetch: typeof fetch;
}

/** How each provider wants its key. */
export function putProviderKey(providerId: string, key: ProviderKey, headers: OutgoingHttpHeaders): void {
  if (providerId === 'anthropic' && key.kind === 'apiKey') {
    headers['x-api-key'] = key.key;
  } else if (providerId === 'google' && key.kind === 'apiKey') {
    headers['x-goog-api-key'] = key.key;
  } else {
    headers.authorization = `Bearer ${key.key}`;
  }
}

const isRunningOut = (credential: ProviderCredential) =>
  credential.kind === 'oauth' && !credential.needsReauth && (credential.expiresAt ?? Infinity) - Date.now() < REFRESH_AHEAD_MS;

export class ProviderSecrets {
  private readonly providers: ReadonlyMap<string, ModelProvider>;

  constructor(private readonly parts: ProviderSecretParts) {
    // A contributed provider never takes a built-in one's place: the registry refuses one with its ID.
    this.providers = new Map([...parts.providers, ...createBuiltinProviders()].map((provider) => [provider.meta.id, provider]));
  }

  /** The secret for the person's own key or sign-in. */
  async storedSecret({ identity: { ownerId }, id }: GatewayRequest, settings: Settings): Promise<GatewaySecret | undefined> {
    const isCustom = !!settings.customProvider(id);
    const own = isCustom ? undefined : this.providers.get(id)?.origins;
    const origins = own ? [...own] : providerOrigins(settings, id);
    let credential = await this.parts.stored.providerCredential(ownerId, id);
    if (!credential) {
      // Ollama and a custom provider on the person's network may take no key at all.
      return id === 'ollama' || isCustom ? { origins, apply: () => undefined } : undefined;
    }

    if (isRunningOut(credential)) {
      credential = (await this.renew(ownerId, id, isRunningOut)) ?? credential;
    }

    return this.secretWith(ownerId, id, origins, credential);
  }

  private secretWith(ownerId: string, id: string, origins: string[], credential: ProviderCredential): GatewaySecret {
    const key: ProviderKey = credential.kind === 'oauth' ? { key: credential.accessToken, kind: 'oauth' } : { key: credential.apiKey, kind: 'apiKey' };

    return {
      origins,
      apply: (headers) => putProviderKey(id, key, headers),
      renew:
        credential.kind === 'oauth'
          ? async () => {
              // Stale while it is the one that was refused.
              const isRefused = (current: ProviderCredential) => current.kind === 'oauth' && current.accessToken === credential.accessToken;
              const next = await this.renew(ownerId, id, isRefused);

              return next && !isRefused(next) ? this.secretWith(ownerId, id, origins, next) : undefined;
            }
          : undefined
    };
  }

  private renew(ownerId: string, providerId: string, isStale: (credential: ProviderCredential) => boolean) {
    const { stored, renewals } = this.parts;

    return renewals.run<ProviderCredential>(ownerId, `provider:${providerId}`, {
      read: () => stored.providerCredential(ownerId, providerId),
      isStale: (credential) => isStale(credential) && credential.kind === 'oauth' && canRenewSignIn(this.providers.get(providerId), credential),
      renew: (credential) => this.trade(ownerId, providerId, credential as OAuthCredential)
    });
  }

  /** The network is asked while nothing is locked. The answer is saved only over the sign-in it came from. */
  private async trade(ownerId: string, providerId: string, credential: OAuthCredential): Promise<ProviderCredential | undefined> {
    const { stored, signInFetch } = this.parts;
    let next: ProviderCredential;
    try {
      next = await requestNewSignIn(this.providers.get(providerId)!, credential, signInFetch);
    } catch (error) {
      if (!(error instanceof DeviceAuthError && error.invalidGrant)) {
        // The old one may still serve a while. Only its status is known to be safe to write down.
        console.warn(`[gateway] ${providerId} could not renew a sign-in.`);
        if ((credential.expiresAt ?? Infinity) <= Date.now()) {
          throw new ContainerRefusal('unavailable', 'The sign-in could not be renewed just now. Try again.');
        }

        return credential;
      }

      next = { ...credential, needsReauth: true };
    }

    const isSaved = await stored.replaceProviderCredential(ownerId, providerId, credential, next);

    return isSaved ? next : stored.providerCredential(ownerId, providerId);
  }
}

const NO_LENT_KEY =
  'This chat uses your own model key, which the cloud only holds while it handles a message you send. Send a message from your desktop app to continue.';

/**
 * The secret of a lent provider (`desktop-…`): only a key lent for the turn, never a stored one. It goes to its provider's own host and
 * nowhere the person configured.
 */
export function lentSecret(source: string, key: ProviderKey | undefined): GatewaySecret | undefined {
  if (!key) {
    throw new ContainerRefusal('not_allowed', NO_LENT_KEY);
  }

  const origin = Object.hasOwn(LENT_PROVIDER_ORIGINS, source) ? LENT_PROVIDER_ORIGINS[source] : undefined;

  return origin ? { origins: [origin], apply: (headers) => putProviderKey(source, key, headers) } : undefined;
}
