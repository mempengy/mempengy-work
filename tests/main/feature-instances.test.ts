// Features are set up once per user, many times in one process: two users' set-ups must not see each other's state, closing one must
// leave the other working, and a user's feature set up again must find its state as before.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type * as Electron from 'electron';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { runAsOwner } from '@mempengy/core/ownership';
import { repoMap } from '@mempengy/core/repo-map';
import { browserMain, partitionOf } from '@mempengy/features/browser/main';
import { codeReviewMain } from '@mempengy/features/code-review/main';
import { GitAuthenticator, LOOPBACK_PORT } from '@mempengy/core/git-hosting/authenticator';
import type { GitAccounts } from '@mempengy/core/git-hosting/accounts';
import type { GitServerDirectory, ResolvedServer } from '@mempengy/core/git-hosting/directory';
import { githubProvider } from '@mempengy/features/github/provider';
import { gitlabProvider } from '@mempengy/features/gitlab/provider';
import type { GitAccountInfo } from '@mempengy/shared/git-hosting/types';
import { CodeGraphService, type GraphLib } from '@mempengy/features/codegraph/service';
import type { ComputerDriver } from '@mempengy/features/computer/server/driver';
import { createComputer } from '@mempengy/features/computer/server/feature';
import { computerData } from '@mempengy/features/computer/data';
import { LspService } from '@mempengy/features/lsp/service';
import { memoryMain } from '@mempengy/features/memory/main';
import { OfficeLive } from '@mempengy/features/office/server/live';
import { scratchpadMain } from '@mempengy/features/scratchpad/main';
import { visualsMain } from '@mempengy/features/visuals/main';
import { visualsData } from '@mempengy/features/visuals/data';
import { ShownStore } from '@mempengy/features/visuals/server/store';
import { computer } from '@mempengy/shared/features/computer/shared';
import { installation, type SetUp } from '../support/feature-setup';

const ALICE = 'hub:alice';
const BOB = 'hub:bob';

