import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { startControl, type Control } from '../support/container-control';
import { startVendor } from '../support/fake-vendor';

const ROOT = resolve(import.meta.dirname, '../..');
const HOST = 'git.example.test';
const VENDOR_ORIGIN = 'https://models.example.test';
const MODEL = 'custom-fake:fake-model';

async function setUp(context: { after(hook: () => unknown): void }, options: Parameters<typeof startControl>[0] = {}) {
  const control = await startControl(options);
  const vendor = await startVendor();
  const home = mkdtempSync(join(tmpdir(), 'container-home-'));
  const processes: ChildProcess[] = [];
  context.after(async () => {
    processes.forEach((child) => child.kill('SIGKILL'));
    vendor.close();
    await control.close().catch(() => undefined);
    rmSync(home, { recursive: true, force: true });
  });
  control.upstreams.set(VENDOR_ORIGIN, { target: vendor.url, headers: { authorization: 'Bearer the-real-key' } });
  const setup = control.setup('ada');
  setup.settings = {
    customProviders: [{ id: 'custom-fake', name: 'Fake', baseUrl: `${VENDOR_ORIGIN}/v1` }],
    models: [{ provider: 'custom-fake', id: 'fake-model' }],
    activeModel: MODEL,
    permissionMode: 'auto',
    onboarded: true
  };
  setup.providers = [{ id: 'custom-fake', isConnected: true, origins: [VENDOR_ORIGIN] }];
  setup.gitHosts = [HOST];

  /** A new container of the user, as a process of its own. Each has a disk of its own unless one is given. */
  const start = () => {
    const disk = mkdtempSync(join(home, 'disk-'));
    let output = '';
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts', 'container'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: disk,
        NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
        PENGY_AGENT_IN_CONTAINER: '1',
        // A desktop feature asks for Electron, which a container does not have; without this the package here would try to fetch it.
        ELECTRON_OVERRIDE_DIST_PATH: join(disk, 'no-electron'),
        PENGY_CONTAINER_HUB_URL: control.url,
        PENGY_CONTAINER_DATA: join(disk, 'data'),
        PENGY_WORKSPACE_ROOT: join(disk, 'workspace')
      }
    });
    child.stdin.end(`${control.startContainer('ada')}\n`);
    processes.push(child);
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));

    return { child, disk, exited, output: () => output, workspace: join(disk, 'workspace') };
  };

  const ready = async (container: ReturnType<typeof start>) => {
    await Promise.race([
      control.ready('ada'),
      container.exited.then((code) => Promise.reject(new Error(`The container ended with ${code}:\n${container.output()}`)))
    ]);
  };

  return { control, vendor, start, ready };
}

async function hasSaid(control: Control, chatId: string, text: string) {
  const transcript = await transcriptOf(control, chatId);

  return transcript.includes(text);
}

async function createChat(control: Control, projectId: string | null = null) {
  return control.dataOf('ada').threads.create({
    title: 'Test',
    titleSource: 'user',
    workspace: null,
    model: MODEL,
    projectId,
    parentId: null,
    workspaceId: null,
    mode: 'work',
    permission: 'auto',
    sandbox: false
  });
}

/** What the transcript holds, as text. */
const transcriptOf = async (control: Control, chatId: string) => JSON.stringify(await control.dataOf('ada').transcripts.load(chatId));

const count = (text: string, part: string) => text.split(part).length - 1;

const answered = (control: Control, chatId: string, words: string) =>
  control.until(
    () => control.log.frames.some((frame) => frame.type === 'event' && frame.channel === 'chat:delta' && JSON.stringify(frame.payload).includes(words)),
    `an answer with ${words}`
  );

async function send(control: Control, chatId: string, text: string) {
  await control.call('ada', 'chat:attach', []);
  await control.call('ada', 'agent:send', [chatId, text]);
}

