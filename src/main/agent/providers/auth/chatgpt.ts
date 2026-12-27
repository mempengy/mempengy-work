import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { copy, theme } from '../../../../themes/active';
import type { ProviderCredential } from '../../../settings/secrets';
import { asRecord, DeviceAuthError, postAuthRequest, readAuthReply, readText, toTokenResult, type OAuthTokenResult } from './device-code';
import type { PkceBegin, PkceCompleteInput, PkceFlowConfig, PkceHookContext } from './pkce';

/** Sign in with ChatGPT, "plan usage" for open-source and locally hosted apps: https://developers.openai.com/siwc/token-sharing-open-source */

export const CHATGPT_ISSUER = 'https://auth.openai.com';
export const CHATGPT_AUTHORIZE_URL = `${CHATGPT_ISSUER}/api/accounts/authorize`;
export const CHATGPT_TOKEN_URL = `${CHATGPT_ISSUER}/api/accounts/oauth/token`;
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';
const DISCOVERY_URL = `${CHATGPT_ISSUER}/.well-known/openid-configuration`;
const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
const PLAN_USAGE_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_USAGE_SCOPE}`;
const CLOCK_TOLERANCE_SECONDS = 5;
const REVOKE_ATTEMPTS = 3;

type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

/** What a verified identity token says about the person. */
export interface VerifiedIdentity {
  subject: string;
  email?: string;
}

export type IdTokenVerifier = (idToken: string, expected: { clientId: string; nonce: string }) => Promise<VerifiedIdentity>;

export interface ChatGptAuthOptions {
  verifyIdToken?: IdTokenVerifier;
}

/** Finds OpenAI's signing keys once, through the discovery document, and lets `jose` refetch them when a token names an unknown key. */
function createKeyResolver(fetchFn: typeof fetch): JWTVerifyGetKey {
  let keys: Promise<JWTVerifyGetKey> | undefined;
  const load = async (): Promise<JWTVerifyGetKey> => {
    const response = await fetchFn(DISCOVERY_URL, { signal: AbortSignal.timeout(15_000) });
    const document = asRecord(await response.json());
    const address = readText(document.jwks_uri);
    if (!response.ok || !address || new URL(address).origin !== CHATGPT_ISSUER) {
      throw new DeviceAuthError(copy.system.auth.chatgpt.badIdToken);
    }

    return createRemoteJWKSet(new URL(address));
  };

  return async (header, token) => {
    keys ??= load().catch((failure) => {
      keys = undefined;
      throw failure;
    });

    return (await keys)(header, token);
  };
}

const isSameText = (first: string, second: string) => first.length === second.length && timingSafeEqual(Buffer.from(first), Buffer.from(second));

/** Checks an identity token as the guide says: RS256 signature, issuer, audience, expiry, issue time, nonce and subject. */
export function createIdTokenVerifier(fetchFn: typeof fetch = fetch): IdTokenVerifier {
  const keys = createKeyResolver(fetchFn);

  return async (idToken, expected) => {
    try {
      const { payload } = await jwtVerify(idToken, keys, {
        issuer: CHATGPT_ISSUER,
        audience: expected.clientId,
        algorithms: ['RS256'],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'iat', 'sub', 'nonce']
      });
      const hasManyAudiences = Array.isArray(payload.aud) && payload.aud.length > 1;
      if ((hasManyAudiences || payload.azp !== undefined) && payload.azp !== expected.clientId) {
        throw new Error('azp');
      }

      if (typeof payload.nonce !== 'string' || !isSameText(payload.nonce, expected.nonce) || !payload.sub) {
        throw new Error('nonce');
      }

      return { subject: payload.sub, ...(typeof payload.email === 'string' && payload.email ? { email: payload.email } : {}) };
    } catch {
      throw new DeviceAuthError(copy.system.auth.chatgpt.badIdToken, 'invalid_id_token');
    }
  };
}

interface ChatGptAttempt {
  nonce: string;
  hostId: string;
}

const formBody = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** Posts to the token endpoint and returns the answer, or throws the server's reason. */
async function postToken(
  fetchFn: typeof fetch,
  params: Record<string, string>,
  signal: AbortSignal | undefined,
  failed: string
): Promise<Record<string, unknown>> {
  const request = { url: CHATGPT_TOKEN_URL, body: formBody(params), contentType: 'application/x-www-form-urlencoded', signal };
  const response = await postAuthRequest(fetchFn, request, signal);
  const json = await readAuthReply(response, failed, copy.system.auth.unreadableToken);
  if (!response.ok || json.error) {
    const code = typeof json.error === 'string' ? json.error : undefined;
    const described = typeof json.error_description === 'string' ? json.error_description : undefined;

    throw new DeviceAuthError(described ?? (code ? copy.system.auth.failed(code) : failed), code, response.status);
  }

  return json;
}

/** Where the sign-in starts: which client to use, and the parameters that tie the attempt to this install. */
function beginSignIn(context: PkceHookContext): PkceBegin {
  const known = context.registration;
  const registration = known ?? { hostId: `urn:uuid:${randomUUID()}` };
  if (!known) {
    context.saveRegistration(registration); // the host id must exist before the first sign-in
  }

  const nonce = randomUUID();
  const attempt: ChatGptAttempt = { nonce, hostId: registration.hostId };
  const params: Record<string, string> = {
    response_type: 'code',
    resource: CHATGPT_RESOURCE,
    nonce,
    ext_agent_host_id: registration.hostId
  };
  if (!registration.clientId) {
    params.agent_name_hint = theme.brand.appName;
  } else if (registration.idToken) {
    params.id_token_hint = registration.idToken;
  }

  return { clientId: registration.clientId ?? DYNAMIC_CLIENT_ID, params, attempt };
}

/** The client id this sign-in belongs to: the saved one, or on first registration the one OpenAI issued in the callback. */
function resolveClientId(savedClientId: string | undefined, callbackParams: URLSearchParams): string {
  const issued = callbackParams.get('client_id');
  if (savedClientId) {
    if (issued && issued !== savedClientId) {
      throw new DeviceAuthError(copy.system.auth.chatgpt.wrongClient, 'wrong_client');
    }

    return savedClientId;
  }

  if (!issued || issued === DYNAMIC_CLIENT_ID) {
    throw new DeviceAuthError(copy.system.auth.chatgpt.noClient, 'no_client');
  }

  return issued;
}

/** Trades the code for tokens, checks who signed in, and remembers what OpenAI issued to this install. */
async function completeSignIn(verifyIdToken: IdTokenVerifier, context: PkceHookContext, input: PkceCompleteInput): Promise<OAuthTokenResult> {
  const attempt = input.attempt as ChatGptAttempt;
  const saved = context.registration;
  const clientId = resolveClientId(saved?.clientId, input.callbackParams);
  const json = await postToken(
    context.fetchFn,
    {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.callbackUrl,
      resource: CHATGPT_RESOURCE
    },
    context.signal,
    copy.system.auth.exchangeFailed(0)
  );

  const accessToken = readText(json.access_token);
  const idToken = readText(json.id_token);
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noToken);
  }

  if (!idToken) {
    throw new DeviceAuthError(copy.system.auth.chatgpt.noIdToken);
  }

  const identity = await verifyIdToken(idToken, { clientId, nonce: attempt.nonce });
  if (saved?.subject && saved.subject !== identity.subject) {
    throw new DeviceAuthError(copy.system.auth.chatgpt.wrongAccount, 'wrong_account');
  }

  const grantedScopes = (readText(json.scope) ?? '').split(' ');
  if (!grantedScopes.includes(PLAN_USAGE_SCOPE)) {
    throw new DeviceAuthError(copy.system.auth.chatgpt.planNotEnabled, 'plan_use_not_enabled');
  }

  context.saveRegistration({ hostId: attempt.hostId, clientId, idToken, subject: identity.subject, ...(identity.email ? { email: identity.email } : {}) });

  return { ...toTokenResult(json, accessToken, identity.email ?? identity.subject, Date.now()), clientId, idToken, subject: identity.subject };
}

/** The sign-in settings of the ChatGPT provider. The guide has no device flow, only this browser one. */
export function createChatGptPkceFlow(options: ChatGptAuthOptions = {}): PkceFlowConfig {
  return {
    authorizeUrl: CHATGPT_AUTHORIZE_URL,
    tokenUrl: CHATGPT_TOKEN_URL,
    scope: SCOPE,
    callbackPath: '/auth/callback',
    hooks: {
      begin: beginSignIn,
      complete: (context, input) => completeSignIn(options.verifyIdToken ?? createIdTokenVerifier(context.fetchFn), context, input)
    }
  };
}

/** Trades the refresh token for new tokens. The refresh token is replaced on every refresh, so the new one must be saved with the access token. */
export async function refreshChatGptCredential(credential: OAuthCredential, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<OAuthTokenResult> {
  if (!credential.clientId || !credential.refreshToken) {
    throw new DeviceAuthError(copy.system.auth.refreshFailed('missing'), 'invalid_grant');
  }

  const json = await postToken(
    fetchFn,
    { grant_type: 'refresh_token', client_id: credential.clientId, refresh_token: credential.refreshToken, resource: CHATGPT_RESOURCE },
    AbortSignal.timeout(15_000),
    copy.system.auth.refreshFailed(0)
  );
  const accessToken = readText(json.access_token);
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noToken);
  }

  return {
    ...toTokenResult(json, accessToken, undefined, now),
    refreshToken: readText(json.refresh_token) ?? credential.refreshToken,
    clientId: credential.clientId
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One revocation request. `true` is confirmed, `false` is refused for good, and `undefined` is worth another try. */
async function tryRevoke(fetchFn: typeof fetch, endpoint: string, body: string): Promise<boolean | undefined> {
  try {
    const reply = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000)
    });
    if (reply.ok) {
      return true;
    }

    return reply.status < 500 ? false : undefined;
  } catch {
    return undefined; /* a network failure is retried */
  }
}

/** Reads the revocation endpoint from the discovery document, which must stay on OpenAI's own host. */
async function findRevocationEndpoint(fetchFn: typeof fetch): Promise<string | undefined> {
  try {
    const response = await fetchFn(DISCOVERY_URL, { signal: AbortSignal.timeout(10_000) });
    const endpoint = readText(asRecord(await response.json()).revocation_endpoint);

    return endpoint && new URL(endpoint).origin === CHATGPT_ISSUER ? endpoint : undefined;
  } catch {
    return undefined;
  }
}

/** Revokes the refresh token. Retries on a network failure or a 5xx. Resolves `true` when OpenAI confirmed it. */
export async function revokeChatGptCredential(credential: OAuthCredential, fetchFn: typeof fetch = fetch, backoffMs = 500): Promise<boolean> {
  if (!credential.refreshToken || !credential.clientId) {
    return true;
  }

  const endpoint = await findRevocationEndpoint(fetchFn);
  if (!endpoint) {
    return false;
  }

  const body = formBody({ token: credential.refreshToken, token_type_hint: 'refresh_token', client_id: credential.clientId });
  for (let attempt = 0; attempt < REVOKE_ATTEMPTS; attempt += 1) {
    const outcome = await tryRevoke(fetchFn, endpoint, body);
    if (outcome !== undefined) {
      return outcome;
    }

    await wait(backoffMs * 2 ** attempt);
  }

  return false;
}
