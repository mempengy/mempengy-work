import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeReturnTo } from '@mempengy/server/hub/return-to';

describe('sanitizeReturnTo', () => {
  it('keeps paths on this origin', () => {
    assert.equal(sanitizeReturnTo('/'), '/');
    assert.equal(sanitizeReturnTo('/chat?x=1&y=2#top'), '/chat?x=1&y=2#top');
  });

  it('turns everything else into the home page', () => {
    for (const value of [
      undefined,
      null,
      '',
      'chat',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/a\\b',
      '/a\nb',
      '/a\u0000b',
      `/${'a'.repeat(2001)}`
    ]) {
      assert.equal(sanitizeReturnTo(value), '/');
    }
  });
});

describe('Desktop discovery of a Hub', () => {
  it('accepts a cloud that signs in through a Hub', async () => {
    const { createServer } = await import('node:http');
    const { discoverRemoteHost } = await import('@mempengy/core/remote/pair');
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ name: 'Team Hub', mode: 'hub', auth: 'hub', version: '0.1.0', capabilities: [], authenticators: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const host = await discoverRemoteHost(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
      assert.equal(host.auth, 'hub');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
