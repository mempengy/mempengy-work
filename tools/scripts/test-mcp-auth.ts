import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpManager } from '@mempengy/core/agent/mcp/mcp';

let bad = 0;
const ok = (isPassing: boolean, label: string) => {
  console.log((isPassing ? 'ok   ' : 'FAIL ') + label);

  return isPassing || bad++;
};

// --- A mock MCP server over HTTP with a full OAuth 2.1 authorization server (DCR + PKCE + rotating refresh + client_credentials). ---
const state = {
  challenge: '',
  code: 'code-1',
  issued: 0,
  refreshes: 0,
  registered: 0,
  tokens: new Set<string>(),
  refresh: 'r1',
  usedRefresh: new Set<string>(),
  redirect: ''
};
type Reply = (payload: unknown, code?: number) => ServerResponse;

/** The discovery documents and dynamic client registration. Returns undefined for any other path. */
function serveDiscovery(url: URL, body: string, json: Reply) {
  if (url.pathname === '/.well-known/oauth-protected-resource/mcp' || url.pathname === '/.well-known/oauth-protected-resource') {
    return json({ resource: `${base}/mcp`, authorization_servers: [base] });
  }

  if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
    return json({
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic']
    });
  }

  if (url.pathname === '/register') {
    state.registered++;

    return json({ ...JSON.parse(body), client_id: 'dyn-client' }, 201);
  }

  return undefined;
}

function authorize(url: URL, response: ServerResponse) {
  state.challenge = url.searchParams.get('code_challenge')!;
  state.redirect = url.searchParams.get('redirect_uri')!;
  const to = new URL(state.redirect);
  to.searchParams.set('code', state.code);
  to.searchParams.set('state', url.searchParams.get('state') ?? '');

  return response.writeHead(302, { location: to.toString() }).end();
}

function issue() {
  const token = `tok-${++state.issued}`;
  state.tokens.add(token);

  return token;
}

function exchangeCode(params: URLSearchParams, json: Reply) {
  const isPkceValid = createHash('sha256').update(params.get('code_verifier')!).digest('base64url') === state.challenge;
  if (params.get('code') !== state.code || !isPkceValid) {
    return json({ error: 'invalid_grant' }, 400);
  }

  return json({ access_token: issue(), token_type: 'Bearer', refresh_token: state.refresh, expires_in: 3600 });
}

function rotateRefreshToken(params: URLSearchParams, json: Reply) {
  const rt = params.get('refresh_token') ?? '';
  if (state.usedRefresh.has(rt)) {
    return json({ error: 'invalid_grant', error_description: 'Refresh token reuse detected' }, 400);
  }

  if (rt !== state.refresh) {
    return json({ error: 'invalid_grant', error_description: 'Invalid refresh token' }, 400);
  }

  state.usedRefresh.add(rt);
  state.refresh = `r${++state.refreshes + 1}`;

  return json({ access_token: issue(), token_type: 'Bearer', refresh_token: state.refresh, expires_in: 3600 });
}

function grantClient(params: URLSearchParams, authorization: string | undefined, json: Reply) {
  const basic = authorization
    ? Buffer.from(authorization.replace('Basic ', ''), 'base64').toString()
    : `${params.get('client_id')}:${params.get('client_secret')}`;

  return basic === 'svc:s3cret' ? json({ access_token: issue(), token_type: 'Bearer', expires_in: 3600 }) : json({ error: 'invalid_client' }, 401);
}

function serveToken(params: URLSearchParams, authorization: string | undefined, json: Reply) {
  if (params.get('grant_type') === 'authorization_code') {
    return exchangeCode(params, json);
  }

  if (params.get('grant_type') === 'refresh_token') {
    return rotateRefreshToken(params, json);
  }

  if (params.get('grant_type') === 'client_credentials') {
    return grantClient(params, authorization, json);
  }

  return json({ error: 'unsupported_grant_type' }, 400);
}

