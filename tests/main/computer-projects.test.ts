import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { checkComputerFolders } from '@mempengy/core/computer-folders';
import { ComputerProjects, cloneNameOf } from '@mempengy/core/computer-projects';
import { ProjectStore } from '@mempengy/core/projects';
import { listFolders } from '@mempengy/core/workspace/local';
import type { RuntimeRegistry } from '@mempengy/core/workspace/remote';
import type { RemoteRuntime } from '@mempengy/core/workspace/remote/client';
import { openStores } from '../support/stores';

describe('checking a project’s folders on the computer', () => {
  const there = async () => true;

  it('accepts absolute folders that are there, and cleans their paths', async () => {
    assert.deepEqual(await checkComputerFolders('/work/a', ['/work/b/', '/work/c/../d'], [], there), ['/work/b', '/work/d']);
  });

  it('refuses a folder the computer says is not there, and one that is not absolute', async () => {
    await assert.rejects(
      checkComputerFolders('/work/a', ['/gone'], [], async (path) => path !== '/gone'),
      /\/gone/
    );
    await assert.rejects(checkComputerFolders(null, ['relative/path'], [], there), /relative\/path/);
    await assert.rejects(
      checkComputerFolders('/work/missing', [], [], async () => false),
      /\/work\/missing/
    );
  });

  it('takes a computer that cannot be asked as having the folder', async () => {
    assert.deepEqual(await checkComputerFolders('/work/a', ['/work/b'], [], async () => undefined), ['/work/b']);
  });

  it('does not ask again about a folder that is already linked', async () => {
    const asked: string[] = [];
    await checkComputerFolders('/work/a', ['/work/b'], ['/work/a', '/work/b'], async (path) => {
      asked.push(path);

      return true;
    });
    assert.deepEqual(asked, []);
  });

  it('refuses folders that contain one another, and the root', async () => {
    await assert.rejects(checkComputerFolders('/work/a', ['/work/a/inner'], [], there), /overlaps/);
    await assert.rejects(checkComputerFolders('/work/a/inner', ['/work/a'], [], there), /overlaps/);
    await assert.rejects(checkComputerFolders(null, ['/'], [], there));
    assert.deepEqual(await checkComputerFolders('/work/a', ['/work/ab'], [], there), ['/work/ab'], 'a name that only starts the same is not inside');
  });
});

describe('listing the folders of a machine', () => {
  const root = mkdtempSync(join(tmpdir(), 'listing-'));
  for (const name of ['beta', 'alpha', '.hidden', 'Gamma']) {
    mkdirSync(join(root, name));
  }

  writeFileSync(join(root, 'a-file.txt'), 'x');
  symlinkSync(join(root, 'alpha'), join(root, 'link-to-folder'));
  symlinkSync(join(root, 'a-file.txt'), join(root, 'link-to-file'));
  symlinkSync(join(root, 'nowhere'), join(root, 'broken-link'));

  it('lists folders by name, without files, dot folders or links that do not lead to a folder', () => {
    const listing = listFolders(root);
    assert.deepEqual(listing.folders, ['alpha', 'beta', 'Gamma', 'link-to-folder']);
    assert.equal(listing.path, root);
    assert.equal(listing.parent, join(root, '..').replace(/\/$/, '') || '/');
  });

  it('has no parent at the top, and lists a folder that is not there or not readable as empty', () => {
    assert.equal(listFolders('/').parent, null);
    assert.deepEqual(listFolders(join(root, 'not-here')).folders, []);
    assert.deepEqual(listFolders(join(root, 'a-file.txt')).folders, []);
  });
});