/** Waits until it is so, or fails. */
async function until(isSo: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (isSo()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail(`Timed out waiting for ${what}.`);
}

test('the repo map of one user is not given to another', async () => {
  const { directory } = installation();
  writeFileSync(join(directory, 'first.py'), '');
  const alices = await runAsOwner(ALICE, () => repoMap(directory));
  writeFileSync(join(directory, 'package.json'), '{}');
  assert.equal(await runAsOwner(ALICE, () => repoMap(directory)), alices, 'kept for its own user');
  assert.match(await runAsOwner(BOB, () => repoMap(directory)), /package\.json/, 'another user reads the folder anew');
});

test('memory: each user keeps notes of their own, and finds them when set up again', async () => {
  const app = installation();
  const alice = await app.setUp(ALICE, memoryMain);
  const bob = await app.setUp(BOB, memoryMain);
  alice.run(() => alice.runtime.importData!([{ text: 'Likes tea' }], new Set(), {} as never));
  const notes = await alice.call<unknown[]>('list');
  assert.equal(notes.length, 1);
  assert.deepEqual(await bob.call('list'), []);

  await alice.close();
  bob.run(() => bob.runtime.importData!([{ text: 'Likes coffee' }], new Set(), {} as never));
  const again = await app.setUp(ALICE, memoryMain);
  const kept = await again.call<{ text: string }[]>('list');
  assert.deepEqual(
    kept.map((note) => note.text),
    ['Likes tea']
  );
  await again.close();
  await bob.close();
});

test('scratchpad: the same chat id holds a note of each user’s own', async () => {
  const app = installation();
  const alice = await app.setUp(ALICE, scratchpadMain);
  const bob = await app.setUp(BOB, scratchpadMain);
  await alice.call('write', 'chat', 'alice');
  assert.equal(await bob.call('read', 'chat'), '');
  await bob.call('write', 'chat', 'bob');
  await alice.close();
  assert.equal(await bob.call('read', 'chat'), 'bob');
  const again = await app.setUp(ALICE, scratchpadMain);
  assert.equal(await again.call('read', 'chat'), 'alice');
  await again.close();
  await bob.close();
});

/** The status of an answer. */
async function statusOf(answer: Response | Promise<Response>): Promise<number> {
  const response = await answer;

  return response.status;
}

test('visuals: a user’s frames are answered by their own set-up, and not once it has closed', async () => {
  const app = installation();
  const serving: ((url: string) => Response | Promise<Response>)[] = [];
  const setUp = (ownerId: string) => {
    // The core gives each user a frame server of their own.
    let respond!: (url: string) => Response | Promise<Response>;

    return app
      .setUp(ownerId, visualsMain, { core: { frames: { serve: (next: typeof respond) => (respond = next) }, transcripts: { mentions: () => false } } as never })
      .then((made) => {
        serving.push((url) => made.run(() => respond(url)));

        return made;
      });
  };

  const alice = await setUp(ALICE);
  const bob = await setUp(BOB);
  const picture = join(app.directory, 'picture.html');
  writeFileSync(picture, '<p>Alice’s</p>');
  const shown = await alice.run(async () => {
    const store = new ShownStore(alice.context.dataClient(visualsData.operations));

    return store.add('chat', {} as never, [[picture, 'index.html']]);
  });
  const address = `frame://${shown.id}/index.html`;
  assert.equal(await statusOf(serving[0](address)), 200);
  assert.equal(await statusOf(serving[1](address)), 404);
  await alice.close();
  assert.equal(await statusOf(serving[0](address)), 404);
  assert.equal(await statusOf(serving[1](address)), 404, 'the other set-up still answers');
  await bob.close();
});

test('office: closing gives up on an editor that has not answered', async () => {
  const live = new OfficeLive(() => 1, 60_000);
  assert.equal(live.isBusy(), false);
  const asked = live.begin(1);
  assert.equal(live.isBusy(), true);
  live.dispose();
  assert.equal(await asked, null);
  assert.equal(live.isBusy(), false);
  assert.equal(await live.begin(1), null, 'nothing is asked after closing');
});

test('codegraph: busy while indexing, and closing stops the build before it is watched', async () => {
  const calls: string[] = [];
  const lib: GraphLib = {
    isInitialized: () => false,
    init: async () => ({
      indexAll: (options) =>
        new Promise<void>((resolve) => {
          options!.signal!.addEventListener('abort', () => resolve());
        }),
      watch: () => void calls.push('watch'),
      unwatch: () => void calls.push('unwatch'),
      close: () => void calls.push('close')
    }),
    open: async () => assert.fail('nothing is indexed yet'),
    explore: async () => ({ text: '', isError: false })
  };
  const alices = new CodeGraphService(() => lib, 1);
  const bobs = new CodeGraphService(() => lib, 1);
  assert.equal(alices.isBusy(), false);
  await alices.explore('/project', 'question');
  assert.equal(alices.isBusy(), true);
  assert.equal(bobs.isBusy(), false);
  assert.equal(bobs.status('/project'), null);
  await alices.dispose();
  assert.equal(alices.isBusy(), false);
  assert.deepEqual(calls, ['unwatch', 'close']);
  assert.match(await alices.explore('/project', 'question'), /has closed/);
  await bobs.dispose();
});

test('lsp: disposing ends a server that is still starting, and leaves another user’s', async () => {
  const project = installation().directory;
  writeFileSync(join(project, 'main.py'), '');
  const bin = join(project, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'pylsp'), '#!/bin/sh\n', { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    const killed: string[] = [];
    const serviceFor = (name: string) =>
      new LspService({
        // A server that never answers, so it stays starting.
        spawn: () => {
          let close = () => {};

          return {
            write: () => {},
            onStdout: () => {},
            onClose: (listener: () => void) => (close = listener),
            onError: () => {},
            kill: () => {
              killed.push(name);
              close();
            }
          } as never;
        }
      });
    const alices = serviceFor('alice');
    const bobs = serviceFor('bob');
    const aliceAsks = alices.symbols(project, { query: 'main' });
    const bobAsks = bobs.symbols(project, { query: 'main' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    alices.dispose();
    assert.match(String(await aliceAsks), /No Python language server/);
    assert.deepEqual(killed, ['alice']);
    assert.match(String(await alices.symbols(project, { query: 'main' })), /No Python language server/);
    assert.deepEqual(killed, ['alice'], 'nothing is started after disposing');
    bobs.dispose();
    await bobAsks;
    assert.deepEqual(killed, ['alice', 'bob']);
  } finally {
    process.env.PATH = path;
  }
});

/** Electron, as far as the computer feature uses it without a window: one set of global shortcuts for the whole app. */
function fakeElectron() {
  const shortcuts = new Set<string>();
  const electron = {
    app: { isPackaged: true },
    globalShortcut: {
      register: (keys: string) => !shortcuts.has(keys) && !!shortcuts.add(keys),
      unregister: (keys: string) => void shortcuts.delete(keys),
      unregisterAll: () => assert.fail('the shortcuts of others are not this set-up’s to give up')
    }
  } as unknown as typeof Electron;

  return { electron, shortcuts };
}

test('computer: a set-up gives back only its own shortcut, is busy while a chat has the computer, and keeps what was allowed', async () => {
  const app = installation();
  const { electron, shortcuts } = fakeElectron();
  const driver: ComputerDriver = { apps: async () => [], windows: async () => [], call: async () => assert.fail('nothing is done') };
  const feature: MainFeature = {
    manifest: computer,
    dataHalf: computerData,
    setup: async (context) =>
      createComputer({
        context,
        kept: context.dataClient(computerData.operations),
        worksAlone: () => false,
        personaName: () => 'Pengy',
        electron,
        driver
      })
  };
  const alice = await app.setUp(ALICE, feature);
  const bob = await app.setUp(BOB, feature);
  const list = (made: SetUp, threadId: string) =>
    made.run(async () => {
      const tool = made.runtime.tools!().find((candidate) => candidate.name === 'computer_list')!;

      return String(await tool.invoke({}, { configurable: { thread_id: threadId } }));
    });

  alice.run(() => alice.context.settings.write({ mode: 'always' }));
  assert.equal(alice.runtime.isBusy!(), false);
  await list(alice, 'alices-chat');
  assert.equal(alice.runtime.isBusy!(), true);
  assert.equal(bob.runtime.isBusy!(), false);
  assert.equal(shortcuts.size, 1);
  assert.match(await list(bob, 'bobs-chat'), /not allowed/, 'one user’s setting is not another’s');

  await bob.close();
  assert.equal(shortcuts.size, 1, 'closing another set-up leaves the shortcut of the one at work');
  await alice.close();
  assert.equal(shortcuts.size, 0);
  assert.equal(alice.runtime.isBusy!(), false);
  assert.match(await list(alice, 'alices-chat'), /has stopped/);

  const again = await app.setUp(ALICE, feature);
  await list(again, 'alices-chat');
  assert.equal(again.runtime.isBusy!(), true, 'the setting is found again');
  await again.close();
});

/** A stand-in for Chrome: it says where it listens and agrees to everything. Each one that runs leaves a file named by its pid. */
function fakeChrome(directory: string): { path: string; alive: () => number } {
  const socketLibrary = createRequire(import.meta.url).resolve('ws');
  const pids = join(directory, 'pids');
  mkdirSync(pids);
  const path = join(directory, 'chrome');
  writeFileSync(
    path,
    `#!${process.execPath}
const { WebSocketServer } = require(${JSON.stringify(socketLibrary)});
require('node:fs').writeFileSync(${JSON.stringify(pids)} + '/' + process.pid, '');
const answers = {
  'Target.createTarget': { targetId: 'target' },
  'Target.attachToTarget': { sessionId: 'session' },
  'Page.getNavigationHistory': { currentIndex: 0, entries: [] },
  'Runtime.evaluate': { result: {} }
};
const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => {
  process.stderr.write('DevTools listening on ws://127.0.0.1:' + server.address().port + '/\\n');
});
server.on('connection', (socket) => socket.on('message', (raw) => {
  const message = JSON.parse(String(raw));
  socket.send(JSON.stringify({ id: message.id, result: answers[message.method] ?? {} }));
}));
`
  );
  chmodSync(path, 0o755);
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);

      return true;
    } catch {
      return false;
    }
  };

  return { path, alive: () => readdirSync(pids).filter((pid) => isAlive(Number(pid))).length };
}

