import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeviceAuthError,
  OpenAIChatGptProvider,
  ProviderAuthManager,
  ProviderRegistry,
  createChatGptFetch,
  parseChatGptModels,
  refreshChatGptCredential,
  revokeChatGptCredential,
  rewriteResponsesBody,
  type IdTokenVerifier
} from '../../src/main/agent/providers';
import type { ProviderAuthState, ProviderUsage } from '../../src/shared/ipc';
import { Settings, type Cipher } from '../../src/main/settings';

const plainCipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret, 'utf8').toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString('utf8')
};

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const verifyAs =
  (subject: string, email = 'person@example.com'): IdTokenVerifier =>
  async () => ({ subject, email });

interface Seen {
  url: string;
  params: URLSearchParams;
}

/** A stand-in for auth.openai.com: records the form posts and answers the token endpoint from a queue. */
function fakeOpenAI(answers: { body: unknown; status?: number }[]) {
  const seen: Seen[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/models')) {
      return jsonResponse({ models: [{ slug: 'm-1', display_name: 'Model One', visibility: 'list' }] });
    }

    seen.push({ url, params: new URLSearchParams(String(init?.body ?? '')) });
    const next = answers.shift();

    return jsonResponse(next?.body ?? {}, next?.status ?? 200);
  };

  return { seen, fetchFn };
}

function fixture(options: { fetchFn: typeof fetch; verify?: IdTokenVerifier }) {
  const provider = new OpenAIChatGptProvider({ verifyIdToken: options.verify ?? verifyAs('sub-1') });
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'chatgpt-')), plainCipher, undefined, () => [provider.meta]);
  const registry = new ProviderRegistry(settings, { providers: [provider], fetch: options.fetchFn });
  const opened: string[] = [];
  const manager = new ProviderAuthManager(settings, registry, { fetch: options.fetchFn, openExternal: (url) => opened.push(url) });

  return { settings, provider, registry, manager, opened };
}

/** Starts a sign-in, plays the browser, and waits for the manager to finish. */
async function signIn(on: ReturnType<typeof fixture>, callbackQuery: (state: string) => string): Promise<ProviderAuthState> {
  const finished = new Promise<ProviderAuthState>((resolve) => {
    const stop = on.manager.onStateChange((state) => {
      if (state.status === 'authorized' || state.status === 'error') {
        stop();
        resolve(state);
      }
    });
  });
  const pending = await on.manager.startDeviceAuth('openai-chatgpt');
  assert.equal(pending.status, 'pending');
  const authorizeUrl = new URL((pending as { verificationUriComplete: string }).verificationUriComplete);
  const redirect = new URL(authorizeUrl.searchParams.get('redirect_uri')!);
  await fetch(`${redirect.origin}${redirect.pathname}?${callbackQuery(authorizeUrl.searchParams.get('state')!)}`);

  return finished;
}

const tokenReply = (extra: Record<string, unknown> = {}) => ({
  access_token: 'access-1',
  refresh_token: 'refresh-1',
  id_token: 'id-token-1',
  expires_in: 3600,
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  ...extra
});

test('first sign-in registers the install, saves the issued client id, and signs in', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  const pending = on.manager.startDeviceAuth('openai-chatgpt');
  const state = await pending;
  const url = new URL((state as { verificationUriComplete: string }).verificationUriComplete);
  assert.equal(url.origin + url.pathname, 'https://auth.openai.com/api/accounts/authorize');
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('resource'), 'https://api.openai.com/v1');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('ext_agent_host_id')!, /^urn:uuid:/);
  assert.ok(url.searchParams.get('agent_name_hint'));
  assert.equal(url.searchParams.get('id_token_hint'), null);
  assert.ok(url.searchParams.get('nonce'));
  assert.match(url.searchParams.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  on.manager.cancel('openai-chatgpt');
});

