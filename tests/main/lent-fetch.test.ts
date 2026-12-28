import { it } from 'node:test';
import assert from 'node:assert/strict';
import { LENT_PROVIDER_IDS, lentFetch } from '@mempengy/core/agent/providers/lent';

const missing = () => new Error('no key');

function stub(response: Response = Response.json({ ok: true })) {
  const sent: Request[] = [];
  const send: typeof fetch = async (input) => {
    sent.push(input as Request);

    return response;
  };

  return { sent, send };
}

it("puts the key on a request to the provider's own origin, the way that provider reads it", async () => {
  const bearer = stub();
  await lentFetch('openai', () => ({ key: 'k1', kind: 'apiKey' }), missing, bearer.send)('https://api.openai.com/v1/models');
  assert.equal(bearer.sent[0].headers.get('authorization'), 'Bearer k1');

  const header = stub();
  await lentFetch('anthropic', () => ({ key: 'k2', kind: 'apiKey' }), missing, header.send)('https://api.anthropic.com/v1/models');
  assert.equal(header.sent[0].headers.get('x-api-key'), 'k2');
  assert.equal(header.sent[0].headers.get('authorization'), null);

  const oauth = stub();
  await lentFetch('anthropic', () => ({ key: 'k3', kind: 'oauth' }), missing, oauth.send)('https://api.anthropic.com/v1/models');
  assert.equal(oauth.sent[0].headers.get('authorization'), 'Bearer k3');
});

it('never sends the key anywhere else, and refuses to redirect', async () => {
  const { sent, send } = stub();
  const fetchLent = lentFetch('openai', () => ({ key: 'k', kind: 'apiKey' }), missing, send);
  await assert.rejects(fetchLent('https://example.com/v1/models'), /Invalid provider destination/);
  await assert.rejects(fetchLent('https://api.openai.com.evil.example/v1/models'), /Invalid provider destination/);
  await assert.rejects(fetchLent('http://api.openai.com/v1/models'), /Invalid provider destination/);
  await assert.rejects(
    lentFetch('nobody', () => ({ key: 'k', kind: 'apiKey' }), missing, send)('https://api.openai.com/v1/models'),
    /Invalid provider destination/
  );
  assert.deepEqual(sent, []);
});

it('says why when there is no key, and does not repeat what the provider said when it fails', async () => {
  const { sent, send } = stub();
  await assert.rejects(lentFetch('openai', () => undefined, missing, send)('https://api.openai.com/v1/models'), /no key/);
  assert.deepEqual(sent, []);

  const failing = stub(new Response('{"error":{"message":"key sk-leaked is wrong"}}', { status: 401 }));
  const response = await lentFetch('openai', () => ({ key: 'sk-leaked', kind: 'apiKey' }), missing, failing.send)('https://api.openai.com/v1/models');
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /sk-leaked/);
});

it('knows the providers a person can lend', () => {
  assert.deepEqual([...LENT_PROVIDER_IDS].sort(), ['anthropic', 'google', 'openai', 'opencode', 'opencode-go', 'openrouter']);
});
