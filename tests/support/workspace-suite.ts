import { SnapshotStore } from '@mempengy/core/snapshots';
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { JobManager } from '@mempengy/core/jobs';
import { SandboxManager } from '@mempengy/core/sandbox';
import { SearchService } from '@mempengy/core/search';
import { createLocalWorkspace, type Workspace } from '@mempengy/core/workspace';
import { ComputeRuntime, createLinkPair, RemoteRuntime } from '@mempengy/core/workspace/remote';

async function isRunning(workspace: Workspace, jobId: string) {
  const job = await workspace.jobs.get(jobId);

  return job?.status === 'running';
}

async function hasPrinted(workspace: Workspace, jobId: string, text: string) {
  const output = await printed(workspace, jobId);

  return output.includes(text);
}

async function printed(workspace: Workspace, jobId: string) {
  const output = await workspace.jobs.output(jobId);

  return output.text;
}

export const UNSANDBOXED = { enabled: false, network: true } as const;

export interface Fixture {
  workspace: Workspace;
  folder: string;
  close: () => void | Promise<void>;
}

function makeLocalParts() {
  const sandbox = new SandboxManager();
  const jobs = new JobManager(() => {}, sandbox);
  const folder = mkdtempSync(join(tmpdir(), 'workspace-'));
  const workspace = createLocalWorkspace({
    sandbox,
    jobs,
    search: new SearchService(),
    snapshots: new SnapshotStore(mkdtempSync(join(tmpdir(), 'snapshots-')))
  });

  return { workspace, jobs, folder, close: () => jobs.killAll() };
}

export function makeLocalWorkspace(): Fixture {
  return makeLocalParts();
}

/** The same workspace, reached through the executor channel: control sends every operation as JSON frames to a compute runtime that serves it. */
export function makeRemoteWorkspace(
  options: { graceMs?: number } = {}
): Fixture & { local: Workspace; runtime: RemoteRuntime; compute: ComputeRuntime; reconnect: () => void; drop: () => void } {
  const parts = makeLocalParts();
  const local = parts.workspace;
  const runtime = new RemoteRuntime(options);
  const compute = new ComputeRuntime(parts.workspace, { runtimeId: 'test-runtime', ...options });
  let current: ReturnType<typeof createLinkPair> | null = null;
  const connect = () => {
    current = createLinkPair();
    runtime.attach(current[0]);
    compute.attach(current[1]);
  };

  connect();

  return {
    workspace: runtime.workspace,
    local,
    folder: parts.folder,
    runtime,
    compute,
    reconnect: connect,
    drop: () => current?.[0].close(),
    close: () => {
      compute.stop();
      runtime.close();
      parts.jobs.killAll();
    }
  };
}