test('browser: each user drives a Chrome of their own, which closing ends, and is busy while a tab is in use', async () => {
  const app = installation();
  const chrome = fakeChrome(app.directory);
  const configured = process.env['PENGY_CHROME_PATH'];
  process.env['PENGY_CHROME_PATH'] = chrome.path;
  const core = { localAccess: { listeningPorts: async () => new Set<number>(), isOffline: () => false, rootsOf: () => [], deniedPaths: [] } } as never;
  const made: SetUp[] = [];
  const setUp = async (ownerId: string) => {
    made.push(await app.setUp(ownerId, browserMain, { core }));

    return made.at(-1)!;
  };

  try {
    const alice = await setUp(ALICE);
    const bob = await setUp(BOB);
    assert.equal(chrome.alive(), 0, 'setting up starts no Chrome');

    await alice.call('open', 'alices-chat', 'alices-tab');
    await bob.call('open', 'bobs-chat', 'bobs-tab');
    assert.equal(chrome.alive(), 2);
    assert.equal(alice.runtime.isBusy!(), false, 'a tab nobody looks at does not count');
    await alice.call('bounds', 'alices-tab', { x: 0, y: 0, width: 800, height: 600 });
    assert.equal(alice.runtime.isBusy!(), true);
    assert.equal(bob.runtime.isBusy!(), false);
    await alice.call('bounds', 'alices-tab', null);
    await alice.call('control', 'alices-tab', true);
    assert.equal(alice.runtime.isBusy!(), true);

    await alice.close();
    assert.equal(chrome.alive(), 1);
    assert.equal(alice.runtime.isBusy!(), false);
    await assert.rejects(alice.call('open', 'alices-chat', 'late'), /closed/);
    await bob.call('open', 'bobs-chat', 'second');

    const again = await setUp(ALICE);
    await again.call('open', 'alices-chat', 'alices-tab');
    assert.equal(chrome.alive(), 2);

    // Closed while Chrome is still starting: that one ends too.
    const carol = await setUp('hub:carol');
    const opening = carol.call('open', 'carols-chat', 'carols-tab').catch(() => 'refused');
    await until(() => carol.runtime.isBusy!(), 'the tab to be on its way');
    await carol.close();
    assert.equal(await opening, 'refused');
    await again.close();
    await bob.close();
    await until(() => chrome.alive() === 0, 'every Chrome to end');
  } finally {
    // What a failed assertion left running; closing twice does no harm.
    for (const one of made) {
      await one.close();
    }

    process.env['PENGY_CHROME_PATH'] = configured;
    if (configured === undefined) {
      delete process.env['PENGY_CHROME_PATH'];
    }
  }
});