test('a completed sign-in stores the tokens with the client id, and keeps the registration', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  const result = await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  assert.equal(result.status, 'authorized');

  const exchange = openai.seen[0].params;
  assert.equal(exchange.get('grant_type'), 'authorization_code');
  assert.equal(exchange.get('client_id'), 'oaiapp_123');
  assert.equal(exchange.get('resource'), 'https://api.openai.com/v1');
  assert.ok(exchange.get('code_verifier'));

  const credential = on.settings.getCredential('openai-chatgpt');
  assert.equal(credential?.kind, 'oauth');
  assert.deepEqual(credential?.kind === 'oauth' && [credential.accessToken, credential.refreshToken, credential.clientId, credential.account], [
    'access-1',
    'refresh-1',
    'oaiapp_123',
    'person@example.com'
  ]);
  const registration = on.settings.getRegistration('openai-chatgpt');
  assert.equal(registration?.clientId, 'oaiapp_123');
  assert.equal(registration?.idToken, 'id-token-1');
  assert.equal(registration?.subject, 'sub-1');
  assert.deepEqual(
    on.settings.public().models.map((model) => model.id),
    ['m-1']
  );
});

test('the next sign-in reuses the issued client id and sends the identity token as a hint', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }, { body: tokenReply({ access_token: 'access-2' }) }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  on.settings.clearKey('openai-chatgpt');

  const second = await on.manager.startDeviceAuth('openai-chatgpt');
  const url = new URL((second as { verificationUriComplete: string }).verificationUriComplete);
  assert.equal(url.searchParams.get('client_id'), 'oaiapp_123');
  assert.equal(url.searchParams.get('id_token_hint'), 'id-token-1');
  assert.equal(url.searchParams.get('agent_name_hint'), null);
  on.manager.cancel('openai-chatgpt');
});

test('a first sign-in whose callback has no issued client id is refused', async () => {
  const on = fixture({ fetchFn: fakeOpenAI([{ body: tokenReply() }]).fetchFn });
  const result = await signIn(on, (state) => `code=abc&state=${state}`);
  assert.equal(result.status, 'error');
  assert.equal(on.settings.getCredential('openai-chatgpt'), undefined);
});

