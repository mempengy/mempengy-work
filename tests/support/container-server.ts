// The server of the design with containers as it ships: its built entry, on PostgreSQL, starting containers as processes, with a fake
// model vendor and a fake git host. People are signed in through its HTTP API and listen on its WebSocket.
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { WebSocket } from 'ws';

export const ROOT = resolve(import.meta.dirname, '../..');
const ENTRY = 'apps/server/dist/index.js';
const WAIT_MS = 60_000;

export async function buildServer(): Promise<void> {
  await promisify(execFile)('npm', ['run', 'build', '-w', '@mempengy/server'], { cwd: ROOT });
}

export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));

  return port;
}

export async function eventually<Result>(check: () => Result | Promise<Result>, what: string, describe: () => string = () => ''): Promise<Result> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const result = await check();
    if (result) {
      return result;
    }

    assert.ok(Date.now() < until, `Timed out waiting for ${what}\n${describe()}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** A Hub where each name signs in with a token of its own. */
export function writeHubConfig(folder: string, publicUrl: string, names: readonly string[]) {
  const file = join(folder, 'hub.yaml');
  const tokens = Object.fromEntries(names.map((name) => [name, `${name}-access-token-123456`]));
  const authenticators = names
    .map((name) => `  ${name}:\n    module: '@mempengy/authenticator-token'\n    options: { token: { env: TEST_TOKEN_${name.toUpperCase()} } }`)
    .join('\n');
  writeFileSync(file, `version: 1\npublicUrl: ${publicUrl}\nstorage:\n  quota: 200MB\nauthenticators:\n${authenticators}\n`);
  const environment = Object.fromEntries(names.map((name) => [`TEST_TOKEN_${name.toUpperCase()}`, tokens[name]]));

  return { file, tokens, environment };
}

export function startServer({ port, hubConfig, environment }: { port: number; hubConfig: string; environment: NodeJS.ProcessEnv }) {
  let output = '';
  const child: ChildProcess = spawn(process.execPath, [ENTRY, '--port', String(port), '--hub-config', hubConfig, '--acknowledge-shared-trust'], {
    cwd: ROOT,
    env: environment
  });
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    child,
    exited,
    output: () => output,
    async ready() {
      await eventually(
        async () => {
          assert.equal(child.exitCode, null, `the server ended:\n${output}`);

          return fetch(`${url}/readyz`).then(
            (response) => response.ok,
            () => false
          );
        },
        'the server',
        () => output
      );
    },
    async stop() {
      child.kill('SIGTERM');
      await exited;
    }
  };
}

/** The processes that run a user's container for the server on `dataDir`. */
export function containerProcesses(dataDir: string): number[] {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        const variables = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
        const isOfThisServer = variables.some((variable) => variable.startsWith(`PENGY_CONTAINER_DATA=${dataDir}/`));
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');

        // A command the agent runs inherits the variables of the container; only the container itself runs the server's entry.
        return isOfThisServer && command.includes('container');
      } catch {
        return false;
      }
    })
    .map(Number);
}

export interface Received {
  channel: string;
  payload: unknown;
}

/** One signed-in person with one window. */
export async function signIn(serverUrl: string, name: string, token: string) {
  const response = await fetch(`${serverUrl}/auth/${name}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token })
  });
  assert.equal(response.status, 200, await response.clone().text());
  const { token: session } = (await response.json()) as { token: string };
  const clientId = `${name}-window`;
  const authorization = `Bearer ${session}`;
  const received: Received[] = [];
  let socket: WebSocket | undefined;
  /** The server the window talks to. */
  let current = serverUrl;

  const attempt = async (channel: string, args: unknown[], { lend, windowId = clientId }: { lend?: ModelLend; windowId?: string } = {}) => {
    const answer = await fetch(`${current}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization, 'x-pengy-client-id': windowId },
      body: JSON.stringify({ channel, args, ...(lend ? { lend } : {}) })
    });

    return (await answer.json()) as { ok: boolean; result?: unknown; error?: string };
  };

  const person = {
    name,
    received,
    async listen(url = current) {
      current = url;
      socket?.close();
      socket = new WebSocket(`${url.replace('http', 'ws')}/api/events?clientId=${clientId}`, { headers: { authorization } });
      socket.on('message', (message) => received.push(JSON.parse(String(message)) as Received));
      await new Promise<void>((done, fail) => {
        socket!.once('open', () => done());
        socket!.once('error', fail);
      });
    },
    attempt: (channel: string, ...args: unknown[]) => attempt(channel, args),
    /** A call that lends a key for its turn, as a person's desktop sends it. */
    async lending(lend: ModelLend, channel: string, ...args: unknown[]) {
      const answer = await attempt(channel, args, { lend });
      assert.ok(answer.ok, `${name} ${channel}: ${answer.error}`);
    },
    async call<Result = unknown>(channel: string, ...args: unknown[]): Promise<Result> {
      const answer = await attempt(channel, args);
      assert.ok(answer.ok, `${name} ${channel}: ${answer.error}`);

      return answer.result as Result;
    },
    /** A call made in another of the person's windows, which this one hears of. */
    async callElsewhere(channel: string, ...args: unknown[]) {
      const answer = await attempt(channel, args, { windowId: `${name}-other-window` });
      assert.ok(answer.ok, `${name} ${channel}: ${answer.error}`);
    },
    get: (path: string) => fetch(`${current}${path}`, { headers: { authorization } }),
    putBlob: (body: Uint8Array) =>
      fetch(`${current}/api/blobs`, {
        method: 'PUT',
        headers: { authorization, 'content-type': 'application/octet-stream' },
        body: new Uint8Array(body).buffer
      }),
    /** What this window was told of a chat, as text. */
    heard: (threadId: string) => JSON.stringify(received.filter((event) => (event.payload as { threadId?: string })?.threadId === threadId)),
    close: () => socket?.close()
  };
  await person.listen();

  return person;
}

export type Person = Awaited<ReturnType<typeof signIn>>;

export const temporary = (parent: string, name: string) => mkdtempSync(join(parent, `${name}-`));