test('browser: each user but the local one has an Electron session of their own', () => {
  assert.equal(partitionOf(join('cache', 'browser')), undefined);
  assert.equal(partitionOf(join('cache', 'browser', 'users', 'abc')), 'persist:pengy-browser-abc');
});

/** A GitHub sign-in whose token has run out, with each renewal answered when the test says. */
function expiredSignIn(token: string) {
  let savedRefresh = `refresh-${token}`;
  let savedSecret = 'old';
  let answer!: () => void;
  const asked: string[] = [];
  const ghResolved: ResolvedServer = {
    provider: githubProvider,
    server: { id: 'github', providerId: 'github', baseUrl: 'https://github.com', host: 'github.com', label: 'GitHub', origin: 'public' }
  };
  const glResolved: ResolvedServer = {
    provider: gitlabProvider,
    server: { id: 'gitlab', providerId: 'gitlab', baseUrl: 'https://gitlab.com', host: 'gitlab.com', label: 'GitLab', origin: 'public' }
  };
  const account: GitAccountInfo = {
    id: `gh-${token}`,
    serverId: 'github',
    providerId: 'github',
    host: 'github.com',
    label: 'GitHub',
    method: 'oauth',
    username: '',
    identity: `@${token}`,
    scopes: 'repo',
    pathPrefix: '',
    isAutoApproved: false,
    needsSignIn: false,
    createdAt: 1
  };
  const accounts = {
    stored: async () => ({ account, resolved: ghResolved, secret: savedSecret, refreshToken: savedRefresh, expiresAt: 1, clientId: 'test-client' }),
    update: async (_ownerId: string, _id: string, patch: { secret?: string; refreshToken?: string }) => {
      if (patch.secret) {
        savedSecret = patch.secret;
      }

      if (patch.refreshToken) {
        savedRefresh = patch.refreshToken;
      }

      return account;
    },
    markNeedsSignIn: async () => {}
  } as unknown as GitAccounts;
  const directory = {
    get: async (_ownerId: string, id: string) => (id === 'gitlab' ? glResolved : ghResolved),
    canOfferOAuth: () => true
  } as unknown as GitServerDirectory;

  const auth = new GitAuthenticator({
    accounts,
    directory,
    redirect: { kind: 'loopback' },
    appName: 'Pengy Test',
    openExternal: () => {},
    pushFlowEvent: () => {},
    changed: async () => {},
    fetchFn: (async (url: string) => {
      asked.push(String(url));
      await new Promise<void>((resolve) => (answer = resolve));

      return new Response(JSON.stringify({ access_token: token, refresh_token: `next-${token}` }), { status: 200 });
    }) as typeof fetch
  });

  return { auth, getRefresh: () => savedRefresh, asked, answer: () => answer() };
}