describe('cloning and browsing on the computer', () => {
  interface Call {
    command: string;
    cwd: string;
    folders: string[] | undefined;
    network: boolean | undefined;
  }

  function setup(options: { root?: string; connected?: boolean; reason?: string | null; exit?: number; output?: string } = {}) {
    const calls: Call[] = [];
    const listed: string[] = [];
    const computer = {
      isConnected: options.connected ?? true,
      workspace: {
        tree: {
          folders: async (path: string) => {
            listed.push(path);

            return { path, parent: '/', folders: ['one'] };
          }
        },
        exec: {
          execute: async (
            request: { command: string; cwd: string },
            _workspace: string,
            _settings: unknown,
            call?: { folders?: string[]; network?: boolean }
          ) => {
            calls.push({ command: request.command, cwd: request.cwd, folders: call?.folders, network: call?.network });

            return { exitCode: options.exit ?? 0, output: options.output ?? '', truncated: false, sandboxed: true };
          }
        }
      }
    } as unknown as RemoteRuntime;
    const projects = new ComputerProjects({
      runtimes: { runtimeFor: () => computer } as unknown as Pick<RuntimeRegistry, 'runtimeFor'>,
      rootOf: () => ('root' in options ? options.root : '/workspace'),
      ensureComputer: async () => options.reason ?? null
    });

    return { projects, calls, listed };
  }

  it('names a clone after its repository', () => {
    assert.equal(cloneNameOf('https://github.com/org/my-repo.git'), 'my-repo');
    assert.equal(cloneNameOf('git@github.com:org/other.git'), 'other');
    assert.equal(cloneNameOf('https://host/a/b/'), 'b');
    assert.equal(cloneNameOf('https://host/.git'), 'repository');
    assert.equal(cloneNameOf('ssh://host/odd name$(x)'), 'odd-name--x-');
  });

  it('clones into a folder of its own under the project folder, with the network, and says where', async () => {
    const { projects, calls } = setup();
    const { folder } = await projects.clone('alice', 'w1', ' https://github.com/org/repo.git ');

    assert.match(folder, /^\/workspace\/repos\/repo-[0-9a-f]{6}$/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].network, true);
    assert.deepEqual(calls[0].folders, ['/workspace/repos']);
    assert.equal(calls[0].cwd, '/workspace');
    assert.match(calls[0].command, new RegExp(`git clone -- 'https://github.com/org/repo.git' '${folder}'`));
    assert.match(calls[0].command, /rm -rf/, 'a half-made clone is removed when git fails');
  });

  it('refuses an address that is not a plain repository address, before anything runs', async () => {
    const { projects, calls } = setup();
    for (const address of [
      '',
      '--upload-pack=x',
      '-oProxyCommand=x',
      'file:///etc',
      'http://insecure/x.git',
      "https://host/x'; rm -rf /; '",
      'https://host/x y',
      'https://host/$(id)',
      'https://host/a/../b',
      'ext::sh -c x',
      '/local/path'
    ]) {
      await assert.rejects(projects.clone('alice', 'w1', address), /address of a repository/, address);
    }

    assert.equal(calls.length, 0);
    for (const address of ['https://github.com/org/repo.git', 'ssh://git@host:22/org/repo.git', 'git@github.com:org/repo.git']) {
      await projects.clone('alice', 'w1', address);
    }

    assert.equal(calls.length, 3);
  });

  it('says why the clone failed, in the last lines git printed', async () => {
    const { projects } = setup({ exit: 128, output: "Cloning into 'x'...\nfatal: could not read Username for 'https://github.com'\n" });
    await assert.rejects(projects.clone('alice', 'w1', 'https://github.com/org/private.git'), /could not be cloned.*could not read Username/);
  });

  it('does not clone or browse when this server’s files are its own', async () => {
    const { projects, calls, listed } = setup({ root: undefined });
    assert.equal(await projects.browse('alice', 'w1'), null);
    await assert.rejects(projects.clone('alice', 'w1', 'https://github.com/org/repo.git'), /its own disk/);
    assert.equal(calls.length + listed.length, 0);
  });

  it('says why when there is no computer to ask', async () => {
    const { projects } = setup({ connected: false, reason: 'Your administrator does not let chats start a computer.' });
    await assert.rejects(projects.browse('alice', 'w1'), /does not let chats start a computer/);
    await assert.rejects(projects.clone('alice', 'w1', 'https://github.com/org/repo.git'), /does not let chats start a computer/);
    const unexplained = setup({ connected: false });
    await assert.rejects(unexplained.projects.browse('alice', 'w1'), /No computer is connected/);
  });

  it('starts at the project folder, goes where asked when that is an absolute path, and otherwise stays at the project folder', async () => {
    const { projects, listed } = setup({ root: '/work' });
    const first = await projects.browse('alice', 'w1');
    assert.equal(first?.root, '/work');
    await projects.browse('alice', 'w1', '/work/a/../b');
    await projects.browse('alice', 'w1', 'relative');
    assert.deepEqual(listed, ['/work', '/work/b', '/work']);
  });
});