/** What the MCP server answers to one JSON-RPC method. */
function rpcResult(rpc: { method: string; params: { protocolVersion?: string } }, bearer: string | undefined) {
  if (rpc.method === 'initialize') {
    return { protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'm', version: '1' } };
  }

  if (rpc.method === 'tools/list') {
    return { tools: [{ name: 'whoami', description: 'x', inputSchema: { type: 'object', properties: {} } }] };
  }

  return rpc.method === 'tools/call' ? { content: [{ type: 'text', text: `authed:${bearer}` }] } : {};
}

function serveMcp(authorization: string | undefined, body: string, response: ServerResponse, json: Reply) {
  const bearer = authorization?.replace(/^Bearer /, '');
  const isValid = bearer === 'static-token' || (bearer && state.tokens.has(bearer));
  if (!isValid) {
    return response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end();
  }

  if (!body) {
    return response.writeHead(405).end();
  }

  const rpc = JSON.parse(body);
  if (rpc.id === undefined) {
    return response.writeHead(202).end();
  }

  return json({ jsonrpc: '2.0', id: rpc.id, result: rpcResult(rpc, bearer) });
}

const srv = createServer(async (req, response) => {
  const body = await new Promise<string>((done) => {
    let received = '';
    req.on('data', (chunk) => (received += chunk));
    req.on('end', () => done(received));
  });
  const url = new URL(req.url!, base);
  const json: Reply = (payload, code = 200) => response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
  if (serveDiscovery(url, body, json)) {
    return;
  }

  if (url.pathname === '/authorize') {
    return authorize(url, response);
  }

  if (url.pathname === '/token') {
    return serveToken(new URLSearchParams(body), req.headers.authorization, json);
  }

  if (url.pathname === '/mcp') {
    return serveMcp(req.headers.authorization, body, response, json);
  }

  response.writeHead(404).end();
});
await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

const dir = mkdtempSync(join(tmpdir(), 'mcpauth-'));
const cfile = join(dir, 'mcp.json');
const cipher = {
  available: () => true,
  encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
  decrypt: (encoded: string) => Buffer.from(encoded, 'base64').toString()
};
const free = await new Promise<number>((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const port = (probe.address() as AddressInfo).port;
    probe.close(() => done(port));
  });
});
// The "browser": follows the authorization URL, which redirects to the loopback listener.
let opened = '';
let hold = false; // when set, the "browser" does not follow the sign-in link
const open = (url: string) => {
  opened = url;
  if (!hold) {
    void fetch(url).catch(() => {});
  }
};

const mk = () => new McpManager(cfile, { cipher, open, port: free });

// 1. Bearer token header
let manager = mk();
let statuses = await manager.save('static', { target: `${base}/mcp`, secrets: [], auth: { type: 'bearer', token: 'static-token' } });
ok(statuses[0].ok === true && statuses[0].auth === 'header', 'bearer token connects');
ok(JSON.stringify(statuses).includes('static-token') === false, 'token value not sent to the interface');
const wrong = await manager.save('wrongtok', { target: `${base}/mcp`, secrets: [], auth: { type: 'bearer', token: 'nope' } });
const wrongStatus = wrong.find((status) => status.name === 'wrongtok')!;
ok(wrongStatus.ok === false && /refused access/i.test(wrongStatus.error ?? ''), `bad token gives a readable error: ${wrongStatus.error?.slice(0, 60)}`);
await manager.remove('wrongtok');

