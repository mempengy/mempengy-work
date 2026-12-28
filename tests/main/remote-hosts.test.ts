import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteHosts, remoteOrigin } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { parsePairingLink } from '@mempengy/core/remote/pair';

describe('remote hosts', () => {
  it('requires HTTPS except on loopback and rejects URLs with credentials or paths', () => {
    assert.equal(remoteOrigin('https://example.com/'), 'https://example.com');
    assert.equal(remoteOrigin('http://127.0.0.1:47800'), 'http://127.0.0.1:47800');
    for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com/?token=secret']) {
      assert.throws(() => remoteOrigin(url));
    }
  });

  it('accepts only a secure and unambiguous pairing link', () => {
    const code = 'a'.repeat(43);
    assert.deepEqual(parsePairingLink(`mempengy://connect?server=https%3A%2F%2Fexample.com&code=${code}`), { server: 'https://example.com', code });
    assert.throws(() => parsePairingLink(`mempengy://connect?server=http%3A%2F%2F127.0.0.1&code=${code}`));
    assert.throws(() => parsePairingLink(`mempengy://connect?server=https%3A%2F%2Fexample.com&code=${code}&code=${code}`));
    assert.throws(() => parsePairingLink(`mempengy://connect?server=https%3A%2F%2Fexample.com&code=${code}&extra=value`));
  });

  it('persists host metadata separately from encrypted credentials and removes both', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-hosts-'));
    try {
      const cipher = {
        available: () => true,
        encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
        decrypt: (encrypted: string) => Buffer.from(encrypted, 'base64').toString()
      };
      const secrets = new SecretStore(join(dir, 'secrets.json'), cipher);
      const hosts = new RemoteHosts(join(dir, 'hosts.json'), secrets);
      const discovery = { name: 'Example', mode: 'server' as const, auth: 'token' as const, version: '1', capabilities: ['livestreamBrowser' as const] };
      const host = hosts.add('https://example.com', discovery, 'private-token');
      assert.equal(hosts.credential(host.id), 'private-token');
      assert.doesNotMatch(readFileSync(join(dir, 'hosts.json'), 'utf8'), /private-token/);
      assert.throws(() => hosts.add('https://example.com/', discovery, 'another'));
      const reopened = new RemoteHosts(join(dir, 'hosts.json'), secrets);
      assert.deepEqual(reopened.list(), [host]);
      const local = reopened.add('http://localhost:47800', { ...discovery, capabilities: ['byok'] }, 'local-token');
      assert.ok(
        !reopened
          .list()
          .find((item) => item.id === local.id)
          ?.capabilities.includes('byok')
      );
      reopened.setCredential(local.id, 'new-token', { ...discovery, capabilities: ['byok', 'byokHttp'] });
      assert.ok(
        reopened
          .list()
          .find((item) => item.id === local.id)
          ?.capabilities.includes('byok')
      );
      reopened.remove(host.id);
      assert.equal(reopened.credential(host.id), undefined);
      assert.equal(secrets.has(`remote:${host.id}`), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('remote host capabilities', () => {
  it('records a changed capability list and reports whether it changed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-hosts-'));
    try {
      const cipher = {
        available: () => true,
        encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
        decrypt: (encrypted: string) => Buffer.from(encrypted, 'base64').toString()
      };
      const hosts = new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher));
      const host = hosts.add('https://example.com', { name: 'Example', mode: 'server', auth: 'token', version: '1', capabilities: ['byok'] }, 'token');
      assert.equal(hosts.setCapabilities(host.id, ['byok']), false);
      assert.equal(hosts.setCapabilities(host.id, []), true);
      assert.deepEqual(new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher)).list()[0].capabilities, []);
      assert.equal(hosts.setCapabilities('missing', []), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
