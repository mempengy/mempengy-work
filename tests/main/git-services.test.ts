import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { NetworkApprovals } from '@mempengy/core/agent/network-approvals';
import { gitTools } from '@mempengy/core/agent/tools/git-tools';
import { GitServices } from '@mempengy/core/git-egress/services';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { mainFeatures } from '@mempengy/features/main';

const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };

describe('the credential tool and the question it asks', () => {
  let db: AppDb;
  let services: GitServices;
  const approvals = new NetworkApprovals();

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    const hosting = new GitHosting({
      db,
      cipher,
      providers: mainFeatures.flatMap((feature) => feature.gitProviders ?? []),
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: false
    });
    services = new GitServices({
      hosting,
      authorityFolder: mkdtempSync(join(tmpdir(), 'git-services-')),
      bundleFolder: mkdtempSync(join(tmpdir(), 'git-bundle-')),
      ownerOfChat: (chatId) => (chatId.startsWith('dana-') ? 'dana' : undefined)
    });
    services.attachTo(approvals);
    await services.hosting.accounts.add('dana', { serverId: 'github', label: 'Work', method: 'token', pathPrefix: 'acme', secret: 'ghp_x' });
  });
  after(async () => {
    await services.hosting.dispose();
    await db.destroy();
  });

  const call = async (args: { host?: string; path?: string }, chatId = 'dana-chat') => {
    const [tool] = gitTools(services.access());

    return String(await tool.invoke(args, { configurable: { thread_id: chatId } }));
  };

  it('asks until the chat was allowed, and not at all for a host with no credential', async () => {
    await services.access().describe('dana-chat');

    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'github.com', path: 'acme/app' }), true);
    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'gitlab.com' }), false, 'the tool will say there is none');
    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'github.com', path: 'other/app' }), false, 'no credential covers that path');
  });

  it('lists hosts, allows the chat when run, and says plainly when there is no credential', async () => {
    assert.match(await call({}), /github\.com\/acme\/\* \(Work\)/);
    assert.match(await call({ host: 'gitlab.com' }), /no credential for gitlab\.com/);
    assert.match(await call({ host: 'GitHub.com', path: 'acme/app' }), /signed with the user's "Work" credential/);
    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'github.com', path: 'acme/app' }), false, 'it was allowed for this chat');
    assert.equal(approvals.needsGitApproval('dana-second', { host: 'github.com', path: 'acme/app' }), true, 'another chat has to ask again');

    approvals.forget('dana-chat');
    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'github.com', path: 'acme/app' }), true, 'a deleted chat forgets');
  });

  it('does not ask for a credential that is set to not ask, and needs a changed list after it is set', async () => {
    const [stored] = await services.hosting.list('dana');
    await services.hosting.setAutoApproved('dana', stored.id, true);
    await services.changed('dana');
    await services.access().describe('dana-chat');

    assert.equal(approvals.needsGitApproval('dana-chat', { host: 'github.com', path: 'acme/app' }), false);
  });

  it('refuses a chat that has no owner', async () => {
    assert.match(await call({}, 'nobody-chat'), /no owner/);
  });
});
