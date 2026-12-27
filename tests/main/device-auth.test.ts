import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeviceAuthError,
  OpenCodeProvider,
  OpenRouterProvider,
  ProviderAuthManager,
  ProviderRegistry,
  buildPkceAuthorizeUrl,
  createOpenCodeDeviceFlow,
  createOpenRouterPkceFlow,
  exchangePkceCode,
  generatePkcePair,
  listenForPkceCallback,
  pollDeviceToken,
  refreshAccessToken,
  resolveOpenCodeVerificationUrl,
  startDeviceAuth,
  type DeviceCodeFlowConfig
} from '@mempengy/core/agent/providers';
import type { ProviderAuthState } from '@mempengy/shared/ipc';
import { Settings, type Cipher } from '@mempengy/core/settings';

const plainCipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret, 'utf8').toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString('utf8')
};

const sampleCfg: DeviceCodeFlowConfig = {
  deviceAuthorizationUrl: 'https://auth.example.com/oauth/device/code',
  tokenUrl: 'https://auth.example.com/oauth/token',
  clientId: 'test-client',
  scope: 'inference'
};

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('OpenCodeProvider puts deviceCode first and apiKey second in auth array', () => {
  const go = new OpenCodeProvider('opencode-go');
  assert.deepEqual(
    go.meta.auth.map((authMethod) => authMethod.kind),
    ['deviceCode', 'apiKey']
  );
  const zen = new OpenCodeProvider('opencode');
  assert.deepEqual(
    zen.meta.auth.map((authMethod) => authMethod.kind),
    ['deviceCode', 'apiKey']
  );
});

test('startDeviceAuth parses RFC 8628 response and rejects non-https verification URLs', async () => {
  const ok = await startDeviceAuth(
    sampleCfg,
    async () =>
      jsonRes({
        device_code: 'dev-123',
        user_code: 'ABCD-1234',
        verification_uri: 'https://auth.example.com/device',
        verification_uri_complete: 'https://auth.example.com/device?user_code=ABCD-1234',
        expires_in: 300,
        interval: 2
      }),
    1_000
  );
  assert.equal(ok.deviceCode, 'dev-123');
  assert.equal(ok.userCode, 'ABCD-1234');
  assert.equal(ok.intervalMs, 2_000);
  assert.equal(ok.expiresAt, 301_000);

  await assert.rejects(
    () => startDeviceAuth(sampleCfg, async () => jsonRes({ device_code: 'd', user_code: 'u', verification_uri: 'http://evil.example.com/phish' })),
    (err: unknown) => err instanceof DeviceAuthError && /https/i.test(err.message)
  );
});

test('pollDeviceToken handles pending, slow_down backoff, and success', async () => {
  const slept: number[] = [];
  const responses = [
    () => jsonRes({ error: 'authorization_pending' }, 400),
    () => jsonRes({ error: 'slow_down' }, 400),
    () => jsonRes({ access_token: 'tok-abc', refresh_token: 'ref-xyz', expires_in: 3600, account: 'user@example.com' })
  ];
  const authResult = await pollDeviceToken(
    sampleCfg,
    { deviceCode: 'dev-123', userCode: 'ABCD-1234', verificationUri: 'https://auth.example.com/device', expiresAt: 100_000, intervalMs: 2_000 },
    {
      fetch: async () => responses.shift()!(),
      now: () => 1_000,
      sleep: async (ms) => {
        slept.push(ms);
      }
    }
  );
  assert.deepEqual(slept, [2_000, 2_000, 7_000]);
  assert.equal(authResult.accessToken, 'tok-abc');
  assert.equal(authResult.refreshToken, 'ref-xyz');
  assert.equal(authResult.expiresAt, 3_601_000);
  assert.equal(authResult.account, 'user@example.com');
});

