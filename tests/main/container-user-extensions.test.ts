// Skills and plugins from a window: kept, changed and listed by the control plane over the archives, with no container running.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { writeArchive } from '@mempengy/core/archive-files';
import { ExtensionReader } from '@mempengy/core/container/control/extension-index';
import { ARCHIVE_LIMITS, PLUGIN_RECORD_FILE } from '@mempengy/core/container/protocol';
import type { PluginsState, SkillInfo } from '@mempengy/shared/ipc';
import { joinContainer, startControlPlane, type TestControlPlane } from '../support/control-plane';

const ask = <Result>(plane: TestControlPlane, ownerId: string, channel: string, ...args: unknown[]) =>
  plane.answer({ ownerId, senderId: 'window', channel, args }) as Promise<Result>;

const file = (content: string) => ({ content: Buffer.from(content), isExecutable: false });
const zipOf = (files: Record<string, string>) =>
  writeArchive(
    Object.entries(files).map(([path, content]) => [path, file(content)]),
    ARCHIVE_LIMITS
  );

const skillText = (name: string, body = 'Do it.') => `---\nname: ${name}\ndescription: What ${name} does\n---\n\n${body}\n`;

const CATALOG = { name: 'tools', plugins: [{ name: 'helper', source: './helper', description: 'Helps' }] };

/** Answers for GitHub, and counts what was asked of it. */
function standInFetch() {
  const asked: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = new Request(input).url;
    asked.push(url);

    return url.includes('raw.githubusercontent.com/acme/tools/') ? Response.json(CATALOG) : new Response('', { status: 404 });
  };

  return { asked, fetchFn };
}

function watchNotices(plane: TestControlPlane): string[] {
  const notices: string[] = [];
  const notify = plane.hub.notify.bind(plane.hub);
  plane.hub.notify = (ownerId, topic) => {
    notices.push(`${ownerId}:${topic}`);
    notify(ownerId, topic);
  };

  return notices;
}

const summary = (skills: SkillInfo[]) => skills.map((skill) => `${skill.id} ${skill.enabled ? 'on' : 'off'}`);

test('a window makes, reads, edits, switches and removes skills, the container hears of each, and nobody else sees them', async () => {
  const plane = await startControlPlane('extensions');
  const notices = watchNotices(plane);

  await ask(plane, 'alice', 'skills:create', 'notes', 'Keeps notes', 'Write them down.', 'user');
  await ask(plane, 'alice', 'skills:importFile', 'review.md', Buffer.from(skillText('review')));
  await ask(plane, 'alice', 'skills:importFile', 'deploy.zip', await zipOf({ 'deploy/SKILL.md': skillText('deploy'), 'deploy/run.sh': 'echo hi' }));
  assert.deepEqual(summary(await ask(plane, 'alice', 'skills:list')), ['user:deploy on', 'user:notes on', 'user:review on']);
  assert.match(await ask(plane, 'alice', 'skills:read', 'user:notes'), /Write them down/);
  await assert.rejects(ask(plane, 'alice', 'skills:create', 'notes', 'Again', '', 'user'), /notes/);

  await ask(plane, 'alice', 'skills:save', 'user:deploy', skillText('deploy', 'Carefully.'));
  assert.match(await ask(plane, 'alice', 'skills:read', 'user:deploy'), /Carefully/);
  await assert.rejects(ask(plane, 'alice', 'skills:save', 'user:deploy', 'no header'), /name and a description/);
  await ask(plane, 'alice', 'skills:toggle', 'user:notes', false);
  await ask(plane, 'alice', 'skills:remove', 'user:review');
  assert.deepEqual(summary(await ask(plane, 'alice', 'skills:list')), ['user:deploy on', 'user:notes off']);
  assert.ok(notices.includes('alice:extensions') && notices.includes('alice:settings'), notices.join());

  assert.deepEqual(await ask(plane, 'bob', 'skills:list'), []);
  await assert.rejects(ask(plane, 'bob', 'skills:read', 'user:deploy'), /Unknown skill/);
  await ask(plane, 'bob', 'skills:remove', 'user:deploy');
  await assert.rejects(ask(plane, 'bob', 'skills:save', 'user:deploy', skillText('deploy')), /Unknown skill/);
  assert.equal(plane.started.length, 0);

  const alice = await joinContainer(plane, 'alice');
  const setup = await alice.value<{ archives: { name: string }[]; settings: { disabledSkills: string[] } }>('setup.read', []);
  assert.deepEqual(
    setup.archives.map((archive) => archive.name),
    ['deploy', 'notes']
  );
  assert.deepEqual(setup.settings.disabledSkills, ['user:notes']);
});

