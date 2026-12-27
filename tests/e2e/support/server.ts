/** Starts a built server (`npm run build:server`) on a free port with its own data folder. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { repositoryRoot } from './paths';

export interface TestServer {
  url: string;
  token: string;
  stop: () => Promise<void>;
}

export async function startServer(dataDir: string): Promise<TestServer> {
  const token = randomBytes(24).toString('hex');
  const child = spawn(
    process.execPath,
    [join(repositoryRoot, 'apps/server/dist/index.js'), '--port', '0', '--data-dir', dataDir, '--static-dir', join(repositoryRoot, 'apps/web/dist')],
    {
      cwd: repositoryRoot,
      env: { ...process.env, PENGY_SERVER_TOKEN: token, PENGY_SECRET_KEY: randomBytes(32).toString('hex') },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const listening = output.match(/Listening at (\S+)/);
      if (listening) {
        resolve(listening[1]);
      }
    };

    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => reject(new Error(`The server stopped with code ${code}:\n${output}`)));
  });

  return {
    url,
    token,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
    }
  };
}
