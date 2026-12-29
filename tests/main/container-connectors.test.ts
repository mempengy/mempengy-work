// Connectors through the gateway: what they were added with and signed in with is put on the request by the control plane, renewed as
// it runs out, and sent to the connector's own origin only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { createStoredSecrets, type ConnectorSignIn } from '@mempengy/core/container/control/stored-secrets';
import { gatewayUrl } from '@mempengy/core/container/protocol';
import { joinContainer, listen, startControlPlane, testCipher } from '../support/control-plane';
import { fieldOf } from '../support/field';

/** A connector and the server that signs people in to it, at one address. */
async function startConnector() {
  const calls: { url: string; headers: IncomingMessage['headers'] }[] = [];
  const grants: Record<string, string>[] = [];
  const state = { accepted: new Set<string>(), issued: 0, refused: undefined as string | undefined };
  const server = await listen((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      const origin = `http://${incoming.headers.host}`;
      const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
        response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
      const path = incoming.url!.split('?')[0];
      if (path.startsWith('/.well-known/oauth-protected-resource')) {
        return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
      }

      if (path.startsWith('/.well-known/')) {
        return json(200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
          code_challenge_methods_supported: ['S256']
        });
      }

      if (path === '/token') {
        const form = Object.fromEntries(new URLSearchParams(body));
        grants.push(form);
        if (state.refused) {
          return json(400, { error: state.refused });
        }

        const token = `token-number-${++state.issued}`;
        state.accepted.add(token);

        return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, refresh_token: `refresh-${state.issued}` });
      }

      calls.push({ url: incoming.url!, headers: incoming.headers });
      const token = incoming.headers.authorization?.replace('Bearer ', '');
      if (incoming.headers['x-team-key'] || (token && state.accepted.has(token)) || token?.startsWith('Basic ')) {
        return json(200, { ok: true, echo: incoming.headers.authorization });
      }

      return json(401, { error: 'invalid_token' }, { 'www-authenticate': 'Bearer' });
    });
  });

  return { ...server, calls, grants, state };
}

async function setUp(database: string, entry: (url: string) => object, signIn?: ConnectorSignIn) {
  const connector = await startConnector();
  const plane = await startControlPlane(database);
  await plane.documents.update('alice', (files) => {
    files.write('/documents/mcp.json', JSON.stringify({ mcpServers: { tracker: entry(connector.url) } }));
    if (signIn) {
      files.write('/documents/mcp-oauth.json', testCipher.encrypt(JSON.stringify({ tracker: signIn })));
    }
  });
  const alice = await joinContainer(plane, 'alice');
  const ask = async (target = `${connector.url}/mcp`, id = 'tracker', headers: Record<string, string> = {}) => {
    const path = new URL(gatewayUrl(plane.url, 'connector', id, target)).pathname;
    const answer = await fetch(`${plane.url}${path}`, {
      method: 'POST',
      headers: { ...alice.headers, 'content-type': 'application/json', ...headers },
      body: '{"jsonrpc":"2.0"}'
    });

    return { status: answer.status, text: await answer.text() };
  };

  const stored = createStoredSecrets(plane.documents, testCipher);

  return { connector, plane, ask, saved: () => stored.connectorSignIn('alice', 'tracker') };
}

const SIGNED_IN = { clientInfo: { client_id: 'registered' }, tokens: { access_token: 'token-run-out', token_type: 'Bearer', refresh_token: 'refresh-0' } };

test('the headers a connector was added with are put on, and the container’s own are not passed', async () => {
  const { connector, ask } = await setUp('connector-headers', (url) => ({ url: `${url}/mcp`, headers: { 'X-Team-Key': 'team-secret-value' } }));
  const answer = await ask(undefined, 'tracker', { cookie: 'mine=1', 'x-api-key': 'from-container' });
  assert.equal(answer.status, 200);
  const [call] = connector.calls;
  assert.equal(call.headers['x-team-key'], 'team-secret-value');
  assert.deepEqual([call.headers.cookie, call.headers['x-api-key'], call.headers.authorization], [undefined, undefined, undefined]);
});

test('a user name and password in the address sign in, without the container knowing them', async () => {
  const { connector, ask } = await setUp('connector-basic', (url) => ({ url: `${url.replace('//', '//robot:p%40ss-word@')}/mcp` }));
  const answer = await ask();
  assert.equal(answer.status, 200);
  assert.equal(connector.calls[0].headers.authorization, `Basic ${Buffer.from('robot:p@ss-word').toString('base64')}`);
  assert.doesNotMatch(answer.text, /cm9ib3Q6cEBzcy13b3Jk/);
});

test('a sign-in the connector refuses is renewed once, saved, and the request sent again', async () => {
  const { connector, ask, saved } = await setUp('connector-oauth', (url) => ({ url: `${url}/mcp`, auth: { type: 'oauth' } }), SIGNED_IN);
  const answers = await Promise.all([ask(), ask(), ask()]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200, 200]
  );
  assert.equal(connector.grants.length, 1);
  assert.deepEqual([connector.grants[0].grant_type, connector.grants[0].refresh_token], ['refresh_token', 'refresh-0']);
  const tokens = await fieldOf(saved(), 'tokens');
  assert.equal((tokens as { refresh_token: string }).refresh_token, 'refresh-1');
  assert.ok(
    answers.every((answer) => !answer.text.includes('token-number')),
    'the token is not echoed back'
  );
});

test('a sign-in that is over is cleared and the refusal passed on', async () => {
  const { connector, ask, saved } = await setUp('connector-over', (url) => ({ url: `${url}/mcp`, auth: { type: 'oauth' } }), SIGNED_IN);
  connector.state.refused = 'invalid_grant';
  assert.equal(await fieldOf(ask(), 'status'), 401);
  assert.equal(await fieldOf(saved(), 'tokens'), undefined);
  assert.equal(((await fieldOf(saved(), 'clientInfo')) as { client_id: string }).client_id, 'registered');
});

test('a connector signed in to as this server’s client gets a token, keeps it, and gets a new one when refused', async () => {
  const { connector, ask } = await setUp('connector-client', (url) => ({
    url: `${url}/mcp`,
    auth: { type: 'client_credentials', clientId: 'this-server', clientSecret: 'the-client-secret' }
  }));
  assert.equal(await fieldOf(ask(), 'status'), 200);
  assert.equal(await fieldOf(ask(), 'status'), 200);
  assert.equal(connector.grants.length, 1);
  assert.equal(connector.grants[0].grant_type, 'client_credentials');
  connector.state.accepted.clear();
  assert.equal(await fieldOf(ask(), 'status'), 200);
  assert.equal(connector.grants.length, 2);
});

test('nothing of a connector goes to another origin, whatever the address says', async () => {
  const { connector, ask } = await setUp('connector-origin', (url) => ({ url: `${url}/mcp`, headers: { 'X-Team-Key': 'team-secret-value' } }));
  const other = await startConnector();
  const port = Number(new URL(connector.url).port);
  for (const target of [`${other.url}/mcp`, `http://localhost:${port}/mcp`, `https://127.0.0.1:${port}/mcp`, `http://127.0.0.1.:${port + 1}/mcp`]) {
    assert.equal(await fieldOf(ask(target), 'status'), 403, target);
  }

  assert.equal(await fieldOf(ask(undefined, 'no-such-connector'), 'status'), 403);
  assert.equal(other.calls.length + connector.calls.length, 0);
});
