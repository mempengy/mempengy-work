import { AnthropicProvider } from './anthropic';
import { GoogleProvider } from './google';
import { OpenAIProvider } from './openai';
import { OpenCodeProvider } from './opencode';
import { OpenRouterProvider } from './openrouter';
import type { ModelProvider } from './types';

/** Where each provider a person can lend a key to is reached. A lent key is only ever put on a request to its provider's own origin. */
export const LENT_PROVIDER_ORIGINS: Readonly<Record<string, string>> = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
  'opencode-go': 'https://opencode.ai',
  opencode: 'https://opencode.ai'
};

export const LENT_PROVIDER_IDS = Object.keys(LENT_PROVIDER_ORIGINS);

/** The providers' own implementations, for listing their models and building their chat models. The server shares them between users. */
export function createLentSourceProviders(): ModelProvider[] {
  return [
    new OpenAIProvider({ isShared: true }),
    new AnthropicProvider({ isShared: true }),
    new GoogleProvider(),
    new OpenRouterProvider(),
    new OpenCodeProvider('opencode-go'),
    new OpenCodeProvider('opencode')
  ];
}

export interface LentCredential {
  key: string;
  kind: 'apiKey' | 'oauth';
}

/**
 * A `fetch` for a lent provider: it refuses any other destination and puts the credential on the request, read when the request is
 * made. Used to list a provider's models on the desktop and to run a turn on the cloud, so the key is sent the same way in both.
 * `credential` returns nothing when there is no key to use, and `missing` says why that is an error.
 */
export function lentFetch(
  sourceProviderId: string,
  credential: () => LentCredential | undefined,
  missing: () => Error,
  send: typeof fetch = fetch
): typeof fetch {
  const expectedOrigin = LENT_PROVIDER_ORIGINS[sourceProviderId];

  return async (input, init) => {
    const request = new Request(input, init);
    if (!expectedOrigin || new URL(request.url).origin !== expectedOrigin) {
      throw new Error('Invalid provider destination');
    }

    const lent = credential();
    if (!lent) {
      throw missing();
    }

    if (sourceProviderId === 'anthropic' && lent.kind === 'apiKey') {
      request.headers.set('x-api-key', lent.key);
    } else {
      request.headers.set('authorization', `Bearer ${lent.key}`);
    }

    const response = await send(request, { redirect: 'error' });
    if (!response.ok) {
      return Response.json({ error: { message: 'Personal model request failed' } }, { status: response.status });
    }

    return response;
  };
}