test('a callback naming another client id than the saved one is refused', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }, { body: tokenReply() }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  const result = await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_other`);
  assert.equal(result.status, 'error');
});

test('a sign-in without the plan-usage scope is refused and stores nothing', async () => {
  const openai = fakeOpenAI([{ body: tokenReply({ scope: 'openid profile email' }) }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  const result = await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  assert.equal(result.status, 'error');
  assert.equal(on.settings.getCredential('openai-chatgpt'), undefined);
});

test('an identity token that does not verify is refused', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }]);
  const on = fixture({
    fetchFn: openai.fetchFn,
    verify: async () => {
      throw new DeviceAuthError('bad token', 'invalid_id_token');
    }
  });
  const result = await signIn(on, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  assert.equal(result.status, 'error');
  assert.equal(on.settings.getCredential('openai-chatgpt'), undefined);
});

test('a different account on a registered install is refused', async () => {
  const openai = fakeOpenAI([{ body: tokenReply() }, { body: tokenReply() }]);
  const first = fixture({ fetchFn: openai.fetchFn });
  await signIn(first, (state) => `code=abc&state=${state}&client_id=oaiapp_123`);
  const registration = first.settings.getRegistration('openai-chatgpt')!;

  const second = fixture({ fetchFn: openai.fetchFn, verify: verifyAs('sub-2') });
  second.settings.setRegistration('openai-chatgpt', registration);
  const result = await signIn(second, (state) => `code=abc&state=${state}`);
  assert.equal(result.status, 'error');
});

test('refreshing sends the issued client id and resource, and keeps the rotated refresh token', async () => {
  const openai = fakeOpenAI([{ body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } }]);
  const next = await refreshChatGptCredential(
    { kind: 'oauth', accessToken: 'access-1', refreshToken: 'refresh-1', clientId: 'oaiapp_123' },
    openai.fetchFn,
    1_000
  );
  const sent = openai.seen[0].params;
  assert.equal(sent.get('grant_type'), 'refresh_token');
  assert.equal(sent.get('client_id'), 'oaiapp_123');
  assert.equal(sent.get('resource'), 'https://api.openai.com/v1');
  assert.equal(sent.get('scope'), null);
  assert.equal(next.accessToken, 'access-2');
  assert.equal(next.refreshToken, 'refresh-2');
  assert.equal(next.expiresAt, 1_000 + 3_600_000);
});

test('an expired access token is refreshed once for concurrent requests, and the new tokens are saved', async () => {
  const openai = fakeOpenAI([{ body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  on.settings.setCredential('openai-chatgpt', {
    kind: 'oauth',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    clientId: 'oaiapp_123',
    expiresAt: Date.now() - 1000
  });
  const keys = await Promise.all([on.registry.listModels('openai-chatgpt'), on.registry.listModels('openai-chatgpt')]);
  assert.equal(keys.length, 2);
  assert.equal(openai.seen.length, 1);
  const saved = on.settings.getCredential('openai-chatgpt');
  assert.equal(saved?.kind === 'oauth' && saved.refreshToken, 'refresh-2');
  assert.equal(saved?.kind === 'oauth' && saved.clientId, 'oaiapp_123');
});

test('a dead refresh token flags the sign-in for re-authentication', async () => {
  const openai = fakeOpenAI([{ body: { error: 'refresh_token_reused' }, status: 400 }]);
  const on = fixture({ fetchFn: openai.fetchFn });
  on.settings.setCredential('openai-chatgpt', {
    kind: 'oauth',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    clientId: 'oaiapp_123',
    expiresAt: Date.now() - 1000
  });
  await on.registry.listModels('openai-chatgpt');
  const saved = on.settings.getCredential('openai-chatgpt');
  assert.equal(saved?.kind === 'oauth' && saved.needsReauth, true);
});

test('signing out revokes the refresh token at the endpoint the discovery document names', async () => {
  const posts: URLSearchParams[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    if (String(input).endsWith('openid-configuration')) {
      return jsonResponse({ revocation_endpoint: 'https://auth.openai.com/oauth/revoke' });
    }

    posts.push(new URLSearchParams(String(init?.body)));

    return new Response('', { status: 200 });
  };

  const credential = { kind: 'oauth' as const, accessToken: 'a', refreshToken: 'refresh-1', clientId: 'oaiapp_123' };
  assert.equal(await revokeChatGptCredential(credential, fetchFn, 1), true);
  assert.equal(posts[0].get('token'), 'refresh-1');
  assert.equal(posts[0].get('token_type_hint'), 'refresh_token');
  assert.equal(posts[0].get('client_id'), 'oaiapp_123');
});

test('a revocation that keeps failing with 5xx is retried and then reported as unconfirmed', async () => {
  let revokeCalls = 0;
  const fetchFn: typeof fetch = async (input) => {
    if (String(input).endsWith('openid-configuration')) {
      return jsonResponse({ revocation_endpoint: 'https://auth.openai.com/oauth/revoke' });
    }

    revokeCalls += 1;

    return new Response('', { status: 503 });
  };

  const credential = { kind: 'oauth' as const, accessToken: 'a', refreshToken: 'refresh-1', clientId: 'oaiapp_123' };
  assert.equal(await revokeChatGptCredential(credential, fetchFn, 1), false);
  assert.equal(revokeCalls, 3);
});

test('a Responses request is made storeless and streaming, without refused fields, and system text moves to instructions', () => {
  const body = rewriteResponsesBody({
    model: 'm-1',
    temperature: 0.2,
    max_output_tokens: 100,
    previous_response_id: 'resp_1',
    instructions: 'Be kind.',
    input: [
      { type: 'message', role: 'system', content: 'Be brief.' },
      { type: 'message', role: 'user', content: 'hi' }
    ],
    tools: [{ type: 'function', name: 'echo' }]
  });
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal('temperature' in body, false);
  assert.equal('max_output_tokens' in body, false);
  assert.equal('previous_response_id' in body, false);
  assert.equal(body.instructions, 'Be kind.\n\nBe brief.');
  assert.deepEqual(body.input, [{ type: 'message', role: 'user', content: 'hi' }]);
  assert.deepEqual(body.tools, [{ type: 'function', name: 'echo' }]);
});

test('the request wrapper rewrites only POSTs to /responses and explains a plan limit', async () => {
  const sent: { url: string; body: string }[] = [];
  const base: typeof fetch = async (input, init) => {
    sent.push({ url: String(input), body: String(init?.body ?? '') });

    return jsonResponse({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'raw' } }, 429);
  };

  const wrapped = createChatGptFetch(base);
  const response = await wrapped('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify({ model: 'm', temperature: 1 }) });
  assert.deepEqual(JSON.parse(sent[0].body), { model: 'm', store: false, stream: true });
  assert.equal(response.status, 429);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /chatgpt\.com\/settings\/usage/);

  await wrapped('https://api.openai.com/v1/models', { method: 'GET' });
  assert.equal(sent[1].body, '');
});

test('the model list keeps the listed models, named by their display name', () => {
  assert.deepEqual(
    parseChatGptModels({
      models: [
        { slug: 'a', display_name: 'A', visibility: 'list' },
        { slug: 'b', display_name: 'B', visibility: 'hide' },
        { display_name: 'no slug', visibility: 'list' }
      ]
    }),
    [{ id: 'a', name: 'A' }]
  );
  assert.deepEqual(parseChatGptModels({ items: [] }), []);
});

test('the ChatGPT usage popover has no windows, a note, and the link to the usage page', async () => {
  const provider = new OpenAIChatGptProvider();
  assert.equal(provider.meta.supportsUsageLimits, true);
  assert.equal(provider.meta.usageUrl, 'https://chatgpt.com/settings/usage');
  const usage = await provider.getUsageLimits();
  assert.equal(usage?.source, 'none');
  assert.deepEqual(usage?.windows, []);
  assert.ok(usage?.note);
});

test('a plan limit error shows a full window once, and the next call that goes through clears it', async () => {
  const limit = jsonResponse({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }, 429);
  const answers = [limit, limit, new Response('ok', { status: 200 })];
  const base: typeof fetch = async () => answers.shift()!;
  const provider = new OpenAIChatGptProvider({ verifyIdToken: verifyAs('sub-1') });
  const seen: ProviderUsage[] = [];
  const wrapped = createChatGptFetch(
    base,
    provider.limitListener((usage) => seen.push(usage))
  );
  const call = () => wrapped('https://api.openai.com/v1/responses', { method: 'POST', body: '{}' });

  await call();
  await call();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].windows[0].usedPercent, 100);
  assert.equal(seen[0].windows[0].status, 'limit_reached');
  const whileLimited = await provider.getUsageLimits();
  assert.equal(whileLimited?.windows.length, 1);

  await call();
  assert.equal(seen.length, 2);
  assert.equal(seen[1].source, 'none');
  const afterClear = await provider.getUsageLimits();
  assert.equal(afterClear?.source, 'none');
});

test('a ChatGPT model is assumed to take images unless the list says otherwise', () => {
  const provider = new OpenAIChatGptProvider();
  assert.equal(provider.supportsModality(undefined, 'gpt-6.1-sol', 'image'), true);
  assert.equal(provider.supportsModality({ provider: 'openai-chatgpt', id: 'x', modalities: { input: ['text'] } }, 'x', 'image'), false);
  assert.equal(provider.supportsModality({ provider: 'openai-chatgpt', id: 'x', vision: false }, 'x', 'image'), false);
  assert.equal(provider.supportsModality(undefined, 'gpt-6.1-sol', 'audio'), false);

  const [entry] = parseChatGptModels({ models: [{ slug: 'a', visibility: 'list', input_modalities: ['text', 'image'] }] });
  assert.deepEqual(entry.modalities?.input, ['text', 'image']);
});
