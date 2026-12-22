import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpManager } from '../src/main/agent/mcp';

let bad = 0;
const ok = (c: boolean, m: string) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);

  return c || bad++;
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
const srv = createServer(async (req, res) => {
  const body = await new Promise<string>((r) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => r(b));
  });
  const u = new URL(req.url!, base);
  const json = (o: unknown, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
  if (u.pathname === '/.well-known/oauth-protected-resource/mcp' || u.pathname === '/.well-known/oauth-protected-resource') {
    return json({ resource: `${base}/mcp`, authorization_servers: [base] });
  }

  if (u.pathname.startsWith('/.well-known/oauth-authorization-server')) {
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

  if (u.pathname === '/register') {
    state.registered++;

    return json({ ...JSON.parse(body), client_id: 'dyn-client' }, 201);
  }

  if (u.pathname === '/authorize') {
    state.challenge = u.searchParams.get('code_challenge')!;
    state.redirect = u.searchParams.get('redirect_uri')!;
    const to = new URL(state.redirect);
    to.searchParams.set('code', state.code);
    to.searchParams.set('state', u.searchParams.get('state') ?? '');

    return res.writeHead(302, { location: to.toString() }).end();
  }

  if (u.pathname === '/token') {
    const p = new URLSearchParams(body);
    const issue = () => {
      const t = `tok-${++state.issued}`;
      state.tokens.add(t);

      return t;
    };

    if (p.get('grant_type') === 'authorization_code') {
      const okPkce = createHash('sha256').update(p.get('code_verifier')!).digest('base64url') === state.challenge;
      if (p.get('code') !== state.code || !okPkce) {
        return json({ error: 'invalid_grant' }, 400);
      }

      return json({ access_token: issue(), token_type: 'Bearer', refresh_token: state.refresh, expires_in: 3600 });
    }

    if (p.get('grant_type') === 'refresh_token') {
      const rt = p.get('refresh_token') ?? '';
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

    if (p.get('grant_type') === 'client_credentials') {
      const basic = req.headers.authorization
        ? Buffer.from(req.headers.authorization.replace('Basic ', ''), 'base64').toString()
        : `${p.get('client_id')}:${p.get('client_secret')}`;

      return basic === 'svc:s3cret' ? json({ access_token: issue(), token_type: 'Bearer', expires_in: 3600 }) : json({ error: 'invalid_client' }, 401);
    }

    return json({ error: 'unsupported_grant_type' }, 400);
  }

  if (u.pathname === '/mcp') {
    const bearer = req.headers.authorization?.replace(/^Bearer /, '');
    const valid = bearer === 'static-token' || (bearer && state.tokens.has(bearer));
    if (!valid) {
      return res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end();
    }

    if (!body) {
      return res.writeHead(405).end();
    }

    const r = JSON.parse(body);
    if (r.id === undefined) {
      return res.writeHead(202).end();
    }

    const result =
      r.method === 'initialize'
        ? { protocolVersion: r.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'm', version: '1' } }
        : r.method === 'tools/list'
          ? { tools: [{ name: 'whoami', description: 'x', inputSchema: { type: 'object', properties: {} } }] }
          : r.method === 'tools/call'
            ? { content: [{ type: 'text', text: `authed:${bearer}` }] }
            : {};

    return json({ jsonrpc: '2.0', id: r.id, result });
  }

  res.writeHead(404).end();
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(srv.address() as any).port}`;

const dir = mkdtempSync(join(tmpdir(), 'mcpauth-'));
const cfile = join(dir, 'mcp.json');
const cipher = {
  available: () => true,
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (b: string) => Buffer.from(b, 'base64').toString()
};
const free = await new Promise<number>((r) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as any).port;
    s.close(() => r(p));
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
let m = mk();
let l = await m.save('static', { target: `${base}/mcp`, secrets: [], auth: { type: 'bearer', token: 'static-token' } });
ok(l[0].ok === true && l[0].auth === 'header', 'bearer token connects');
ok(JSON.stringify(l).includes('static-token') === false, 'token value not sent to the interface');
const wrong = await m.save('wrongtok', { target: `${base}/mcp`, secrets: [], auth: { type: 'bearer', token: 'nope' } });
const w = wrong.find((x) => x.name === 'wrongtok')!;
ok(w.ok === false && /refused access/i.test(w.error ?? ''), `bad token gives a readable error: ${w.error?.slice(0, 60)}`);
await m.remove('wrongtok');

// 2. OAuth: loads without opening a browser, reports needsSignIn
l = await m.save('oauth', { target: `${base}/mcp`, secrets: [], auth: { type: 'oauth' } });
let o = l.find((x) => x.name === 'oauth')!;
ok(o.ok === false && o.needsSignIn === true && !o.error && opened === '', 'oauth server asks for sign-in without opening a browser');
// 3. Sign in
l = await m.signIn('oauth');
o = l.find((x) => x.name === 'oauth')!;
ok(opened.startsWith(`${base}/authorize`) && opened.includes('code_challenge_method=S256'), 'opened the authorization page with PKCE');
ok(o.ok === true && o.signedIn === true && o.tools[0] === 'oauth_whoami', 'signed in and tools loaded');
ok(state.registered === 1, 'registered the client dynamically');
const tools = await m.tools();
const who = tools.find((t) => t.name === 'oauth_whoami');
ok(String(JSON.stringify(await who.invoke({}))).includes('authed:tok-'), 'tool call carries the access token');
// 4. Persisted encrypted, survives restart, no new sign-in
const raw = readFileSync(join(dir, 'mcp-oauth.json'), 'utf8');
ok(!raw.includes('tok-') && Buffer.from(raw, 'base64').toString().includes('tok-'), 'tokens stored only in the encrypted file');
ok(!readFileSync(cfile, 'utf8').includes('tok-'), 'tokens not in mcp.json');
await m.close();
opened = '';
m = mk();
l = await m.list();
ok(l.find((x) => x.name === 'oauth')?.ok === true && opened === '', 'after restart: connected with saved tokens');
// 5. Refresh when the access token is revoked
state.tokens.clear();
await m.reload();
l = await m.list();
ok(l.find((x) => x.name === 'oauth')?.ok === true && state.issued >= 2, 'expired token is refreshed silently');
// 5b. Concurrent tool calls on expired access token share one refresh (no refresh token reuse)
const refreshesBefore = state.refreshes;
state.tokens.clear();
const whoNow = (await m.tools()).find((t) => t.name === 'oauth_whoami')!;
const [rA, rB] = await Promise.all([whoNow.invoke({}), whoNow.invoke({})]);
ok(JSON.stringify(rA).includes('authed:tok-') && JSON.stringify(rB).includes('authed:tok-'), 'concurrent tool calls succeed after token expiry');
ok(state.refreshes === refreshesBefore + 1, 'concurrent 401s trigger only one refresh');
// 5c. Dead refresh token clears tokens, reports needsSignIn, and allows clean re-sign-in
state.tokens.clear();
state.refresh = 'revoked-on-server';
await m.reload();
l = await m.list();
o = l.find((x) => x.name === 'oauth')!;
ok(o.ok === false && o.needsSignIn === true && o.signedIn === false, 'dead refresh token clears tokens and asks for sign-in');
l = await m.signIn('oauth');
o = l.find((x) => x.name === 'oauth')!;
ok(o.ok === true && o.signedIn === true, 'sign-in recovers cleanly after dead refresh token');
// 6. Sign out
l = await m.signOut('oauth');
o = l.find((x) => x.name === 'oauth')!;
ok(o.signedIn === false && o.needsSignIn === true, 'sign out forgets tokens');
// 7. Wrong state is rejected
hold = true;
const stateless = mk();
const p = stateless.signIn('oauth');
await new Promise((r) => setTimeout(r, 300));
const res = await fetch(`http://127.0.0.1:${free}/callback?code=evil&state=wrong`).catch(() => undefined);
ok(res?.status === 400, 'callback with a wrong state is rejected');
// let the real one through to finish
await fetch(opened).catch(() => {});
await p.catch(() => {});
await stateless.close();

// 8. Client credentials
await m.remove('oauth');
l = await m.save('svc', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: 'svc', clientSecret: 's3cret' } });
ok(l.find((x) => x.name === 'svc')?.ok === true && l.find((x) => x.name === 'svc')?.auth === 'client_credentials', 'client credentials connect');
ok(JSON.stringify(l).includes('s3cret') === false, 'client secret not sent to the interface');
l = await m.save('svcbad', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: 'svc', clientSecret: 'wrong' } });
ok(l.find((x) => x.name === 'svcbad')?.ok === false, 'wrong client secret fails');
ok(
  (await m.save('x', { target: `${base}/mcp`, secrets: [], auth: { type: 'client_credentials', clientId: '', clientSecret: '' } }).catch(() => 'rej')) ===
    'rej',
  'client credentials need both values'
);

await m.close();
srv.close();
process.exit(bad ? 1 : 0);
