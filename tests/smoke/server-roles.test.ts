import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

test('the server refuses a missing provisioner configuration and legacy roles', async (context) => {
  context.after(() => children.forEach((child) => child.kill('SIGKILL')));
  const dataDir = mkdtempSync(join(tmpdir(), 'smoke-server-'));
  const server = start(['--preset', 'docker', '--port', '0', '--data-dir', dataDir], { PENGY_COMPUTE_IMAGE: '', PENGY_COMPUTE_HUB_URL: '' });
  const said = await lineFrom(server, /Cannot start: (.*)/);
  assert.match(said[1], /PENGY_COMPUTE_IMAGE/);
  const legacy = start(['--preset', 'team', '--data-dir', dataDir], {});
  const refused = await lineFrom(legacy, /Use --preset docker.*/);
  assert.match(refused[0], /kubernetes/);
});