/** The behaviour every workspace must have, run against the local one and against one reached over the executor channel. */
export function defineWorkspaceSuite(label: string, make: () => Fixture): void {
  const test = (name: string, fn: () => void | Promise<void>) => nodeTest(`${label}: ${name}`, fn);

  test('exec runs a command in the workspace folder', async () => {
    const { workspace, folder, close } = make();
    try {
      writeFileSync(join(folder, 'marker.txt'), 'here');
      const result = await workspace.exec.execute({ command: 'ls', cwd: folder, env: {}, timeoutSec: 20 }, folder, UNSANDBOXED);

      assert.equal(result.exitCode, 0);
      assert.match(result.output, /marker\.txt/);
    } finally {
      close();
    }
  });

  test('files writes and reads inside the folder, and mounts an added folder at its own path', async () => {
    const { workspace, folder, close } = make();
    const added = mkdtempSync(join(tmpdir(), 'workspace-added-'));
    try {
      writeFileSync(join(added, 'notes.txt'), 'added folder\n');
      const files = workspace.files({ workspace: folder, folders: [added] });

      const written = await files.write('/a.txt', 'one\ntwo\n');
      assert.equal(written.error, undefined);
      assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'one\ntwo\n');

      const read = await files.read('/a.txt');
      assert.match(JSON.stringify(read), /two/);

      const fromAdded = await files.read(`${added}/notes.txt`);
      assert.match(JSON.stringify(fromAdded), /added folder/);
    } finally {
      close();
    }
  });

  test('files refuses a path outside the folder', async () => {
    const { workspace, folder, close } = make();
    try {
      mkdirSync(join(folder, 'inside'));
      const files = workspace.files({ workspace: folder });
      const sibling = join(folder, '..', 'outside-' + basename(folder));
      writeFileSync(sibling, 'private-content');
      const outside = await files.read('/../' + basename(sibling));
      rmSync(sibling);

      assert.doesNotMatch(JSON.stringify(outside), /private-content/);
    } finally {
      close();
    }
  });

  test('search finds text and files in the folder', async () => {
    const { workspace, folder, close } = make();
    try {
      mkdirSync(join(folder, 'src'));
      writeFileSync(join(folder, 'src', 'a.ts'), 'export const needleValue = 1;\n');
      const text = await workspace.search.text(folder, { pattern: 'needleValue' });
      const found = await workspace.search.files(folder, { glob: '*.ts' });

      assert.match(text.text, /src\/a\.ts/);
      assert.deepEqual(found.files, ['src/a.ts']);
    } finally {
      close();
    }
  });

  test('jobs start a command, report its output and stop it', async () => {
    const { workspace, folder, close } = make();
    try {
      const job = await workspace.jobs.start('chat-1', folder, 'echo started; sleep 30', { sandbox: UNSANDBOXED });
      assert.equal(job.status, 'running');

      for (let attempt = 0; attempt < 50 && !(await hasPrinted(workspace, job.id, 'started')); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      assert.match(await printed(workspace, job.id), /started/);
      const listed = await workspace.jobs.list('chat-1');
      assert.equal(listed.length, 1);
      assert.deepEqual(await workspace.jobs.listeningPorts('chat-1'), []);

      await workspace.jobs.kill(job.id);
      for (let attempt = 0; attempt < 50 && (await isRunning(workspace, job.id)); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      assert.equal(await isRunning(workspace, job.id), false);
    } finally {
      close();
    }
  });

  test('a job read from the workspace is a copy: it does not change until it is read again', async () => {
    const { workspace, folder, close } = make();
    try {
      const job = await workspace.jobs.start('chat-2', folder, 'sleep 30', { sandbox: UNSANDBOXED });
      await workspace.jobs.kill(job.id);
      for (let attempt = 0; attempt < 50 && (await isRunning(workspace, job.id)); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      assert.equal(job.status, 'running');
      assert.equal(await isRunning(workspace, job.id), false);
    } finally {
      close();
    }
  });

  test('context reports the folder map, the project notes and the nested instructions of a folder', async () => {
    const { workspace, folder, close } = make();
    try {
      mkdirSync(join(folder, 'src', 'feature'), { recursive: true });
      writeFileSync(join(folder, 'AGENTS.md'), 'Root rules.');
      writeFileSync(join(folder, 'src', 'feature', 'AGENTS.md'), 'Feature rules.');
      writeFileSync(join(folder, 'src', 'feature', 'a.ts'), 'export {};\n');

      assert.equal(await workspace.context.projectNotes(folder), 'Root rules.');
      assert.equal(await workspace.context.projectNotes(join(folder, 'src')), '');
      assert.match(await workspace.context.repoMap(folder), /<repo_map>/);

      const nested = await workspace.context.scopedInstructions(folder, [], 'src/feature/a.ts', 'file');

      assert.deepEqual(
        nested.map((rule) => [rule.directory, rule.text]),
        [[join('src', 'feature'), 'Feature rules.']]
      );
    } finally {
      close();
    }
  });

  test('currentVersion is known only for a file the chat read, and goes away when the file changes', async () => {
    const { workspace, folder, close } = make();
    try {
      writeFileSync(join(folder, 'a.txt'), 'one');
      const files = workspace.files({ workspace: folder });

      assert.equal(await files.currentVersion('/a.txt', 'chat-1'), null);
      await files.read('/a.txt');
      // The record is per chat: the read above ran outside a run, so it belongs to the chat with no id.
      assert.equal(await files.currentVersion('/a.txt', 'chat-1'), null);
      const version = await files.currentVersion('/a.txt', '');
      assert.match(version ?? '', /^hash:/);

      writeFileSync(join(folder, 'a.txt'), 'two');
      assert.equal(await files.currentVersion('/a.txt', ''), null);
      assert.equal(await files.currentVersion('/../outside.txt', ''), null);
    } finally {
      close();
    }
  });

  test('realPath follows links, and gives back the path when it cannot', async () => {
    const { workspace, folder, close } = make();
    try {
      const link = join(folder, 'link');
      symlinkSync(folder, link);

      assert.equal(await workspace.context.realPath(link), realpathSync(folder));
      assert.equal(await workspace.context.realPath('/no/such/place'), '/no/such/place');
    } finally {
      close();
    }
  });

  test('context finds the project checks, the JDK, the diagnostics plan and a folder-relative path', async () => {
    const { workspace, folder, close } = make();
    try {
      writeFileSync(join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
      mkdirSync(join(folder, 'src'));
      writeFileSync(join(folder, 'src', 'run.py'), 'print(1)\n');
      writeFileSync(join(folder, 'data.json'), '{ nope');

      const found = await workspace.context.checks(folder);
      assert.equal(found.source, 'detected');
      assert.ok(found.checks.some((check) => check.name === 'test'));
      assert.equal(await workspace.context.javaHome(folder), null);

      const python = await workspace.context.diagnose(folder, '/src/run.py');
      assert.equal(python.relativePath, join('src', 'run.py'));
      assert.equal(python.plan?.name, 'python');
      assert.equal(python.syntaxProblem, null);
      // A plan is plain data, so it can cross a connection.
      assert.deepEqual(JSON.parse(JSON.stringify(python.plan)), python.plan);

      const json = await workspace.context.diagnose(folder, 'data.json');
      assert.equal(json.plan, null);
      assert.match(json.syntaxProblem ?? '', /json: syntax error in data\.json/);

      assert.equal(await workspace.context.relativePath(folder, '/src/run.py'), join('src', 'run.py'));
      await assert.rejects(workspace.context.relativePath(folder, '../outside'), /outside the workspace/);
      await assert.rejects(workspace.context.diagnose(folder, '../outside'), /outside the workspace/);
    } finally {
      close();
    }
  });

  test('the tracker, the tree and git answer from the folder', async () => {
    const { workspace, folder, close } = make();
    try {
      writeFileSync(join(folder, 'a.txt'), 'one');
      await workspace.tracker.snapshot('chat-1', folder, '/a.txt');
      writeFileSync(join(folder, 'a.txt'), 'two');
      // A second snapshot does not replace the first: it is the content before the agent's first change.
      await workspace.tracker.snapshot('chat-1', folder, '/a.txt');

      const changes = await workspace.tracker.changes('chat-1', folder);
      assert.deepEqual(
        changes.map((change) => [change.path, change.status, change.before]),
        [['a.txt', 'M', 'one']]
      );
      await workspace.tracker.forget('chat-1');
      assert.deepEqual(await workspace.tracker.changes('chat-1', folder), []);

      const tree = await workspace.tree.list(folder);
      assert.deepEqual(
        tree.map((node) => node.path),
        ['a.txt']
      );
      assert.equal(await workspace.git.state(folder), null);
      assert.deepEqual(await workspace.git.changes(folder), []);
      assert.equal(await workspace.snapshots.available(folder), true);
    } finally {
      close();
    }
  });

  test('the panel finds paths safely, reads, adds and removes files, and keeps the working folders', async () => {
    const { workspace, folder, close } = make();
    try {
      const added = mkdtempSync(join(tmpdir(), 'panel-added-'));
      const real = realpathSync(folder);
      const { panel } = workspace;

      assert.equal(await panel.locate(folder, [], '/notes/a.txt'), join(real, 'notes', 'a.txt'));
      assert.equal(await panel.locate(folder, [added], join(added, 'b.txt')), join(realpathSync(added), 'b.txt'));
      await assert.rejects(panel.locate(folder, [], '../outside.txt'), /outside the folder/);

      const saved = await panel.upload(folder, '/notes/a.txt', new Uint8Array([104, 105]));
      assert.deepEqual(saved, { path: 'notes/a.txt', size: 2 });
      assert.equal(await panel.upload(folder, '/.git/config', new Uint8Array([1])), null);
      assert.equal(await panel.upload(folder, '.', new Uint8Array([1])), null);

      const file = join(real, 'notes', 'a.txt');
      const found = await panel.stat(file);
      assert.equal(found?.isFile, true);
      assert.equal(found?.size, 2);
      const folderStat = await panel.stat(join(real, 'notes'));
      assert.equal(folderStat?.isDirectory, true);
      assert.equal(await panel.stat(join(real, 'missing')), null);
      assert.equal(Buffer.from(await panel.readBytes(file)).toString(), 'hi');

      assert.equal(await panel.remove(real, [folder, added]), false);
      assert.equal(await panel.remove(file, [folder, added]), true);
      assert.equal(await panel.stat(file), null);
    } finally {
      close();
    }
  });
}