test('pollDeviceToken handles access_denied, expired_token, and cancellation', async () => {
  const baseAuth = { deviceCode: 'd', userCode: 'u', verificationUri: 'https://auth.example.com/device', expiresAt: 100_000, intervalMs: 1_000 };
  const noSleep = async () => {};

  await assert.rejects(
    () => pollDeviceToken(sampleCfg, baseAuth, { fetch: async () => jsonRes({ error: 'access_denied' }, 400), now: () => 0, sleep: noSleep }),
    (err: unknown) => err instanceof DeviceAuthError && err.code === 'access_denied'
  );

  await assert.rejects(
    () => pollDeviceToken(sampleCfg, baseAuth, { fetch: async () => jsonRes({ error: 'expired_token' }, 400), now: () => 0, sleep: noSleep }),
    (err: unknown) => err instanceof DeviceAuthError && err.code === 'expired_token'
  );

  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    () => pollDeviceToken(sampleCfg, baseAuth, { signal: abort.signal, now: () => 0, sleep: noSleep }),
    (err: unknown) => err instanceof DeviceAuthError && err.code === 'cancelled'
  );
});

test('refreshAccessToken preserves existing refresh token when server omits it and flags invalid_grant', async () => {
  const next = await refreshAccessToken(sampleCfg, 'old-ref', async () => jsonRes({ access_token: 'new-tok', expires_in: 1200 }), 5_000);
  assert.equal(next.accessToken, 'new-tok');
  assert.equal(next.refreshToken, 'old-ref');
  assert.equal(next.expiresAt, 1_205_000);

  await assert.rejects(
    () => refreshAccessToken(sampleCfg, 'bad-ref', async () => jsonRes({ error: 'invalid_grant' }, 400)),
    (err: unknown) => err instanceof DeviceAuthError && err.invalidGrant
  );
});

test('Settings reads legacy plain API key strings and stores typed OAuth credentials without leaking tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-cred-test-'));
  writeFileSync(join(dir, 'secrets.json'), JSON.stringify({ opencode: plainCipher.encrypt('sk-legacy') }));
  const providers = [new OpenCodeProvider('opencode', sampleCfg)];
  const settings = new Settings(dir, plainCipher, undefined, () => providers.map((provider) => provider.meta));

  assert.equal(settings.getKey('opencode'), 'sk-legacy');
  assert.deepEqual(settings.getCredential('opencode'), { kind: 'apiKey', apiKey: 'sk-legacy' });
  assert.deepEqual(settings.public().authStatus.opencode, { connected: true, method: 'apiKey' });

  settings.setCredential('opencode', {
    kind: 'oauth',
    accessToken: 'oauth-access',
    refreshToken: 'oauth-refresh',
    expiresAt: Date.now() + 60_000,
    account: 'dev@example.com'
  });
  assert.equal(settings.getKey('opencode'), 'oauth-access');
  const pub = settings.public();
  assert.deepEqual(pub.authStatus.opencode, { connected: true, method: 'oauth', account: 'dev@example.com' });
  assert.ok(!JSON.stringify(pub).includes('oauth-access'));
  assert.ok(!JSON.stringify(pub).includes('oauth-refresh'));

  settings.setNeedsReauth('opencode', true);
  assert.equal(settings.public().authStatus.opencode.needsReauth, true);
});

test('ProviderRegistry performs single-flight token refresh for expiring OAuth credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-refresh-test-'));
  const provider = new OpenCodeProvider('opencode', sampleCfg);
  const settings = new Settings(dir, plainCipher, undefined, () => [provider.meta]);
  settings.setCredential('opencode', {
    kind: 'oauth',
    accessToken: 'expired-tok',
    refreshToken: 'ref-1',
    expiresAt: Date.now() - 1_000
  });

  let refreshCalls = 0;
  const seenAuth: (string | null)[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === sampleCfg.tokenUrl) {
      refreshCalls++;
      await new Promise((resolve) => setTimeout(resolve, 20));

      return jsonRes({ access_token: 'fresh-tok', refresh_token: 'ref-2', expires_in: 3600 });
    }

    seenAuth.push(new Headers(init?.headers).get('authorization'));

    // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
    return jsonRes({ data: [{ id: 'model-a' }] });
  };

  const registry = new ProviderRegistry(settings, { providers: [provider], fetch: mockFetch });
  const [first, second] = await Promise.all([registry.listModels('opencode'), registry.listModels('opencode')]);

  assert.equal(refreshCalls, 1);
  assert.equal(first[0].id, 'model-a');
  assert.equal(second[0].id, 'model-a');
  assert.deepEqual(seenAuth, ['Bearer fresh-tok', 'Bearer fresh-tok']);
  assert.equal(settings.getKey('opencode'), 'fresh-tok');
  const savedCred = settings.getCredential('opencode');
  assert.equal(savedCred?.kind === 'oauth' ? savedCred.refreshToken : undefined, 'ref-2');
});

