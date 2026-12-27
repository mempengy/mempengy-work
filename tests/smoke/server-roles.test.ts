// The smoke test for the `docker` and `kubernetes` shape, with real processes: a server that runs no commands itself, a computer that
// joins it with a token, work that goes to that computer, the computer killed, and the same computer coming back. CI runs this on every
// change; the container versions of it (a compose file, a chart) wrap the same steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { decodeRpcValue } from '@mempengy/shared/transport';

const entry = join(import.meta.dirname, '../../apps/server/src/index.ts');
const children: ChildProcess[] = [];

function start(args: string[], env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, ['--import', 'tsx', entry, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);

  return child;
}

function lineFrom(child: ChildProcess, pattern: RegExp, ms = 60_000): Promise<RegExpMatchArray> {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`Waited for ${pattern}; got:\n${text}`)), ms);
    const onData = (chunk: Buffer) => {
      text += chunk.toString();
      const match = pattern.exec(text);
      if (match) {
        clearTimeout(timer);
        resolve(match);
      }
    };

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', () => reject(new Error(`Exited while waiting for ${pattern}; got:\n${text}`)));
  });
}

const until = async (check: () => Promise<boolean>, ms = 20_000) => {
  for (const started = Date.now(); Date.now() - started < ms;) {
    if (await check().catch(() => false)) {
      return true;
    }

    await sleep(200);
  }

  return false;
};

test('a server that runs no commands itself serves a joined computer, loses it when it is killed, and gets the same one back', async (context) => {
  context.after(() => children.forEach((child) => child.kill('SIGKILL')));
  const dataDir = mkdtempSync(join(tmpdir(), 'smoke-server-'));
  const project = mkdtempSync(join(tmpdir(), 'smoke-project-'));
  mkdirSync(join(project, 'src'));
  writeFileSync(join(project, 'src', 'from-the-computer.txt'), 'hello');

  const server = start(['--preset', 'docker', '--port', '0', '--data-dir', dataDir], { PENGY_SERVER_TOKEN: 'smoke-token', PENGY_SECRET_KEY: 'smoke-secret' });
  const listening = await lineFrom(server, /Listening at (http:\/\/[^\s]+)/);
  const url = listening[1];
  const healthz = await fetch(`${url}/healthz`);
  const readyz = await fetch(`${url}/readyz`);
  assert.equal(healthz.status, 200);
  assert.equal(readyz.status, 200);

  const call = async (channel: string, ...args: unknown[]) => {
    const response = await fetch(`${url}/api/rpc`, {
      method: 'POST',
      headers: { authorization: 'Bearer smoke-token', 'content-type': 'application/json' },
      body: JSON.stringify({ channel, args })
    });
    const body = (await response.json()) as { ok: boolean; result?: unknown; error?: string };
    if (!body.ok) {
      throw new Error(body.error);
    }

    return decodeRpcValue(body.result) as never;
  };

  const workspace = (await call('workspaces:create', 'Smoke')) as { createdId: string };
  const made = (await call('projects:create', workspace.createdId, 'Smoke project', '', project, 'code', [])) as { createdId: string };
  const thread = (await call('threads:create', 'Smoke chat', made.createdId, workspace.createdId, 'code')) as { id: string };
  const treeText = async () => JSON.stringify(await call('files:tree', thread.id));

  await assert.rejects(call('files:tree', thread.id), /No compute is connected/, 'with no computer joined, the server does not run it on itself');

  const invited = (await call('compute:join', 'smoke computer')) as { joinToken: string };
  const computeDataDir = mkdtempSync(join(tmpdir(), 'smoke-compute-'));
  const startCompute = (extra: Record<string, string>) => start(['--roles', 'compute', '--join', url, '--data-dir', computeDataDir], extra);
  const first = startCompute({ PENGY_JOIN_TOKEN: invited.joinToken });
  const isConnected = async () => ((await call('compute:list')) as { isConnected: boolean }[])[0]?.isConnected === true;
  assert.ok(await until(isConnected), 'the computer joined with its token and connected');
  assert.match(await treeText(), /from-the-computer\.txt/, 'the folder listing came from the computer');
  const runtimeId = ((await call('compute:list')) as { runtimeId: string }[])[0].runtimeId;

  first.kill('SIGKILL');
  assert.ok(await until(async () => !(await isConnected())), 'the server noticed the computer was gone');

  startCompute({});
  assert.ok(await until(isConnected), 'the same computer came back with no token');
  const after = (await call('compute:list')) as { runtimeId: string }[];
  assert.deepEqual(
    after.map((runtime) => runtime.runtimeId),
    [runtimeId],
    'it is the same computer, not a second one'
  );
  assert.match(await treeText(), /from-the-computer\.txt/);
});

test('a server with a sign-in layer and commands on its own machine refuses to start until that is said to be meant, and says why', async (context) => {
  context.after(() => children.forEach((child) => child.kill('SIGKILL')));
  const folder = mkdtempSync(join(tmpdir(), 'smoke-hub-'));
  writeFileSync(join(folder, 'hub.yaml'), 'version: 1\npublicUrl: http://127.0.0.1:1\n');
  const server = start(['--preset', 'team', '--port', '0', '--data-dir', join(folder, 'data'), '--hub-config', join(folder, 'hub.yaml')], {});
  const said = await lineFrom(server, /Cannot start: (.*)/);

  assert.match(said[1], /acknowledge-shared-trust/);
  assert.match(said[1], /--preset docker/);
  const code = await new Promise((resolve) => server.once('exit', resolve));
  assert.equal(code, 1);
});
