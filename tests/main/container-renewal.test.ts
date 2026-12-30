// Sign-ins are renewed by the control plane with the providers' own code: once for all requests that wait, also when two servers do it
// at once, and a request the vendor refused is sent again only when it can be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIChatGptProvider } from '@mempengy/core/agent/providers/openai-chatgpt';
import { UserDocuments } from '@mempengy/core/container/control/documents';
import type { GatewayRequest } from '@mempengy/core/container/control/gateway';
import { ProviderSecrets } from '@mempengy/core/container/control/provider-secrets';
import type { OutgoingHttpHeaders } from 'node:http';
import { mainFeatures } from '@mempengy/features/main';
import { Renewals } from '@mempengy/core/container/control/renewals';
import { createStoredSecrets } from '@mempengy/core/container/control/stored-secrets';
import { mutateUserSettings, openSettingsFromRows } from '@mempengy/core/container/control/user-settings';
import { gatewayUrl, type ContainerSetup } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import type { ProviderCredential } from '@mempengy/core/settings';
import { joinContainer, listen, startControlPlane, testCipher } from '../support/control-plane';
import { fieldOf } from '../support/field';

type OAuth = Extract<ProviderCredential, { kind: 'oauth' }>;

/**
 * A stand-in for the token endpoint and the model API of the plan sign-in, reached through the real provider's own refresh code.
 * Each refresh token works once, as theirs do.
 */