test('ProviderAuthManager drives full device-code flow, saves tokens, loads models, and opens safe URLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-authmgr-test-'));
  const provider = new OpenCodeProvider('opencode', sampleCfg);
  const settings = new Settings(dir, plainCipher, undefined, () => [provider.meta]);
  const opened: string[] = [];
  const events: ProviderAuthState[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === sampleCfg.deviceAuthorizationUrl) {
      return jsonRes({ device_code: 'd1', user_code: 'WXYZ-9999', verification_uri: 'https://auth.example.com/device', expires_in: 300, interval: 1 });
    }

    if (url === sampleCfg.tokenUrl) {
      return jsonRes({ access_token: 'mgr-tok', refresh_token: 'mgr-ref', expires_in: 3600, account: 'me@example.com' });
    }

    // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
    return jsonRes({ data: [{ id: 'opencode-model-1' }] });
  };

  const registry = new ProviderRegistry(settings, { providers: [provider], fetch: mockFetch });
  const mgr = new ProviderAuthManager(settings, registry, {
    fetch: mockFetch,
    openExternal: (url) => opened.push(url),
    pollOptions: { sleep: async () => {} }
  });

  const done = new Promise<void>((resolve) => {
    mgr.onStateChange((st) => {
      events.push(st);
      if (st.status === 'authorized') {
        resolve();
      }
    });
  });

  const pending = await mgr.startDeviceAuth('opencode');
  assert.equal(pending.status, 'pending');
  if (pending.status === 'pending') {
    assert.equal(pending.userCode, 'WXYZ-9999');
  }

  mgr.openAuthUrl('opencode');
  assert.deepEqual(opened, ['https://auth.example.com/device']);

  await done;
  assert.equal(settings.getKey('opencode'), 'mgr-tok');
  assert.deepEqual(
    settings.public().models.map((model) => model.id),
    ['opencode-model-1']
  );
  assert.deepEqual(
    events.map((e) => e.status),
    ['pending', 'authorized']
  );
});

test('createOpenCodeDeviceFlow uses Console JSON endpoints, resolves /console/device, and canonicalizes console.opencode.ai', async () => {
  const cfg = createOpenCodeDeviceFlow('opencode-go');
  assert.equal(cfg.deviceAuthorizationUrl, 'https://opencode.ai/console/auth/device/code');
  assert.equal(cfg.tokenUrl, 'https://opencode.ai/console/auth/device/token');
  assert.equal(cfg.clientId, 'opencode-cli');
  assert.equal(cfg.encoding, 'json');
  assert.deepEqual(cfg.extraDeviceParams, { supports_org_scope: true });

  assert.equal(
    resolveOpenCodeVerificationUrl('https://opencode.ai/console', '/console/device?user_code=AB12-CD34'),
    'https://opencode.ai/console/device?user_code=AB12-CD34'
  );
  assert.equal(
    resolveOpenCodeVerificationUrl('https://opencode.ai/console', 'https://console.opencode.ai/device?user_code=AB12-CD34'),
    'https://opencode.ai/console/device?user_code=AB12-CD34'
  );

  const seen: { url: string; contentType: string | null; body: string }[] = [];
  const auth = await startDeviceAuth(cfg, async (input, init) => {
    seen.push({
      url: String(input),
      contentType: new Headers(init?.headers).get('content-type'),
      body: String(init?.body ?? '')
    });

    return jsonRes({
      device_code: 'dc_live',
      user_code: 'EF56-GH78',
      verification_uri_complete: '/console/device?user_code=EF56-GH78&client_id=opencode-cli',
      expires_in: 600,
      interval: 5
    });
  });
  assert.equal(seen[0].url, 'https://opencode.ai/console/auth/device/code');
  assert.equal(seen[0].contentType, 'application/json');
  assert.deepEqual(JSON.parse(seen[0].body), { client_id: 'opencode-cli', supports_org_scope: true });
  assert.equal(auth.verificationUri, 'https://opencode.ai/console/device');
  assert.equal(auth.verificationUriComplete, 'https://opencode.ai/console/device?user_code=EF56-GH78&client_id=opencode-cli');
});

