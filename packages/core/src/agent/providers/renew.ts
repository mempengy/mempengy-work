// Trading a sign-in's refresh token for new tokens, for whoever keeps the sign-in: the registry here, or a control plane for a
// container.
import type { ProviderCredential } from '../../settings/secrets';
import { refreshAccessToken } from './auth/device-code';
import type { ModelProvider } from './types';

type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

/** Whether a sign-in can be traded for a new one. */
export const canRenewSignIn = (provider: ModelProvider | undefined, credential: OAuthCredential): boolean =>
  !!credential.refreshToken && !!(provider?.refreshCredential || provider?.deviceCodeFlow);

/**
 * Trades a sign-in's refresh token for new tokens, with the provider's own code. What comes back is the sign-in to save: what the
 * provider did not repeat is kept. For a sign-in that `canRenewSignIn`.
 */
export async function requestNewSignIn(provider: ModelProvider, credential: OAuthCredential, fetchFn: typeof fetch): Promise<OAuthCredential> {
  const next = provider.refreshCredential
    ? await provider.refreshCredential(credential, fetchFn)
    : await refreshAccessToken(provider.deviceCodeFlow!, credential.refreshToken!, fetchFn);
  const scope = next.scope || credential.scope;
  const account = next.account || credential.account;
  const clientId = next.clientId || credential.clientId;

  return {
    kind: 'oauth',
    accessToken: next.accessToken,
    ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
    ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
    ...(scope ? { scope } : {}),
    ...(account ? { account } : {}),
    ...(clientId ? { clientId } : {}),
    needsReauth: false
  };
}