test('marketplaces are added, refreshed and removed, and a plugin a container installed is listed, switched and uninstalled', async () => {
  const { asked, fetchFn } = standInFetch();
  const plane = await startControlPlane('extensions', { fetch: fetchFn });
  const state = (channel: string, ...args: unknown[]) => ask<PluginsState>(plane, 'alice', channel, ...args);

  const added = await state('plugins:addMarketplace', 'acme/tools');
  assert.deepEqual(
    added.catalog.map((plugin) => plugin.key),
    ['helper@tools']
  );
  await assert.rejects(state('plugins:addMarketplace', 'acme/tools'), /tools/);
  await state('plugins:refreshMarketplace', 'tools');

  const alice = await joinContainer(plane, 'alice');
  const record = {
    key: 'helper@tools',
    name: 'helper',
    marketplace: 'tools',
    folder: 'tools__helper',
    enabled: true,
    installedAt: 1,
    skills: ['skills/help']
  };
  const archive = await zipOf({
    [PLUGIN_RECORD_FILE]: JSON.stringify(record),
    'skills/help/SKILL.md': skillText('help'),
    '.mcp.json': JSON.stringify({ mcpServers: { helper: { url: 'https://helper.example/mcp', headers: { authorization: '${HOME}' } } } })
  });
  await alice.value('setup.putPlugin', ['tools__helper', archive], randomUUID());

  const listed = await state('plugins:state');
  assert.deepEqual(
    listed.installed.map((plugin) => [plugin.key, plugin.enabled]),
    [['helper@tools', true]]
  );
  assert.deepEqual(summary(await ask(plane, 'alice', 'skills:list')), ['plugin:tools__helper:help on']);
  assert.match(await ask(plane, 'alice', 'skills:read', 'plugin:tools__helper:help'), /Do it/);
  const connectors = await ask<{ name: string }[]>(plane, 'alice', 'mcp:configured');
  assert.deepEqual(
    connectors.map((connector) => connector.name),
    ['helper']
  );
  // What this server's environment holds is no part of a user's connector.
  assert.doesNotMatch(JSON.stringify(connectors), new RegExp(process.env.HOME!));

  const off = await state('plugins:toggle', 'helper@tools', false);
  assert.equal(off.installed[0].enabled, false);
  assert.deepEqual(summary(await ask(plane, 'alice', 'skills:list')), ['plugin:tools__helper:help off']);
  await assert.rejects(ask(plane, 'bob', 'plugins:toggle', 'helper@tools', true), /not installed/i);
  await ask(plane, 'bob', 'plugins:uninstall', 'helper@tools');
  await ask(plane, 'bob', 'plugins:removeMarketplace', 'tools');
  const untouched = await state('plugins:state');
  assert.equal(untouched.installed.length, 1);

  const uninstalled = await state('plugins:uninstall', 'helper@tools');
  assert.deepEqual(uninstalled.installed, []);
  const removed = await state('plugins:removeMarketplace', 'tools');
  assert.deepEqual(removed.marketplaces, []);
  assert.ok(asked.every((url) => url.startsWith('https://raw.githubusercontent.com/')));
});

test('a skill a container installed from GitHub is listed, read, switched and removed, and comes back in the next container', async () => {
  const plane = await startControlPlane('extensions');
  const alice = await joinContainer(plane, 'alice');
  const source = { repo: 'acme/skills', ref: 'main', path: 'deploy', fingerprint: 'x', installedAt: 1 };
  const archive = await zipOf({ 'SKILL.md': skillText('deploy'), [PLUGIN_RECORD_FILE]: JSON.stringify(source) });
  await ask(plane, 'alice', 'skills:create', 'deploy', 'My own', '', 'user');
  await alice.value('setup.putGithubSkill', ['deploy', archive], randomUUID());

  const listed = await ask<SkillInfo[]>(plane, 'alice', 'skills:list');
  assert.deepEqual(summary(listed), ['user:deploy on', 'github:deploy on']);
  assert.equal(listed[1].source === 'github' && listed[1].origin, 'acme/skills@main/deploy');
  assert.match(await ask(plane, 'alice', 'skills:read', 'github:deploy'), /Do it/);
  const off = await ask<SkillInfo[]>(plane, 'alice', 'skills:toggle', 'github:deploy', false);
  assert.deepEqual(summary(off), ['user:deploy on', 'github:deploy off']);
  const setup = await alice.value<{ archives: { kind: string; name: string }[] }>('setup.read', []);
  assert.deepEqual(
    setup.archives.map((entry) => `${entry.kind} ${entry.name}`),
    ['githubSkill deploy', 'skill deploy']
  );
  assert.deepEqual(summary(await ask(plane, 'alice', 'skills:remove', 'github:deploy')), ['user:deploy on']);
});

test('a skill that could not be read once is listed again when storage answers', async () => {
  const archive = await zipOf({ 'SKILL.md': skillText('notes') });
  let isStorageDown = true;
  const reader = new ExtensionReader(
    {
      list: async () => [{ kind: 'skill', name: 'notes', hash: 'a'.repeat(64), isEnabled: true }],
      read: async () => {
        if (isStorageDown) {
          throw new Error('Storage is down');
        }

        return archive;
      }
    },
    'alice'
  );

  assert.deepEqual((await reader.load()).skills, []);
  isStorageDown = false;
  assert.deepEqual(
    (await reader.load()).skills.map(({ name }) => name),
    ['notes']
  );
});