async function eventually(check: () => Promise<boolean>, what: string) {
  const until = Date.now() + 30_000;
  while (!(await check())) {
    assert.ok(Date.now() < until, `Timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

test('a chat with a tool call is run and continued, through the gateway, with no secret in the container', { timeout: 90_000 }, async (context) => {
  const { control, vendor, start, ready } = await setUp(context);
  const chat = await createChat(control);
  const container = start();
  await ready(container);

  await send(control, chat.id, 'RUN: echo from-the-tool; cat /proc/[0-9]*/environ 2>/dev/null | tr "\\\\0" "\\\\n" | grep -c "^PENGY_JOIN_TOKEN="');
  await answered(control, chat.id, 'answer to: RUN');
  await eventually(async () => hasSaid(control, chat.id, 'answer to: RUN'), 'the answer to be saved');
  const first = await transcriptOf(control, chat.id);
  assert.match(first, /from-the-tool/);

  await control.call('ada', 'agent:send', [chat.id, 'and then?']);
  await eventually(async () => hasSaid(control, chat.id, 'answer to: and then?'), 'the second answer');
  const lastRequest = vendor.requests.filter((request) => request.chat === chat.id).at(-1)!;
  assert.ok(JSON.stringify(lastRequest.messages).includes('from-the-tool'), 'the second message continues the chat');
  assert.equal(lastRequest.authorization, 'Bearer the-real-key', 'the gateway adds the key');
  assert.ok(control.log.gateway.every((request) => !JSON.stringify(request.headers).includes('the-real-key')));

  control.stop('ada', 'shutdown');
  const code = await container.exited;
  assert.equal(code, 0, container.output());
});

test('a connection dropped in the middle of a run and an answer lost after a save double nothing', { timeout: 90_000 }, async (context) => {
  const { control, vendor, start, ready } = await setUp(context);
  const chat = await createChat(control);
  const container = start();
  await ready(container);
  control.loseAnswers('transcripts.append', 2);

  await send(control, chat.id, 'HOLD please');
  await control.until(() => vendor.held.length > 0, 'the model to be asked');
  control.dropConnections();
  vendor.release();
  await ready(container);
  await eventually(async () => hasSaid(control, chat.id, 'answer to: HOLD'), 'the answer to be saved');
  await new Promise((done) => setTimeout(done, 500));
  const transcript = await transcriptOf(control, chat.id);
  // The answer quotes the message, so it holds its words a second time.
  assert.equal(count(transcript, 'answer to: HOLD please'), 1, 'the answer is kept once');
  assert.equal(count(transcript, 'HOLD please'), 2, 'the message is kept once');
});

test('a container killed in the middle of a run is followed by one that carries the chat on', { timeout: 90_000 }, async (context) => {
  const { control, vendor, start, ready } = await setUp(context);
  const chat = await createChat(control);
  const first = start();
  await ready(first);
  await send(control, chat.id, 'HOLD, then die');
  await control.until(() => vendor.held.length > 0, 'the model to be asked');
  first.child.kill('SIGKILL');
  await first.exited;
  vendor.release();

  const second = start();
  await ready(second);
  await control.call('ada', 'agent:send', [chat.id, 'are you there?']);
  await eventually(async () => hasSaid(control, chat.id, 'answer to: are you there?'), 'the next answer');
  assert.ok(JSON.stringify(vendor.requests.at(-1)!.messages).includes('HOLD, then die'), 'the chat before the kill is there');
});

test('unsaved git work is saved when the container stops and restored by the next one', { timeout: 120_000 }, async (context) => {
  const { control, start, ready } = await setUp(context);
  const bare = control.createRepository(HOST, 'team/app.git', { 'readme.md': 'hello\n' });
  const stored = control.dataOf('ada');
  await stored.projects.seed();
  const tree = await stored.projects.tree();
  const [workspace] = tree.workspaces;
  const project = await stored.projects.createProject({
    workspaceId: workspace.id,
    name: 'App',
    instructions: '',
    folderPath: null,
    mode: 'work',
    extraFolders: []
  });
  control.setRemote(project.id, `https://${HOST}/team/app.git`);
  const chat = await createChat(control, project.id);

  const first = start();
  await ready(first);
  await send(
    control,
    chat.id,
    'RUN: echo changed >> readme.md && echo new > new.txt && git config user.email a@b.test && git config user.name A && git add new.txt'
  );
  await control.until(() => (control.saved.get(`ada/${project.id}`)?.length ?? 0) > 0, 'the work to be saved after the run');
  control.stop('ada', 'idle');
  const code = await first.exited;
  assert.equal(code, 0, first.output());

  const second = start();
  await ready(second);
  await control.call('ada', 'agent:send', [chat.id, 'RUN: cat readme.md new.txt; git status --short']);
  await eventually(async () => hasSaid(control, chat.id, 'A  new.txt'), 'the restored work to be seen');
  const transcript = await transcriptOf(control, chat.id);
  assert.match(transcript, /hello\\\\?n(.|\\n)*changed/);
  const log = await promisify(execFile)('git', ['log', '--format=%s', 'main'], { cwd: bare });
  assert.equal(log.stdout.trim().split('\n').length, 1, 'nothing was pushed');
  assert.ok(readFileSync(join(second.workspace, 'projects', project.id, 'files', 'new.txt'), 'utf8').includes('new'));
});

test('a container that is replaced stops at once and saves nothing', { timeout: 60_000 }, async (context) => {
  const { control, start, ready } = await setUp(context);
  const chat = await createChat(control);
  const first = start();
  await ready(first);
  await send(control, chat.id, 'hello');
  await eventually(async () => hasSaid(control, chat.id, 'answer to: hello'), 'the answer');
  control.raiseEpoch('ada');
  control.stop('ada', 'replaced');
  const code = await first.exited;
  assert.equal(code, 10, first.output());
});

test('a run is cut off at the deadline of a stop, and a container that lost the control plane leaves', { timeout: 90_000 }, async (context) => {
  const { control, vendor, start, ready } = await setUp(context, { orphanExitMs: 1500 });
  const chat = await createChat(control);
  const first = start();
  await ready(first);
  await send(control, chat.id, 'HOLD for ever');
  await control.until(() => vendor.held.length > 0, 'the model to be asked');
  control.stop('ada', 'upgrade', 4000);
  const code = await first.exited;
  assert.equal(code, 0, first.output());
  assert.match(await transcriptOf(control, chat.id), /HOLD for ever/);

  const second = start();
  await ready(second);
  second.child.kill('SIGTERM');
  assert.equal(await second.exited, 0, second.output());

  const third = start();
  await ready(third);
  await control.close();
  assert.equal(await third.exited, 11, third.output());
});

test('a save that fails is told in the chat and tried again by itself', { timeout: 90_000 }, async (context) => {
  const { control, start, ready } = await setUp(context);
  control.createRepository(HOST, 'team/app.git', { 'readme.md': 'hello\n' });
  const stored = control.dataOf('ada');
  await stored.projects.seed();
  const tree = await stored.projects.tree();
  const [workspace] = tree.workspaces;
  const project = await stored.projects.createProject({
    workspaceId: workspace.id,
    name: 'App',
    instructions: '',
    folderPath: null,
    mode: 'work',
    extraFolders: []
  });
  control.setRemote(project.id, `https://${HOST}/team/app.git`);
  const chat = await createChat(control, project.id);
  const container = start();
  await ready(container);
  control.refuse('over_limit', 1, (path) => path.includes('/saved-work/'));

  await send(control, chat.id, 'RUN: echo changed >> readme.md');
  await eventually(async () => hasSaid(control, chat.id, 'was not saved'), 'the failure to be told in the chat');
  await control.until(() => (control.saved.get(`ada/${project.id}`)?.length ?? 0) > 0, 'the save to be tried again');
  await eventually(async () => hasSaid(control, chat.id, 'Your work is saved now.'), 'the person to be told it is saved');
});

test('what the agent keeps outside a project reaches the control plane, and the next container has it', { timeout: 120_000 }, async (context) => {
  const { control, vendor, start, ready } = await setUp(context);
  const chat = await createChat(control);
  const first = start();
  await ready(first);

  await send(control, chat.id, 'TOOL: memory_save {"note":"Prefers short answers"}');
  await control.until(() => !!control.setup('ada').documents['memory.json']?.includes('Prefers short answers'), 'the note to be kept');
  await eventually(async () => hasSaid(control, chat.id, 'answer to: TOOL'), 'the answer');

  await send(control, chat.id, 'RUN: mkdir -p outputs && echo "a,b" > outputs/table.csv && echo scratch > notes.txt');
  await eventually(async () => hasSaid(control, chat.id, 'are not kept'), 'the person to be told the folder is not kept');
  const isStored = async () => {
    const stored = await control.dataOf('ada').artifacts.list(chat.id);

    return stored.some((entry) => entry.title === 'table');
  };

  await eventually(isStored, 'the output to be stored');
  control.stop('ada', 'idle');
  assert.equal(await first.exited, 0, first.output());

  const second = start();
  await ready(second);
  const other = await createChat(control);
  await send(control, other.id, 'hello again');
  await eventually(async () => hasSaid(control, other.id, 'answer to: hello again'), 'the answer');
  assert.ok(JSON.stringify(vendor.requests.filter((request) => request.chat === other.id).at(0)!.messages).includes('Prefers short answers'));
});
