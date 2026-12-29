// What a project works on, as the window names it: a folder, or the repository it is cloned from on a server that has no folders.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebBootstrap } from '@mempengy/shared/transport';

Object.assign(globalThis, {
  innerWidth: 1600,
  requestIdleCallback: () => 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: { pengy: { surface: 'web', invoke: async () => null } }
});

const { hasRepositoryProjects, sourceName, sourceOf } = await import('@mempengy/ui/state/project-source');
const { places } = await import('@mempengy/ui/state/library');
const { webSession } = await import('@mempengy/ui/transport/web-session');

test('a project works on its folder, else on its repository', () => {
  assert.equal(sourceOf({ folderPath: '/home/ana/app', remoteUrl: 'https://git.example/a/app.git' }), '/home/ana/app');
  assert.equal(sourceOf({ folderPath: null, remoteUrl: 'https://git.example/a/app.git' }), 'https://git.example/a/app.git');
  assert.equal(sourceOf({ folderPath: null, remoteUrl: null }), null);
  assert.equal(sourceOf(undefined), null);
});

test('a repository is named by the last part of its address', () => {
  for (const remoteUrl of ['https://git.example/a/app.git', 'https://git.example/a/app/', 'git@git.example:app.git', 'ssh://git@git.example/a/app']) {
    assert.equal(sourceName({ folderPath: null, remoteUrl }), 'app');
  }

  assert.equal(sourceName({ folderPath: '/home/ana/other', remoteUrl: 'https://git.example/a/app.git' }), 'other');
  assert.equal(sourceName(null), null);
});

test('a server says whether its code projects are repositories, to its own page and to the desktop app', () => {
  const session = {
    surface: 'web',
    platform: 'server',
    authenticated: true,
    appVersion: '1',
    host: { name: 'Server', mode: 'server', auth: 'token' }
  } satisfies Partial<WebBootstrap>;
  assert.equal(hasRepositoryProjects(null), false);
  webSession.value = { ...session, capabilities: ['livestreamBrowser'] };
  assert.equal(hasRepositoryProjects(null), false);
  webSession.value = { ...session, capabilities: ['repositoryProjects'] };
  assert.equal(hasRepositoryProjects(null), true);

  const cloud = { id: 'cloud', url: 'https://cloud.example', name: 'Cloud', mode: 'server', auth: 'token' } as const;
  places.value = [
    { ...cloud, capabilities: ['repositoryProjects'] },
    { ...cloud, id: 'older', capabilities: [] }
  ];
  assert.equal(hasRepositoryProjects('cloud'), true);
  assert.equal(hasRepositoryProjects('older'), false);
});