test('OpenRouterProvider puts pkce first and apiKey second and builds valid PKCE S256 URL', () => {
  const provider = new OpenRouterProvider();
  assert.deepEqual(
    provider.meta.auth.map((authMethod) => authMethod.kind),
    ['pkce', 'apiKey']
  );
  const { verifier, challenge, method } = generatePkcePair();
  assert.equal(method, 'S256');
  assert.ok(verifier.length >= 43);
  assert.notEqual(verifier, challenge);

  const cfg = createOpenRouterPkceFlow();
  const authUrl = new URL(buildPkceAuthorizeUrl(cfg, 'http://127.0.0.1:54321/callback', challenge));
  assert.equal(authUrl.origin, 'https://openrouter.ai');
  assert.equal(authUrl.pathname, '/auth');
  assert.equal(authUrl.searchParams.get('callback_url'), 'http://127.0.0.1:54321/callback');
  assert.equal(authUrl.searchParams.get('code_challenge'), challenge);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
});

test('exchangePkceCode exchanges OpenRouter code for API key and user_id', async () => {
  const seen: { url: string; body: Record<string, unknown> }[] = [];
  const cfg = createOpenRouterPkceFlow();
  const tokens = await exchangePkceCode(cfg, 'auth-code-1', 'verifier-1', {
    callbackUrl: 'http://127.0.0.1:54321/callback',
    fetchFn: async (input, init) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });

      return jsonRes({ key: 'sk-or-v1-issued', user_id: 'user_42' });
    }
  });
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/auth/keys');
  assert.deepEqual(seen[0].body, {
    code: 'auth-code-1',
    code_verifier: 'verifier-1',
    code_challenge_method: 'S256'
  });
  assert.equal(tokens.accessToken, 'sk-or-v1-issued');
  assert.equal(tokens.account, 'user_42');
});

test('listenForPkceCallback receives authorization code and closes cleanly', async () => {
  const listener = await listenForPkceCallback({ timeoutMs: 5_000 });
  try {
    const resp = await fetch(`${listener.callbackUrl}?code=hello-pkce`);
    assert.equal(resp.status, 200);
    const code = await listener.result;
    assert.equal(code, 'hello-pkce');
  } finally {
    listener.close();
  }
});

test('ProviderAuthManager drives OpenRouter PKCE flow through callback to saved credential', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-openrouter-pkce-test-'));
  const provider = new OpenRouterProvider();
  const settings = new Settings(dir, plainCipher, undefined, () => [provider.meta]);
  const events: ProviderAuthState[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://openrouter.ai/api/v1/auth/keys') {
      return jsonRes({ key: 'sk-or-v1-live', user_id: 'or_user_1' });
    }

    if (url === 'https://openrouter.ai/api/v1/models') {
      // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
      return jsonRes({ data: [{ id: 'anthropic/claude-sonnet-4' }] });
    }

    // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
    return jsonRes({ data: { limit: 10, limit_remaining: 10 } });
  };

  const registry = new ProviderRegistry(settings, { providers: [provider], fetch: mockFetch });
  const mgr = new ProviderAuthManager(settings, registry, { fetch: mockFetch });

  const done = new Promise<void>((resolve) => {
    mgr.onStateChange((st) => {
      events.push(st);
      if (st.status === 'authorized') {
        resolve();
      }
    });
  });

  const pending = await mgr.startDeviceAuth('openrouter');
  assert.equal(pending.status, 'pending');
  if (pending.status !== 'pending') {
    return;
  }

  assert.equal(pending.userCode, undefined);
  const callbackUrl = new URL(pending.verificationUriComplete!).searchParams.get('callback_url')!;
  const cbRes = await fetch(`${callbackUrl}?code=cb-code-123`);
  assert.equal(cbRes.status, 200);

  await done;
  assert.equal(settings.getKey('openrouter'), 'sk-or-v1-live');
  assert.deepEqual(settings.public().authStatus.openrouter, { connected: true, method: 'oauth', account: 'or_user_1' });
  assert.deepEqual(
    settings.public().models.map((model) => model.id),
    ['anthropic/claude-sonnet-4']
  );
  assert.deepEqual(
    events.map((e) => e.status),
    ['pending', 'authorized']
  );
});