describe('a project whose files are on the person’s computer', () => {
  async function remoteStores(options: { exists?: (path: string) => boolean | undefined } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'on-computer-'));
    const { appDb, threads } = openStores(join(dir, 'app.db'));
    const projects = new ProjectStore(new DatabaseProjects(appDb), dir);
    projects.computer.rootOf = () => '/workspace';
    const asked: string[] = [];
    projects.computer.folderExistsOn = async (_owner, _workspace, path) => {
      asked.push(path);

      return options.exists?.(path);
    };

    const tree = await projects.tree();
    const ws = tree.workspaces[0].id;

    return { dir, threads, projects, ws, asked };
  }

  it('works in a folder on the computer, and makes nothing on this server', async () => {
    const { projects, threads, ws, dir } = await remoteStores();
    const project = await projects.createProject(ws, 'Notes');
    const inProject = await threads.create(null, 'm', { title: 'Chat', projectId: project.id, parentId: null, workspaceId: ws, mode: 'work' });
    const loose = await threads.create(null, 'm', { title: 'Loose', projectId: null, parentId: null, workspaceId: ws, mode: 'work' });

    assert.equal(await projects.rootOf(inProject.id), `/workspace/projects/${project.id}/files`);
    assert.equal(await projects.rootOf(loose.id), `/workspace/scratch/${loose.id}`);
    assert.equal(existsSync(join(dir, 'scratch')), false, 'no scratch folder was made here');
    assert.equal(existsSync(join(dir, 'projects')), false);
    assert.equal(projects.mainFolderOf(project), `/workspace/projects/${project.id}/files`);
    assert.equal(projects.scratchFolderOf(loose.id), `/workspace/scratch/${loose.id}`);
  });

  it('links a code project to a folder that is on the computer and not on this server', async () => {
    const { projects, threads, ws, asked } = await remoteStores({ exists: (path) => path === '/home/me/app' });
    const project = await projects.createProject(ws, 'App', { folderPath: '/home/me/app', mode: 'code' });
    const chat = await threads.create(null, 'm', { title: 'Chat', projectId: project.id, parentId: null, workspaceId: ws, mode: 'code' });

    assert.equal(await projects.rootOf(chat.id), '/home/me/app', 'no check that the folder is on this server’s disk');
    assert.deepEqual(asked, ['/home/me/app']);
    await assert.rejects(projects.createProject(ws, 'Other', { folderPath: '/home/me/nothing', mode: 'code' }), /\/home\/me\/nothing/);
    const after = await projects.tree();
    assert.equal(after.projects.length, 1, 'the refused project was not made');
  });

  it('checks added folders on the computer when a project changes, and not the ones it already has', async () => {
    const { projects, ws, asked } = await remoteStores({ exists: (path) => path !== '/gone' });
    const project = await projects.createProject(ws, 'App', { folderPath: '/home/me/app', mode: 'code', extraFolders: ['/home/me/lib'] });
    asked.length = 0;

    await projects.updateProject(project.id, { extraFolders: ['/home/me/lib', '/home/me/docs'] });
    assert.deepEqual(asked, ['/home/me/docs']);
    await assert.rejects(projects.updateProject(project.id, { extraFolders: ['/gone'] }), /\/gone/);
    const kept = await projects.getProject(project.id);
    assert.deepEqual(kept?.extraFolders, ['/home/me/lib', '/home/me/docs']);
  });

  it('says which folders are missing by asking the computer, and takes a computer that cannot answer to have them', async () => {
    const answers = new Map<string, boolean | undefined>([
      ['/a', true],
      ['/b', false],
      ['/c', undefined]
    ]);
    const { projects, threads, ws } = await remoteStores({ exists: (path) => answers.get(path) });
    const project = await projects.createProject(ws, 'App', { folderPath: '/a', mode: 'code', extraFolders: ['/b', '/c'] }).catch(() => undefined);

    // `/b` is refused at creation (it is not there); make the project with what exists, then ask about each.
    assert.equal(project, undefined);
    answers.set('/b', true);
    const made = await projects.createProject(ws, 'App', { folderPath: '/a', mode: 'code', extraFolders: ['/b', '/c'] });
    answers.set('/b', false);
    const chat = await threads.create(null, 'm', { title: 'Chat', projectId: made.id, parentId: null, workspaceId: ws, mode: 'code' });

    assert.deepEqual(await projects.missingFolders(made.id), ['/b']);
    assert.deepEqual(await projects.foldersOf(chat.id), { folders: ['/c'], missing: ['/b'], readOnly: false });
  });

  it('still uses this server’s disk when the files are not on a computer', async () => {
    const { projects, ws, dir } = await remoteStores();
    projects.computer.rootOf = () => undefined;
    const project = await projects.createProject(ws, 'Local', { folderPath: dir, mode: 'code' });
    assert.equal(projects.mainFolderOf(project), dir);
    await assert.rejects(projects.createProject(ws, 'Bad', { folderPath: dir, extraFolders: [join(dir, 'missing')] }), /missing/);
    assert.deepEqual(await projects.missingFolders(project.id), []);
  });
});