// 2. OAuth: loads without opening a browser, reports needsSignIn
statuses = await manager.save('oauth', { target: `${base}/mcp`, secrets: [], auth: { type: 'oauth' } });
let oauthStatus = statuses.find((status) => status.name === 'oauth')!;
ok(
  oauthStatus.ok === false && oauthStatus.needsSignIn === true && !oauthStatus.error && opened === '',
  'oauth server asks for sign-in without opening a browser'
);
// 3. Sign in
statuses = await manager.signIn('oauth');
oauthStatus = statuses.find((status) => status.name === 'oauth')!;
ok(opened.startsWith(`${base}/authorize`) && opened.includes('code_challenge_method=S256'), 'opened the authorization page with PKCE');
ok(oauthStatus.ok === true && oauthStatus.signedIn === true && oauthStatus.tools[0] === 'oauth_whoami', 'signed in and tools loaded');
ok(state.registered === 1, 'registered the client dynamically');
const tools = await manager.tools();
const who = tools.find((tool) => tool.name === 'oauth_whoami');
ok(String(JSON.stringify(await who!.invoke({}))).includes('authed:tok-'), 'tool call carries the access token');
// 4. Persisted encrypted, survives restart, no new sign-in
const raw = readFileSync(join(dir, 'mcp-oauth.json'), 'utf8');
ok(!raw.includes('tok-') && Buffer.from(raw, 'base64').toString().includes('tok-'), 'tokens stored only in the encrypted file');
ok(!readFileSync(cfile, 'utf8').includes('tok-'), 'tokens not in mcp.json');
await manager.close();
opened = '';
manager = mk();
statuses = await manager.list();
ok(statuses.find((status) => status.name === 'oauth')?.ok === true && opened === '', 'after restart: connected with saved tokens');
// 5. Refresh when the access token is revoked
state.tokens.clear();
await manager.reconnect();
statuses = await manager.list();
ok(statuses.find((status) => status.name === 'oauth')?.ok === true && state.issued >= 2, 'expired token is refreshed silently');
// 5b. Concurrent tool calls on expired access token share one refresh (no refresh token reuse)
const refreshesBefore = state.refreshes;
state.tokens.clear();
const toolsNow = await manager.tools();
const whoNow = toolsNow.find((tool) => tool.name === 'oauth_whoami')!;
const [rA, rB] = await Promise.all([whoNow.invoke({}), whoNow.invoke({})]);
ok(JSON.stringify(rA).includes('authed:tok-') && JSON.stringify(rB).includes('authed:tok-'), 'concurrent tool calls succeed after token expiry');
ok(state.refreshes === refreshesBefore + 1, 'concurrent 401s trigger only one refresh');
// 5c. Dead refresh token clears tokens, reports needsSignIn, and allows clean re-sign-in
state.tokens.clear();
state.refresh = 'revoked-on-server';
await manager.reconnect();
statuses = await manager.list();
oauthStatus = statuses.find((status) => status.name === 'oauth')!;
ok(oauthStatus.ok === false && oauthStatus.needsSignIn === true && oauthStatus.signedIn === false, 'dead refresh token clears tokens and asks for sign-in');
statuses = await manager.signIn('oauth');
oauthStatus = statuses.find((status) => status.name === 'oauth')!;
ok(oauthStatus.ok === true && oauthStatus.signedIn === true, 'sign-in recovers cleanly after dead refresh token');
// 6. Sign out
statuses = await manager.signOut('oauth');
oauthStatus = statuses.find((status) => status.name === 'oauth')!;
ok(oauthStatus.signedIn === false && oauthStatus.needsSignIn === true, 'sign out forgets tokens');
// 7. Wrong state is rejected
hold = true;
const stateless = mk();
const pendingSignIn = stateless.signIn('oauth');
await new Promise((done) => setTimeout(done, 300));
const response = await fetch(`http://127.0.0.1:${free}/callback?code=evil&state=wrong`).catch(() => undefined);
ok(response?.status === 400, 'callback with a wrong state is rejected');
// let the real one through to finish
await fetch(opened).catch(() => {});
await pendingSignIn.catch(() => {});
await stateless.close();

// 8. Client credentials
await manager.remove('oauth');
statuses = await manager.save('svc', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: 'svc', clientSecret: 's3cret' } });
ok(
  statuses.find((status) => status.name === 'svc')?.ok === true && statuses.find((status) => status.name === 'svc')?.auth === 'client_credentials',
  'client credentials connect'
);
ok(JSON.stringify(statuses).includes('s3cret') === false, 'client secret not sent to the interface');
statuses = await manager.save('svcbad', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: 'svc', clientSecret: 'wrong' } });
ok(statuses.find((status) => status.name === 'svcbad')?.ok === false, 'wrong client secret fails');
ok(
  (await manager.save('x', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: '', clientSecret: '' } }).catch(() => 'rej')) ===
    'rej',
  'client credentials need both values'
);

await manager.close();
srv.close();
process.exit(bad ? 1 : 0);