test('git auth: two users renewing at once each get their own token, and closing waits for the renewal', async () => {
  const alice = expiredSignIn('alice');
  const bob = expiredSignIn('bob');
  const alices = alice.auth.secretOf('alice', 'gh-alice');
  const bobs = bob.auth.secretOf('bob', 'gh-bob');
  await until(() => alice.asked.length === 1 && bob.asked.length === 1, 'both to ask for a new token');

  let isClosed = false;
  const closing = alice.auth.dispose().then(() => (isClosed = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(isClosed, false, 'the new refresh token is not saved yet');
  alice.answer();
  await closing;
  assert.equal((await alices)?.secret, 'alice');
  assert.equal(alice.getRefresh(), 'next-alice');

  bob.answer();
  assert.equal((await bobs)?.secret, 'bob');
});

test('git auth: a sign-in held off by another’s leaves nothing behind', async () => {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(LOOPBACK_PORT, '127.0.0.1', resolve));
  const { auth } = expiredSignIn('carol');
  try {
    await assert.rejects(auth.start('carol', { serverId: 'gitlab' }, null), /EADDRINUSE/);
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }

  await auth.start('carol', { serverId: 'gitlab' }, null);
  await auth.dispose();
  await assert.rejects(auth.start('carol', { serverId: 'gitlab' }, null), /closed/);
  const taken = createServer();
  await new Promise<void>((resolve, reject) => taken.once('error', reject).listen(LOOPBACK_PORT, '127.0.0.1', resolve));
  await new Promise((resolve) => taken.close(resolve));
});

test('code review: an open diff and a running review are one user’s, and closing stops the run and records it', async () => {
  const app = installation();
  const repository = join(app.directory, 'repository');
  mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repository });
  git('init', '--quiet');
  writeFileSync(join(repository, 'file.ts'), 'const first = 1;\n');
  git('add', 'file.ts');
  git('commit', '--quiet', '-m', 'first');
  writeFileSync(join(repository, 'file.ts'), 'const second = 2;\n');

  // A model that answers only by being stopped.
  const createChatModel = (async () => ({
    invoke: (_messages: unknown, options: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  })) as never;
  const alice = await app.setUp(ALICE, codeReviewMain, { createChatModel });
  const bob = await app.setUp(BOB, codeReviewMain, { createChatModel });
  const input = { repoPath: repository, baseRef: 'HEAD', headRef: '__WORKING_TREE__' };
  const review = await alice.call<{ session: { id: string } }>('loadGitDiff', input);
  const sessionId = review.session.id;
  await assert.rejects(bob.call('startFullDiffReview', { sessionId }), /Open the diff first/);
  assert.deepEqual(await bob.call('listRecentSessions'), []);

  assert.equal(alice.runtime.isBusy!(), false);
  await alice.call('startFullDiffReview', { sessionId });
  assert.equal(alice.runtime.isBusy!(), true);
  assert.equal(bob.runtime.isBusy!(), false);
  await alice.close();
  assert.equal(alice.runtime.isBusy!(), false);
  assert.equal(alice.events.filter((event) => event.name === 'reviewDone').length, 1);
  assert.equal(bob.events.length, 0);

  const again = await app.setUp(ALICE, codeReviewMain, { createChatModel });
  const reopened = await again.call<{ latestRun: { status: string } }>('loadGitDiff', input);
  assert.equal(reopened.latestRun.status, 'cancelled');
  await again.close();
  await bob.close();
});