async function startPlanVendor() {
  const refreshes: string[] = [];
  const calls: { token: string; body: string; headers: Record<string, unknown> }[] = [];
  let current = 1;
  const state = { rejected: new Set<string>(), refusal: undefined as string | undefined, delayMs: 50 };
  const signInFetch: typeof fetch = async (input, init) => {
    const address = String(input instanceof Request ? input.url : input);
    assert.match(address, /^https:\/\/auth\.openai\.com\//, 'the provider’s own token endpoint');
    const body = new URLSearchParams(String(init?.body));
    refreshes.push(body.get('refresh_token')!);
    await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    if (state.refusal || body.get('refresh_token') !== `refresh-${current}`) {
      return new Response(JSON.stringify({ error: state.refusal ?? 'invalid_grant' }), { status: 400 });
    }

    current++;

    return new Response(JSON.stringify({ access_token: `access-token-${current}`, refresh_token: `refresh-${current}`, expires_in: 3600 }));
  };

  return { refreshes, calls, state, signInFetch };
}

/** A provider a feature contributes, signed in to as the plan sign-in is: the same refresh code, at its own address. */
class PlanProvider extends OpenAIChatGptProvider {
  override readonly meta = { ...new OpenAIChatGptProvider().meta, id: 'plan' };
  constructor(readonly origins: readonly string[]) {
    super();
  }
}

async function setUp(database: string, credential: Partial<OAuth> = {}, maxBufferedBytes?: number) {
  const vendor = await startPlanVendor();
  const api = await listen((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      const token = String(incoming.headers.authorization).replace('Bearer ', '');
      vendor.calls.push({ token, body, headers: incoming.headers });
      response.writeHead(vendor.state.rejected.has(token) ? 401 : 200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  const provider = new PlanProvider([api.url]);
  const feature = { manifest: { ...mainFeatures[0].manifest, id: 'plan-feature' }, providers: () => [provider] };
  const plane = await startControlPlane(database, {
    fetch: vendor.signInFetch,
    features: [...mainFeatures, feature],
    gatewayLimits: { maxBufferedBytes }
  });
  const signIn: OAuth = {
    kind: 'oauth',
    accessToken: 'access-token-1',
    refreshToken: 'refresh-1',
    expiresAt: Date.now() + 3_600_000,
    clientId: 'app-client',
    ...credential
  };
  await mutateUserSettings({ documents: plane.documents, ownerId: 'alice', cipher: testCipher }, (settings) => void settings.setCredential('plan', signIn));
  const alice = await joinContainer(plane, 'alice');
  const stored = createStoredSecrets(plane.documents, testCipher);
  const saved = () => stored.providerCredential('alice', 'plan') as Promise<OAuth>;

  const path = new URL(gatewayUrl(plane.url, 'provider', 'plan', `${api.url}/v1/responses`)).pathname;
  const ask = async (init: RequestInit = {}) => {
    const answer = await fetch(`${plane.url}${path}`, { method: 'POST', body: '{"model":"m"}', ...init, headers: { ...alice.headers, ...init.headers } });

    return { status: answer.status, text: await answer.text() };
  };

  /** What another control-plane server on the same database would put on a request. */
  const otherServer = () => {
    const secrets = new ProviderSecrets({
      stored: createStoredSecrets(new UserDocuments(plane.appDb, testCipher), testCipher),
      renewals: new Renewals(plane.appDb),
      providers: [provider],
      signInFetch: vendor.signInFetch
    });

    return async (id = 'plan') => {
      const settings = openSettingsFromRows(await plane.documents.rows('alice'), testCipher);
      const request = { identity: { ownerId: 'alice' }, kind: 'provider', id, target: new URL(api.url), chatId: null } as GatewayRequest;
      const secret = await runAsOwner('alice', () => secrets.storedSecret(request, settings));
      const headers: OutgoingHttpHeaders = {};
      secret?.apply(headers);

      return headers.authorization;
    };
  };

  return { vendor, api, plane, alice, saved, stored, ask, otherServer };
}

const soon = () => ({ expiresAt: Date.now() + 1000 });

test('a sign-in that is running out is renewed once for all requests that wait, and saved', async () => {
  const { vendor, saved, ask } = await setUp('renewal', soon());
  const answers = await Promise.all([ask(), ask(), ask(), ask()]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200, 200, 200]
  );
  assert.deepEqual(vendor.refreshes, ['refresh-1']);
  assert.ok(vendor.calls.every((call) => call.token === 'access-token-2'));
  const credential = await saved();
  assert.deepEqual(
    [credential.accessToken, credential.refreshToken, credential.clientId, credential.needsReauth],
    ['access-token-2', 'refresh-2', 'app-client', false]
  );
});

test('two servers that find it running out at once use the refresh token once', async () => {
  const { vendor, saved, otherServer } = await setUp('renewal', soon());
  vendor.state.delayMs = 400;
  const servers = [otherServer(), otherServer(), otherServer()];
  const sent = await Promise.all(servers.map((server) => server()));
  assert.deepEqual(sent, ['Bearer access-token-2', 'Bearer access-token-2', 'Bearer access-token-2']);
  assert.deepEqual(vendor.refreshes, ['refresh-1']);
  assert.equal(await fieldOf(saved(), 'refreshToken'), 'refresh-2');
});

test('a refused request is renewed for and sent once more, and no more than once', async () => {
  const { vendor, ask } = await setUp('renewal');
  vendor.state.rejected.add('access-token-1');
  assert.equal(await fieldOf(ask(), 'status'), 200);
  assert.deepEqual(
    vendor.calls.map((call) => [call.token, call.body]),
    [
      ['access-token-1', '{"model":"m"}'],
      ['access-token-2', '{"model":"m"}']
    ]
  );
  vendor.calls.length = 0;
  vendor.state.rejected.add('access-token-2').add('access-token-3');
  assert.equal(await fieldOf(ask(), 'status'), 401);
  assert.deepEqual(
    vendor.calls.map((call) => call.token),
    ['access-token-2', 'access-token-3']
  );
  assert.equal(vendor.refreshes.length, 2);
});

test('requests refused at the same time renew once', async () => {
  const { vendor, ask } = await setUp('renewal');
  vendor.state.rejected.add('access-token-1');
  const answers = await Promise.all([ask(), ask(), ask()]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200, 200]
  );
  assert.deepEqual(vendor.refreshes, ['refresh-1']);
});

test('a provider that a feature contributes is offered to the container with its own origin', async () => {
  const { alice, api } = await setUp('renewal');
  const setup = await alice.value<ContainerSetup>('setup.read', []);
  assert.deepEqual(
    setup.providers.find((provider) => provider.id === 'plan'),
    { id: 'plan', isConnected: true, origins: [api.url] }
  );
});

test('a request whose body cannot be sent again is not, though the sign-in is renewed', async () => {
  const { vendor, saved, ask } = await setUp('renewal', {}, 1000);
  vendor.state.rejected.add('access-token-1');
  // Too large to be held, so it is passed on as it comes.
  const answer = await ask({ body: 'x'.repeat(200_000) });
  assert.equal(answer.status, 401);
  assert.equal(vendor.calls.length, 1);
  assert.equal(await fieldOf(saved(), 'accessToken'), 'access-token-2');
});

test('a sign-in the vendor has ended is marked so, and is not tried again for every request', async () => {
  const { vendor, saved, ask } = await setUp('renewal', soon());
  vendor.state.refusal = 'invalid_grant';
  await ask();
  await ask();
  assert.equal(vendor.refreshes.length, 1);
  assert.equal(await fieldOf(saved(), 'needsReauth'), true);
});

test('when the vendor cannot be asked, a sign-in still valid is used and one that ran out says so', async () => {
  const valid = await setUp('renewal', soon());
  valid.vendor.state.refusal = 'temporarily_unavailable';
  assert.equal(await fieldOf(valid.ask(), 'status'), 200);
  assert.equal(valid.vendor.calls[0].token, 'access-token-1');
  const expired = await setUp('renewal', { expiresAt: Date.now() - 1000 });
  expired.vendor.state.refusal = 'temporarily_unavailable';
  const answer = await expired.ask();
  assert.equal(answer.status, 503);
  assert.match(answer.text, /could not be renewed/);
});

test('a sign-in the person replaced while it was being renewed is kept', async () => {
  const { vendor, plane, saved, otherServer } = await setUp('renewal', soon());
  vendor.state.delayMs = 400;
  const sending = otherServer()();
  await new Promise((resolve) => setTimeout(resolve, 150));
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
    (settings) => void settings.setCredential('plan', { kind: 'apiKey', apiKey: 'typed-anew' })
  );
  assert.equal(await sending, 'Bearer typed-anew');
  assert.deepEqual(await saved(), { kind: 'apiKey', apiKey: 'typed-anew' });
});

test('each built-in sign-in is renewed by its own provider’s code', async () => {
  const { plane } = await setUp('renewal');
  const asked: string[] = [];
  const signInFetch: typeof fetch = async (input) => {
    asked.push(new URL(String(input instanceof Request ? input.url : input)).host);

    return new Response(JSON.stringify({ access_token: 'renewed', refresh_token: 'next', expires_in: 3600 }));
  };

  const stored = createStoredSecrets(plane.documents, testCipher);
  const secrets = new ProviderSecrets({ stored, renewals: new Renewals(plane.appDb), providers: [], signInFetch });
  for (const [id, host] of [
    ['openai-chatgpt', 'auth.openai.com'],
    ['opencode', 'opencode.ai']
  ]) {
    await mutateUserSettings(
      { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
      (settings) =>
        void settings.setCredential(id, {
          kind: 'oauth',
          accessToken: 'old',
          refreshToken: 'r',
          clientId: 'c',
          expiresAt: Date.now()
        })
    );
    const settings = openSettingsFromRows(await plane.documents.rows('alice'), testCipher);
    const request = { identity: { ownerId: 'alice' }, kind: 'provider', id, target: new URL('https://x.invalid'), chatId: null } as GatewayRequest;
    const secret = await runAsOwner('alice', () => secrets.storedSecret(request, settings));
    const headers: OutgoingHttpHeaders = {};
    secret!.apply(headers);
    assert.equal(headers.authorization, 'Bearer renewed');
    assert.equal(asked.pop(), host, id);
  }
});
