import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { runUnscoped } from '@mempengy/core/ownership';
import { GitCredentials, isUnderPrefix, normalizeGitHost, normalizePathPrefix } from '@mempengy/core/git-credentials';

const cipher = {
  available: () => true,
  encrypt: (plain: string) => Buffer.from(`enc:${plain}`).toString('base64'),
  decrypt: (text: string) => Buffer.from(text, 'base64').toString().slice(4)
};

describe('git credentials', () => {
  let db: AppDb;
  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  });
  after(() => db.destroy());

  it('writes hosts and paths one way', () => {
    assert.equal(normalizeGitHost('https://GitHub.com/acme'), 'github.com');
    assert.equal(normalizeGitHost('gitlab.example.com:8443'), 'gitlab.example.com');
    assert.throws(() => normalizeGitHost('not a host'));
    assert.equal(normalizePathPrefix('/Acme/*'), 'acme/');
    assert.equal(normalizePathPrefix('acme/app.git'), 'acme/app');
    assert.equal(normalizePathPrefix('*'), '');
    assert.equal(isUnderPrefix('/acme/app.git/info/refs', 'acme/'), true);
    assert.equal(isUnderPrefix('/acme-corp/app', 'acme/'), false, 'a prefix is a whole name, not the start of one');
    assert.equal(isUnderPrefix('/acme/app/info/refs', 'acme/app'), true);
    assert.equal(isUnderPrefix('/acme/app2/info/refs', 'acme/app'), false);
    assert.equal(isUnderPrefix('/anything', ''), true);
  });

  it('keeps the secret encrypted, shows it to nobody but the egress, and keeps owners apart', async () => {
    const credentials = new GitCredentials(db, cipher);
    const added = await credentials.add('alice', { label: 'Work', kind: 'github', host: 'GitHub.com', pathPrefix: 'acme', secret: 'ghp_secret' });

    assert.equal(JSON.stringify(added).includes('ghp_secret'), false);
    const stored = await runUnscoped(() => db.selectFrom('repo_credentials').selectAll().executeTakeFirstOrThrow());
    assert.notEqual(stored.secret, 'ghp_secret');
    assert.deepEqual(await credentials.use('alice', added.id), { username: 'x-access-token', secret: 'ghp_secret' });
    assert.equal(await credentials.use('bob', added.id), null, 'not another owner’s');
    assert.deepEqual(await credentials.list('bob'), []);
    assert.equal(await credentials.remove('bob', added.id), false);
    assert.equal(await credentials.remove('alice', added.id), true);
  });

  it('picks the longest matching path, skips one that needs a new secret, and names the user for each kind', async () => {
    const credentials = new GitCredentials(db, cipher);
    const personal = await credentials.add('carol', { label: 'Personal', kind: 'github', host: 'github.com', secret: 'p' });
    const work = await credentials.add('carol', { label: 'Work', kind: 'github', host: 'github.com', pathPrefix: 'acme', secret: 'w' });
    const lab = await credentials.add('carol', { label: 'Lab', kind: 'password', host: 'git.example.com', username: 'carol', secret: 'pw' });

    const inAcme = await credentials.find('carol', 'github.com', '/acme/app');
    const elsewhere = await credentials.find('carol', 'GitHub.com', '/other/app');
    assert.equal(inAcme?.id, work.id);
    assert.equal(elsewhere?.id, personal.id);
    assert.equal(await credentials.find('carol', 'gitlab.com', '/x'), null);
    assert.deepEqual(await credentials.use('carol', lab.id), { username: 'carol', secret: 'pw' });
    await credentials.markNeedsSignIn('carol', work.id);
    const afterRefusal = await credentials.find('carol', 'github.com', '/acme/app');
    const hosts = await credentials.hostsOf('carol');
    assert.equal(afterRefusal?.id, personal.id, 'a refused secret is not sent again');
    assert.deepEqual(hosts.sort(), ['git.example.com', 'github.com']);
    await credentials.setAutoApproved('carol', personal.id, true);
    const all = await credentials.list('carol');
    assert.equal(all.find((credential) => credential.id === personal.id)?.isAutoApproved, true);
  });

  it('keeps a record of uses, newest first, with no secret in it', async () => {
    const credentials = new GitCredentials(db, cipher);
    await credentials.recordUse({
      ownerId: 'gina',
      credentialId: 'c1',
      chatId: 'chat',
      host: 'github.com',
      method: 'GET',
      path: '/acme/app.git/info/refs',
      outcome: 'sent',
      status: 200
    });
    await credentials.recordUse({
      ownerId: 'gina',
      credentialId: null,
      chatId: 'chat',
      host: 'github.com',
      method: 'POST',
      path: '/x',
      outcome: 'needs-approval',
      status: 403
    });
    const uses = await credentials.recentUses('gina');

    assert.deepEqual(
      uses.map((use) => use.outcome),
      ['needs-approval', 'sent']
    );
    assert.deepEqual(await credentials.recentUses('someone-else'), []);
  });

  it('refuses what it cannot keep safely or cannot use', async () => {
    const unsafe = new GitCredentials(db, { ...cipher, available: () => false });
    await assert.rejects(unsafe.add('dave', { label: 'x', kind: 'github', host: 'github.com', secret: 's' }), /PENGY_SECRET_KEY/);
    const credentials = new GitCredentials(db, cipher);
    await assert.rejects(credentials.add('dave', { label: 'x', kind: 'password', host: 'github.com', secret: 's' }), /user name/);
    await assert.rejects(credentials.add('dave', { label: 'x', kind: 'github', host: 'github.com', secret: 'a\nb' }), /one line/);
    await assert.rejects(credentials.add('dave', { label: '', kind: 'github', host: 'github.com', secret: 's' }), /name/);
  });
});
