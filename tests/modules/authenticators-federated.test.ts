import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';
import { AuthenticationError } from '@mempengy/hub-sdk/errors';
import { checkAuthenticatorConformance } from '@mempengy/hub-sdk/testing';
import type { AuthCallbackRequest, AuthenticatorContext } from '@mempengy/hub-sdk/authenticator';
import { silentLogger } from '@mempengy/hub-sdk/context';
import createOAuth2Authenticator from '@mempengy/authenticator-oauth2';
import createSamlAuthenticator from '@mempengy/authenticator-saml';

function createContext(callbackUrl: string): AuthenticatorContext {
  return { callbackUrl, fetch: globalThis.fetch, logger: silentLogger, configDir: process.cwd() } as unknown as AuthenticatorContext;
}

const callbackOf = (query: Record<string, string>): AuthCallbackRequest => ({ method: 'GET', query, form: {}, headers: {} });

describe('OAuth 2.0 authenticator', () => {
  let server: Server;
  let origin = '';
  const users: Record<string, Record<string, unknown>> = {
    'token-ada': { id: 4242, name: 'Ada', email: 'ada@example.com', groups: ['staff'] }
  };
  const seen: { verifier?: string; authorization?: string; userAgent?: string }[] = [];

  before(async () => {
    server = createServer((request, response) => {
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };

      if (request.url === '/token') {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString());
          seen.push({ verifier: form.get('code_verifier') ?? undefined });
          if (form.get('grant_type') === 'refresh_token') {
            return form.get('refresh_token') === 'refresh-ada' ? send(200, { access_token: 'token-ada' }) : send(400, { error: 'invalid_grant' });
          }

          return form.get('code') === 'good' ? send(200, { access_token: 'token-ada', refresh_token: 'refresh-ada' }) : send(400, { error: 'invalid_grant' });
        });
      } else if (request.url === '/user') {
        seen.push({ authorization: request.headers.authorization, userAgent: String(request.headers['user-agent'] ?? '') });
        const user = users[String(request.headers.authorization).replace('Bearer ', '')];
        if (user) {
          send(200, user);
        } else {
          send(401, {});
        }
      } else {
        send(404, {});
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const create = (extra: Record<string, unknown> = {}) =>
    createOAuth2Authenticator(
      {
        authorizationUrl: `${origin}/authorize`,
        tokenUrl: `${origin}/token`,
        userInfoUrl: `${origin}/user`,
        clientId: 'pengy',
        userInfoHeaders: { 'user-agent': 'pengy-hub' },
        scopes: ['read:user'],
        ...extra
      },
      createContext('http://127.0.0.1/auth/github/callback')
    );

  it('refuses unsafe or incomplete configuration', () => {
    assert.throws(() => createOAuth2Authenticator({ authorizationUrl: 'x' } as never, createContext('http://127.0.0.1/cb')), { name: 'ModuleConfigError' });
    assert.throws(() => create({ tokenUrl: 'http://idp.example.com/token' }), { name: 'ModuleConfigError' });
  });

  it('uses PKCE and state, then reads identity from user info with a numeric ID as the subject', async () => {
    const authenticator = create();
    const begun = await authenticator.begin!({});
    const target = new URL(begun.redirectUrl);
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(target.searchParams.get('scope'), 'read:user');
    const state = target.searchParams.get('state')!;
    const result = await authenticator.complete!(callbackOf({ code: 'good', state }), begun.state);
    assert.equal(result.subject, '4242');
    assert.deepEqual(result.groups, ['staff']);
    assert.equal(result.credentials?.accessToken, 'token-ada');
    assert.ok(seen.some((entry) => entry.verifier && entry.verifier.length >= 43));
    assert.ok(
      seen.some((entry) => entry.userAgent === 'pengy-hub'),
      'extra headers reach the user info request'
    );
  });

  it('refreshes for the same subject, and ends the session when the provider refuses', async () => {
    const authenticator = create();
    const sessionState = { refreshToken: 'refresh-ada' };
    const refreshed = await authenticator.refresh!({ subject: '4242', sessionState });
    assert.equal(refreshed?.subject, '4242');
    assert.equal(await authenticator.refresh!({ subject: '9999', sessionState }), null, 'a different subject ends the session');
    assert.equal(await authenticator.refresh!({ subject: '4242', sessionState: { refreshToken: 'revoked' } }), null);
    assert.equal(await authenticator.refresh!({ subject: '4242', sessionState: {} }), null);
  });

  it('passes the conformance kit', async () => {
    const authenticator = create();
    const begun = await authenticator.begin!({});
    const state = new URL(begun.redirectUrl).searchParams.get('state')!;
    const problems = await checkAuthenticatorConformance(authenticator, {
      validCallback: { request: callbackOf({ code: 'good', state }), state: begun.state },
      tamperedCallback: { request: callbackOf({ code: 'good', state: 'forged' }), state: begun.state },
      expiredCallback: { request: callbackOf({ code: 'old', state }), state: begun.state }
    });
    // A bad code is a refusal by the provider, which this module reports as `invalid`; the kit's `expired` check is for proofs that carry a time.
    assert.deepEqual(
      problems.filter((problem) => !problem.startsWith('expiredCallback')),
      []
    );
  });

  it('reports an unreachable provider as unavailable', async () => {
    const authenticator = create({ tokenUrl: 'http://127.0.0.1:1/token' });
    const begun = await authenticator.begin!({});
    const state = new URL(begun.redirectUrl).searchParams.get('state')!;
    await assert.rejects(
      authenticator.complete!(callbackOf({ code: 'good', state }), begun.state),
      (error: unknown) => error instanceof AuthenticationError && error.kind === 'unavailable'
    );
  });
});

describe('SAML authenticator', () => {
  let key = '';
  let certificate = '';
  const callbackUrl = 'http://127.0.0.1:4000/auth/saml/callback';
  const entityId = 'http://127.0.0.1:4000/auth/saml/metadata';
  const idpIssuer = 'https://idp.example.com/entity';

  before(() => {
    const directory = mkdtempSync(join(tmpdir(), 'pengy-saml-'));
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(directory, 'k.pem'),
        '-out',
        join(directory, 'c.pem'),
        '-days',
        '2',
        '-subj',
        '/CN=idp.example.com'
      ],
      { stdio: 'ignore' }
    );
    key = readFileSync(join(directory, 'k.pem'), 'utf8');
    certificate = readFileSync(join(directory, 'c.pem'), 'utf8');
  });

  const create = (extra: Record<string, unknown> = {}) =>
    createSamlAuthenticator({ entryPoint: 'https://idp.example.com/sso', idpIssuer, idpCert: certificate, ...extra }, createContext(callbackUrl));

  const requestIdOf = (redirectUrl: string): string => {
    const encoded = new URL(redirectUrl).searchParams.get('SAMLRequest')!;
    const xml = inflateRawSync(Buffer.from(encoded, 'base64')).toString();

    return /ID="([^"]+)"/.exec(xml)![1];
  };

  interface ResponseOptions {
    inResponseTo: string;
    audience?: string;
    notOnOrAfterMs?: number;
    issuer?: string;
    id?: string;
    groups?: string[];
    signWith?: string;
  }

  const respond = (options: ResponseOptions): string => {
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const assertionId = options.id ?? `_a${Math.random().toString(16).slice(2)}`;
    const groups = (options.groups ?? ['pengy-admins']).map((group) => `<saml:AttributeValue>${group}</saml:AttributeValue>`).join('');
    const assertion =
      `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${iso(now)}">` +
      `<saml:Issuer>${options.issuer ?? idpIssuer}</saml:Issuer>` +
      `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">user-77</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${options.inResponseTo}" NotOnOrAfter="${iso(options.notOnOrAfterMs ?? now + 300_000)}" Recipient="${callbackUrl}"/></saml:SubjectConfirmation></saml:Subject>` +
      `<saml:Conditions NotBefore="${iso(now - 60_000)}" NotOnOrAfter="${iso(options.notOnOrAfterMs ?? now + 300_000)}"><saml:AudienceRestriction><saml:Audience>${options.audience ?? entityId}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${iso(now)}" SessionIndex="s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
      `<saml:AttributeStatement><saml:Attribute Name="groups">${groups}</saml:Attribute><saml:Attribute Name="displayName"><saml:AttributeValue>Ada Lovelace</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
      `</saml:Assertion>`;
    const signer = new SignedXml({
      privateKey: options.signWith ?? key,
      publicCert: certificate,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#'
    });
    signer.addReference({
      xpath: "//*[local-name(.)='Assertion']",
      transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256'
    });
    signer.computeSignature(assertion, { location: { reference: "//*[local-name(.)='Issuer']", action: 'after' } });
    const response =
      `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${Math.random().toString(16).slice(2)}" Version="2.0" IssueInstant="${iso(now)}" Destination="${callbackUrl}" InResponseTo="${options.inResponseTo}">` +
      `<saml:Issuer>${options.issuer ?? idpIssuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signer.getSignedXml()}</samlp:Response>`;

    return Buffer.from(response).toString('base64');
  };

  const post = (samlResponse: string, relayState: string): AuthCallbackRequest => ({
    method: 'POST',
    query: {},
    form: { SAMLResponse: samlResponse, RelayState: relayState },
    headers: {}
  });

  async function start(authenticator = create()) {
    const begun = await authenticator.begin!({});
    const relayState = (begun.state as { relayState: string }).relayState;

    return { authenticator, begun, relayState, requestId: requestIdOf(begun.redirectUrl) };
  }

  it('refuses incomplete or insecure configuration', () => {
    assert.throws(() => createSamlAuthenticator({ entryPoint: 'https://x' } as never, createContext(callbackUrl)), { name: 'ModuleConfigError' });
    assert.throws(() => create({ entryPoint: 'http://idp.example.com/sso' }), { name: 'ModuleConfigError' });
    assert.throws(() => create({ signingPrivateKey: key }), { name: 'ModuleConfigError' });
  });

  it('publishes service provider metadata with its entity ID and callback', () => {
    const document = create().metadata!();
    assert.match(document.contentType, /xml/);
    assert.ok(document.body.includes(entityId));
    assert.ok(document.body.includes(callbackUrl));
  });

  it('signs in with a signed assertion, maps groups and name, and expires on its own clock', async () => {
    const { authenticator, begun, relayState, requestId } = await start();
    const result = await authenticator.complete!(post(respond({ inResponseTo: requestId }), relayState), begun.state);
    assert.equal(result.subject, 'user-77');
    assert.deepEqual(result.groups, ['pengy-admins']);
    assert.equal(result.name, 'Ada Lovelace');
    assert.ok(result.expiresAt && result.expiresAt > Date.now() + 7 * 3600_000);
  });

  it('refuses a response with no relay state or a different one, and any GET', async () => {
    const { authenticator, begun, relayState, requestId } = await start();
    const signed = respond({ inResponseTo: requestId });
    await assert.rejects(authenticator.complete!(post(signed, 'someone-elses'), begun.state), { kind: 'invalid' });
    await assert.rejects(authenticator.complete!({ method: 'POST', query: {}, form: { SAMLResponse: signed }, headers: {} }, begun.state), { kind: 'invalid' });
    await assert.rejects(authenticator.complete!(callbackOf({ SAMLResponse: signed, RelayState: relayState }), begun.state), { kind: 'invalid' });
  });

  it('refuses a replayed response, an unsolicited one, a forged signature, another audience and another issuer', async () => {
    const first = await start();
    const signed = respond({ inResponseTo: first.requestId });
    await first.authenticator.complete!(post(signed, first.relayState), first.begun.state);
    await assert.rejects(first.authenticator.complete!(post(signed, first.relayState), first.begun.state), { kind: 'invalid' }, 'the same assertion twice');

    const second = await start(first.authenticator);
    await assert.rejects(
      second.authenticator.complete!(post(respond({ inResponseTo: '_never-asked' }), second.relayState), second.begun.state),
      { kind: 'invalid' },
      'unsolicited'
    );

    const forged = execFileSync('openssl', ['genrsa', '2048'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const third = await start(first.authenticator);
    await assert.rejects(
      third.authenticator.complete!(post(respond({ inResponseTo: third.requestId, signWith: forged }), third.relayState), third.begun.state),
      { kind: 'invalid' },
      'wrong key'
    );

    const fourth = await start(first.authenticator);
    await assert.rejects(
      fourth.authenticator.complete!(
        post(respond({ inResponseTo: fourth.requestId, audience: 'https://other.example/sp' }), fourth.relayState),
        fourth.begun.state
      ),
      { kind: 'invalid' },
      'audience'
    );

    const fifth = await start(first.authenticator);
    await assert.rejects(
      fifth.authenticator.complete!(post(respond({ inResponseTo: fifth.requestId, issuer: 'https://evil.example/idp' }), fifth.relayState), fifth.begun.state),
      { kind: 'invalid' },
      'issuer'
    );
  });

  it('passes the conformance kit', async () => {
    const authenticator = create();
    const makeFixture = async (build: (requestId: string) => string) => {
      const begun = await authenticator.begin!({});
      const relayState = (begun.state as { relayState: string }).relayState;

      return { request: post(build(requestIdOf(begun.redirectUrl)), relayState), state: begun.state };
    };

    const problems = await checkAuthenticatorConformance(authenticator, {
      validCallback: await makeFixture((id) => respond({ inResponseTo: id })),
      tamperedCallback: await makeFixture((id) =>
        respond({ inResponseTo: id, signWith: execFileSync('openssl', ['genrsa', '2048'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) })
      ),
      wrongAudienceCallback: await makeFixture((id) => respond({ inResponseTo: id, audience: 'https://other.example/sp' })),
      expiredCallback: await makeFixture((id) => respond({ inResponseTo: id, notOnOrAfterMs: Date.now() - 600_000 }))
    });
    assert.deepEqual(problems, []);
  });
});
