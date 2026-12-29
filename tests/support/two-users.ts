/**
 * Two Hub users and the local user on one real server, with a fake model provider and no network. The tests that use it say what one
 * user may see and change of another's: nothing.
 *
 * Everything Alice writes carries {@link ALICE_MARK}, so a leak shows as that word in something Bob or the local user was given.
 */
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { bootCore, type CoreRuntime } from '@mempengy/server/boot-core';
import { runAsUser } from '@mempengy/server/identity';
import { createNodePlatform, requestClient } from '@mempengy/core/platform/node-platform';
import type { EventHub } from '@mempengy/core/platform/types';
import { createComputeRuntime, createLinkPair, type RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { storageRegistry } from '@mempengy/core/storage';
import { createOwnDatabase, type OwnDatabase } from './postgres';
import { UNSANDBOXED } from './workspace-suite';

export const ALICE_MARK = 'alicemark';

export const USERS = ['alice', 'bob', 'local'] as const;
export type User = (typeof USERS)[number];

export const ownerIdOf = (user: User) => (user === 'local' ? 'local' : `hub:${user}`);
export const clientIdOf = (user: User) => `${user}-window`;

/** Runs `work` as a request of `user`'s does on the server. Every call here names its user: none relies on there being no one. */
export function actAs<Result>(user: User, work: () => Result): Result {
  return runAsUser({ issuer: 'two-users-test', id: ownerIdOf(user), sessionGeneration: user, claims: {} }, () => requestClient.run(clientIdOf(user), work));
}

export async function waitUntil(isDone: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await isDone())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting until ${what}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Everything a value says, as one string: bytes and data URLs are read as text, so that nothing hides in them. */
export function textOf(value: unknown): string {
  return (
    JSON.stringify(value, function (this: Record<string, unknown>, key: string, serialized: unknown) {
      const original = this[key];
      if (original instanceof Uint8Array) {
        return Buffer.from(original).toString('utf8');
      }

      if (original instanceof Map || original instanceof Set) {
        return [...original];
      }

      if (typeof serialized === 'string' && serialized.startsWith('data:') && serialized.includes(';base64,')) {
        return Buffer.from(serialized.slice(serialized.indexOf(';base64,') + 8), 'base64').toString('utf8');
      }

      return serialized;
    }) ?? 'undefined'
  );
}

export const mentionsAlice = (value: unknown) => textOf(value).toLowerCase().includes(ALICE_MARK);

// ---- The fake of everything outside the server ----

export interface SentRequest {
  method: string;
  url: string;
  authorization: string;
  body: string;
}

/** Holds requests that match until released, so a test can have two users' calls under way at the same moment. */
export interface Hold {
  held: SentRequest[];
  release(): void;
}

interface ChatMessage {
  role: string;
  content: unknown;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });

/** The answer of `/chat/completions`, streamed or not: a tool call, or plain words. */
function completion(isStreamed: boolean, words: string, call: { name: string; args: unknown } | undefined, headers: Record<string, string>): Response {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const toolCall = call && { index: 0, id: `call-${call.name}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } };
  const finish = call ? 'tool_calls' : 'stop';
  const base = { id: 'completion-1', created: 1, model: 'model-a' };
  if (!isStreamed) {
    const message = { role: 'assistant', content: call ? null : words, ...(toolCall ? { tool_calls: [toolCall] } : {}) };

    return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage }, 200, headers);
  }

  const delta = { role: 'assistant', ...(toolCall ? { tool_calls: [toolCall] } : { content: words }) };
  const chunks = [
    { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] },
    { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }], usage }
  ];

  return new Response([...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'].join(''), {
    headers: { ...headers, 'content-type': 'text/event-stream' }
  });
}

/** The rate limits a provider reports with each answer. Alice's are numbers that no one else is given. */
const rateHeaders = (token: string): Record<string, string> =>
  token.includes(ALICE_MARK) ? { 'x-ratelimit-limit-tokens': '424242', 'x-ratelimit-remaining-tokens': '4242' } : {};

const contentText = (content: unknown) => (typeof content === 'string' ? content : JSON.stringify(content ?? ''));

/** A message that starts with these words makes the fake model call the tool, as a real one would when asked. */
export const REMEMBER = 'Please remember: ';

/** One part of what a call answers. */
export const pick = <Answer, Key extends keyof Answer>(answer: Promise<Answer>, key: Key): Promise<Answer[Key]> => answer.then((value) => value[key]);

export class FakeOutside {
  readonly sent: SentRequest[] = [];
  /** Who the next device sign-in is, since the provider has no other way to know. */
  signingIn: User = 'alice';
  /** Sign-ins that the provider has not seen finished in the browser yet. */
  readonly unfinishedSignIns = new Set<User>();
  private readonly holds: { matches: (request: SentRequest) => boolean; gate: Promise<void>; hold: Hold }[] = [];
  private inFlight = 0;
  private lastSentAt = 0;
  private refreshes = 0;

  hold(matches: (request: SentRequest) => boolean): Hold {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const entry = {
      matches,
      gate,
      hold: {
        held: [] as SentRequest[],
        release: () => {
          this.holds.splice(this.holds.indexOf(entry), 1);
          open();
        }
      }
    };
    this.holds.push(entry);

    return entry.hold;
  }

  releaseAll(): void {
    for (const entry of [...this.holds]) {
      entry.hold.release();
    }
  }

  /** Nothing is being asked of the outside, and nothing has been for a moment. */
  isQuiet(): boolean {
    return this.inFlight === 0 && Date.now() - this.lastSentAt > 150;
  }

  /** Replaces `fetch`. Call before the server boots, which keeps the one it finds. Calls to this machine still go out. */
  install(): void {
    const realFetch = globalThis.fetch;
    mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const { hostname } = new URL(request.url);
      if (hostname === '127.0.0.1' || hostname === 'localhost') {
        return realFetch(input, init);
      }

      const sent = {
        method: request.method,
        url: request.url,
        authorization: request.headers.get('authorization') ?? '',
        body: request.method === 'GET' ? '' : await request.text()
      };
      this.sent.push(sent);
      this.lastSentAt = Date.now();
      this.inFlight++;
      try {
        const entry = this.holds.find((candidate) => candidate.matches(sent));
        if (entry) {
          entry.hold.held.push(sent);
          await entry.gate;
        }

        return this.answer(sent);
      } finally {
        this.inFlight--;
        this.lastSentAt = Date.now();
      }
    });
  }

  private answer(sent: SentRequest): Response {
    const url = new URL(sent.url);
    const token = sent.authorization.replace(/^(Bearer|Basic|token) /i, '');
    if (url.pathname.endsWith('/chat/completions')) {
      return this.answerChat(sent, token);
    }

    if (/\/device\/code$|\/auth\/device\/code$/.test(url.pathname)) {
      const user = this.signingIn;

      return json({
        device_code: `device-${user}`,
        user_code: `${user === 'alice' ? ALICE_MARK : user}-CODE`,
        verification_uri: 'https://signin.test/device',
        verification_uri_complete: `https://signin.test/device?user_code=${user === 'alice' ? ALICE_MARK : user}-CODE`,
        expires_in: 600,
        interval: 0.02
      });
    }

    if (/\/device\/token$|\/oauth\/access_token$/.test(url.pathname)) {
      return this.answerToken(sent);
    }

    if (url.hostname === 'api.github.com') {
      if (url.pathname === '/user') {
        return json({ login: `${token}-login` }, 200, { 'x-oauth-scopes': 'repo, read:user' });
      }

      return json(url.pathname === '/user/repos' ? [{ full_name: `${token}/repository`, default_branch: 'main' }] : { items: [] });
    }

    if (url.pathname.endsWith('/usage')) {
      return json({ rolling: { percent: 10 } });
    }

    if (url.pathname.endsWith('/models')) {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API
      return json({ object: 'list', data: [{ id: url.hostname === 'api.openai.com' ? 'gpt-5' : 'model-a' }] }, 200, rateHeaders(token));
    }

    if (url.pathname === '/api/tags') {
      return json({ models: [{ name: `${url.hostname}-llama`, model: `${url.hostname}-llama` }] });
    }

    return json({ error: { message: 'not faked' } }, 404);
  }

  private answerToken(sent: SentRequest): Response {
    const isRefresh = sent.body.includes('refresh_token');
    const user = USERS.find((candidate) => sent.body.includes(`device-${candidate}`) || sent.body.includes(`refresh-${candidate}`));
    if (!user) {
      return json({ error: 'invalid_grant' }, 400);
    }

    if (!isRefresh && this.unfinishedSignIns.has(user)) {
      return json({ error: 'authorization_pending' }, 400);
    }

    const name = user === 'alice' ? `${ALICE_MARK}-alice` : user;

    // Good for less than the minute before expiry at which a token is renewed, so every use of it renews it.
    return json({ access_token: `access-${name}-${++this.refreshes}`, refresh_token: `refresh-${user}`, expires_in: 30 });
  }

  private answerChat(sent: SentRequest, token: string): Response {
    const body = JSON.parse(sent.body) as { stream?: boolean; messages: ChatMessage[]; tools?: { function?: { name?: string } }[] };
    const last = body.messages.at(-1);
    const asked = contentText(last?.content);
    const canRemember = body.tools?.some((tool) => tool.function?.name === 'memory_save');
    const note = last?.role === 'user' && canRemember && asked.includes(REMEMBER) ? asked.slice(asked.indexOf(REMEMBER) + REMEMBER.length) : '';
    const words = token.includes(ALICE_MARK) ? `${ALICE_MARK}-answer` : 'An answer.';

    const call = note ? { name: 'memory_save', args: { note: note.replace(/["\]}].*$/s, '') } } : undefined;

    return completion(!!body.stream, words, call, rateHeaders(token));
  }
}

// ---- The server ----

export interface ReceivedEvent {
  channel: string;
  payload: unknown;
}

export type Outcome = { isOk: true; value: unknown } | { isOk: false; error: string };

interface ChatState {
  state: { status: string; blocks: unknown[] };
}

export class TwoUsers {
  readonly outside = new FakeOutside();
  readonly folder = mkdtempSync(join(tmpdir(), 'pengy-two-users-'));
  readonly dataDir = join(this.folder, 'data');
  /** What each user's window was sent since the last {@link forgetEvents}. */
  readonly received: Record<User, ReceivedEvent[]> = { alice: [], bob: [], local: [] };
  core!: CoreRuntime;
  private events!: EventHub;
  /** SQLite in the data folder without one. */
  private database?: OwnDatabase;
  private readonly chats: { user: User; threadId: string }[] = [];
  private readonly computers: (() => void)[] = [];

  static async start(): Promise<TwoUsers> {
    const server = new TwoUsers();
    server.outside.install();
    server.database = await createOwnDatabase();
    await server.boot();

    return server;
  }

  private async boot(): Promise<void> {
    const { platform, events } = createNodePlatform({ appVersion: 'test', secretKey: 'two-users-secret-key' });
    this.events = events;
    this.core = await bootCore({
      dataDir: this.dataDir,
      platform,
      events,
      allowByok: true,
      databaseUrl: this.database?.url,
      blobs: storageRegistry.createLazyBlobStore(`file:${join(this.folder, 'blobs')}`)
    });
    for (const user of USERS) {
      events.register({
        id: clientIdOf(user),
        ownerId: ownerIdOf(user),
        send: (channel, payload) => {
          this.received[user].push({ channel, payload: structuredClone(payload) });

          return true;
        }
      });
      await this.call(user, 'chat:attach');
    }
  }

  async call<Result = unknown>(user: User, channel: string, ...args: unknown[]): Promise<Result> {
    const handler = this.core.handlers[channel];
    assert.ok(handler, `the server has a ${channel} channel`);

    return (await actAs(user, () => handler(clientIdOf(user), ...args))) as Result;
  }

  /** What a call gave back or said, for a call that may be refused. */
  async attempt(user: User, channel: string, ...args: unknown[]): Promise<Outcome> {
    try {
      return { isOk: true, value: await this.call(user, channel, ...args) };
    } catch (error) {
      return { isOk: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  forgetEvents(): void {
    for (const user of USERS) {
      this.received[user].length = 0;
    }
  }

  /** Waits until the chat's run has ended or waits for the user. */
  async chatAtRest(user: User, threadId: string): Promise<ChatState['state']> {
    let state: ChatState['state'] = { status: 'running', blocks: [] };
    await waitUntil(async () => {
      state = await pick(this.call<ChatState>(user, 'chat:snapshot', threadId), 'state');

      return state.blocks.length > 0 && state.status !== 'running' && this.outside.isQuiet();
    }, `the run of ${user}'s chat has ended`);

    return state;
  }

  /** Sends a message and waits for the run it starts, saying yes to what it asks to do. */
  async chat(user: User, threadId: string, text: string): Promise<ChatState['state']> {
    this.chats.push({ user, threadId });
    assert.equal(await this.call(user, 'chat:submit', threadId, text, []), 'sent');
    let state = await this.chatAtRest(user, threadId);
    if (state.status === 'approval') {
      await this.call(user, 'agent:resume', threadId, [{ type: 'approve' }]);
      state = await this.chatAtRest(user, threadId);
    }

    return state;
  }

  trackChat(user: User, threadId: string): void {
    this.chats.push({ user, threadId });
  }

  /** A provider of the user's own at its own address, with its own key, chosen as their model. */
  async useOwnProvider(user: User): Promise<{ providerId: string; model: string; key: string }> {
    const name = user === 'alice' ? `${ALICE_MARK}-provider` : `${user}-provider`;
    const key = user === 'alice' ? `${ALICE_MARK}-key-of-alice` : `key-of-${user}`;
    const connected = await this.call<{ settings: { customProviders: { id: string; name: string }[] } }>(
      user,
      'providers:addCustom',
      name,
      `https://${name}.models.test/v1`,
      key
    );
    const providerId = connected.settings.customProviders.find((provider) => provider.name === name)?.id;
    assert.ok(providerId, `${user}'s provider is saved`);
    const model = `${providerId}:model-a`;
    await this.call(user, 'settings:update', { activeModel: model });

    return { providerId, model, key };
  }

  async createThread(user: User, title: string, projectId: string | null = null): Promise<string> {
    return pick(this.call<{ id: string }>(user, 'threads:create', title, projectId), 'id');
  }

  /**
   * Joins a computer of `user`'s and runs a command on it in `threadId` that prints `words`, then ends by itself, is stopped by the
   * user, or goes on. The connection is made outside any request, as the server's socket for computers is.
   */
  async runJobOnOwnComputer(
    user: User,
    threadId: string,
    words: string,
    ending: 'by-itself' | 'stopped' | 'left-running'
  ): Promise<{ jobId: string; runtimeId: string }> {
    const registry = this.core.compute as RuntimeRegistry;
    const { runtimeId, credential } = await registry.issue(ownerIdOf(user), `${user === 'alice' ? ALICE_MARK : user}-laptop`);
    const record = await registry.authenticate(credential);
    assert.ok(record);
    const compute = createComputeRuntime({ dataDir: mkdtempSync(join(this.folder, 'computer-')), runtimeId });
    const [server, computer] = createLinkPair();
    registry.accept(record, server);
    compute.runtime.attach(computer);
    this.computers.push(() => {
      compute.runtime.stop();
      compute.jobs.killAll();
    });
    const runtime = registry.runtimeFor(ownerIdOf(user));
    assert.ok(runtime, 'the computer is connected');
    const folder = mkdtempSync(join(this.folder, 'computer-work-'));
    const command = ending === 'by-itself' ? `echo ${words}` : `echo ${words}; sleep 30`;
    const job = await runtime.workspace.jobs.start(threadId, folder, command, { name: words, sandbox: UNSANDBOXED });
    const statusOfJob = async () =>
      this.call<{ id: string; status: string }[]>(user, 'jobs:list', threadId).then((jobs) => jobs.find((entry) => entry.id === job.id)?.status);
    if (ending === 'by-itself') {
      await waitUntil(async () => (await statusOfJob()) === 'exited', 'the job on the computer has ended');

      return { jobId: job.id, runtimeId };
    }

    const hasPrinted = async () => (await statusOfJob()) === 'running' && textOf(await this.attempt(user, 'jobs:output', job.id, 0)).includes(words);
    await waitUntil(hasPrinted, 'the job on the computer has printed');
    if (ending === 'stopped') {
      await this.call(user, 'jobs:kill', job.id);
      await waitUntil(async () => (await statusOfJob()) === 'killed', 'the job on the computer is stopped');
    }

    return { jobId: job.id, runtimeId };
  }

  private async settle(): Promise<void> {
    this.outside.releaseAll();
    this.outside.unfinishedSignIns.clear();
    for (const { user, threadId } of this.chats) {
      const outcome = await this.attempt(user, 'chat:snapshot', threadId);
      if (outcome.isOk && (outcome.value as ChatState).state.status === 'running') {
        await this.attempt(user, 'agent:stop', threadId);
        const isStopped = async () => {
          const { status } = await pick(this.call<ChatState>(user, 'chat:snapshot', threadId), 'state');

          return status !== 'running';
        };

        await waitUntil(isStopped, 'the run is stopped');
      }
    }

    await waitUntil(() => this.outside.isQuiet(), 'nothing is being asked of the outside');
    this.chats.length = 0;
    for (const stop of this.computers.splice(0)) {
      stop();
    }
  }

  /** Shuts the server down and boots another on the same folder. */
  async restart(): Promise<void> {
    await this.settle();
    await this.core.shutdown();
    await this.boot();
  }

  async close(): Promise<void> {
    await this.settle();
    await this.core.shutdown();
    await this.database?.drop();
    mock.restoreAll();
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** The files that hold one user's own settings, and what each says. For the local user, the files that are not in another's folder. */
  ownFiles(user: User): { path: string; text: string }[] {
    const mine = join('users', createHash('sha256').update(ownerIdOf(user)).digest('hex').slice(0, 32));
    const found: { path: string; text: string }[] = [];
    const walk = (dir: string) => {
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }

        // The local user's files are those in no user's folder.
        const isTheirs = user === 'local' ? !path.includes(`${sep}users${sep}`) : path.includes(`${sep}${mine}${sep}`);
        if (isTheirs) {
          found.push({ path: relative(this.dataDir, path), text: readFileSync(path, 'utf8') });
        }
      }
    };

    for (const root of [join(this.dataDir, 'private', 'config'), join(this.dataDir, 'private', 'history', 'contrib')]) {
      walk(root);
    }

    return found;
  }
}

// ---- What Alice writes ----

export interface AliceIds {
  workspaceId: string;
  projectId: string;
  threadId: string;
  docId: number;
  commentId: number;
  attachmentId: string;
  hatId: string;
  teamId: string;
  providerId: string;
  model: string;
  noteId: number;
  runtimeId: string;
  jobId: string;
  huddleThreadId: string;
  credentialId: string;
  repoPath: string;
  sessionId: string;
  reviewThreadId: string;
  reviewCommentId: string;
}

/** Ids of the same shape that name nothing: what Bob must be answered for Alice's is what he is answered for these. */
export const NOBODY: AliceIds = {
  workspaceId: 'no-such-workspace',
  projectId: 'no-such-project',
  threadId: '00000000-0000-4000-8000-000000000000',
  docId: 999_999,
  commentId: 999_999,
  attachmentId: 'no-such-attachment',
  hatId: 'custom-nothing',
  teamId: 'no-such-team',
  providerId: 'custom-nothing',
  model: 'custom-nothing:model-a',
  noteId: 999_999,
  runtimeId: 'no-such-computer',
  jobId: 'nojobxyz',
  huddleThreadId: '00000000-0000-4000-8000-000000000001',
  credentialId: 'no-such-credential',
  repoPath: '/no/such/repository',
  sessionId: 'git:/no/such/repository:HEAD..__WORKING_TREE__',
  reviewThreadId: 'no-such-review-thread',
  reviewCommentId: 'no-such-review-comment'
};

/** A repository with one committed file and one change to it that only Alice reviews. */
function makeRepository(folder: string): string {
  const repository = join(folder, 'repository');
  mkdirSync(repository, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repository });
  git('init', '-b', 'main');
  writeFileSync(join(repository, 'notes.txt'), 'first line\n');
  git('add', '.');
  git('commit', '-m', 'first');
  writeFileSync(join(repository, 'notes.txt'), `first line\n${ALICE_MARK}-diff-line\n`);

  return repository;
}

async function seedChats(server: TwoUsers) {
  const { providerId, model } = await server.useOwnProvider('alice');
  const workspaceId = await pick(server.call<{ createdId: string }>('alice', 'workspaces:create', `${ALICE_MARK}-workspace`), 'createdId');
  const projectId = await pick(
    server.call<{ createdId: string }>('alice', 'projects:create', workspaceId, `${ALICE_MARK}-project`, `${ALICE_MARK}-project-instructions`, null, 'work'),
    'createdId'
  );
  const threadId = await server.createThread('alice', `${ALICE_MARK}-chat`, projectId);
  await server.chat('alice', threadId, `${REMEMBER}${ALICE_MARK}-memory-note`);
  await server.chat('alice', threadId, `${ALICE_MARK}-message`);
  await server.call('alice', 'files:upload', `${ALICE_MARK}-file.txt`, new TextEncoder().encode(`${ALICE_MARK}-file-text`), threadId);
  const docId = await pick(server.call<{ id: number }>('alice', 'artifacts:new', threadId, 'doc'), 'id');
  await server.call('alice', 'artifacts:rename', threadId, docId, `${ALICE_MARK}-document`);
  await server.call('alice', 'artifacts:saveBlocks', threadId, docId, [{ kind: 'insert', after: null, text: `${ALICE_MARK}-document-text` }]);
  const commentId = await pick(
    server.call<{ id: number }>('alice', 'comments:add', threadId, docId, { quote: `${ALICE_MARK}-document-text` }, `${ALICE_MARK}-comment`),
    'id'
  );
  await server.chatAtRest('alice', threadId);
  const attachment = await server.call<{ id: string }>(
    'alice',
    'attachments:add',
    `${ALICE_MARK}.txt`,
    'text/plain',
    new TextEncoder().encode(`${ALICE_MARK}-attachment`)
  );
  const credential = await server.call<{ id: string }>('alice', 'gitCredentials:add', {
    label: `${ALICE_MARK}-credential`,
    kind: 'password',
    host: `${ALICE_MARK}.git.test`,
    username: `${ALICE_MARK}-username`,
    secret: `${ALICE_MARK}-git-secret`
  });

  return { providerId, model, workspaceId, projectId, threadId, docId, commentId, attachmentId: attachment.id, credentialId: credential.id };
}

async function seedSettings(server: TwoUsers) {
  const call = (channel: string, ...args: unknown[]) => server.call('alice', channel, ...args);
  await call('profile:set', { userName: `${ALICE_MARK}-name`, personaName: `${ALICE_MARK}-persona`, tone: `${ALICE_MARK}-tone` });
  await call('instructions:setGlobal', `${ALICE_MARK}-instructions`);
  await call('settings:finishOnboarding');
  await call('settings:update', { permissionMode: 'auto', maxParallelAgents: 2 });
  const { model } = await call('settings:get').then((settings) => ({ model: (settings as { activeModel: string }).activeModel }));
  await call('settings:setContextLimit', model, 77_777);
  await call('settings:connectOllama', `http://${ALICE_MARK}-ollama.test:11434`);
  await call('settings:setKey', 'openai', `${ALICE_MARK}-openai-key`);
  await call('mcp:add', `${ALICE_MARK}-connector`, { target: `https://${ALICE_MARK}.connector.test/mcp`, secrets: [] });
  const skills = (await call('skills:list')) as { id: string }[];
  if (skills[0]) {
    await call('skills:toggle', skills[0].id, false);
  }

  await call('contrib:web:setSearch', { provider: 'searxng', searxngUrl: `https://${ALICE_MARK}.search.test` });
  await call('contrib:web:setKey', 'brave', `${ALICE_MARK}-search-key`);
  await call('contrib:codegraph:setEnabled', true);
  await call('contrib:codegraph:setDirName', `.${ALICE_MARK}-graph`);
}

async function seedFeatures(server: TwoUsers, threadId: string) {
  const call = <Result = unknown>(channel: string, ...args: unknown[]) => server.call<Result>('alice', channel, ...args);
  await call('contrib:scratchpad:setEnabled', true);
  await call('contrib:scratchpad:write', threadId, `${ALICE_MARK}-scratchpad`);
  await call('contrib:huddle:updateSettings', { isEnabled: true, budget: 777_000, canHatch: false, hatchLimit: 7, threadLimit: 7, depthLimit: 3 });
  const hatId = await pick(
    call<{ id: string }>('contrib:huddle:saveHat', {
      name: `${ALICE_MARK}-expert`,
      color: 3,
      short: `${ALICE_MARK}-expert-short`,
      prompt: `${ALICE_MARK}-expert-prompt`
    }),
    'id'
  );
  const teamId = await pick(call<{ id: string }>('contrib:huddle:saveTeam', { name: `${ALICE_MARK}-team`, hatIds: [hatId] }), 'id');
  const huddleThreadId = await server.createThread('alice', `${ALICE_MARK}-huddle-chat`);
  server.trackChat('alice', huddleThreadId);
  await call('contrib:huddle:start', huddleThreadId, `${ALICE_MARK}-goal`, [hatId]);
  await call('contrib:huddle:forceStop', huddleThreadId);
  await server.chatAtRest('alice', huddleThreadId);
  const notes = await call<{ id: number }[]>('contrib:memory:list');
  const noteId = notes[0]?.id;
  assert.ok(noteId, 'the memory note was saved');

  return { hatId, teamId, huddleThreadId, noteId };
}

async function seedCodeReview(server: TwoUsers, projectId: string) {
  const call = <Result = unknown>(channel: string, ...args: unknown[]) => server.call<Result>('alice', channel, ...args);
  // Inside her own project: the server opens no other folder for her.
  const { projects } = await call<{ projects: { id: string; folderPath: string }[] }>('workspaces:list');
  const project = projects.find((candidate) => candidate.id === projectId);
  assert.ok(project, 'her project has a folder');
  const repoPath = makeRepository(project.folderPath);
  await call('contrib:code-review:setPreferences', { diffLayout: 'split', showPrivateNotes: false, reviewModel: `${ALICE_MARK}-review-model` });
  await call('contrib:code-review:saveGitLabServer', { baseUrl: `https://${ALICE_MARK}.gitlab.test`, label: `${ALICE_MARK}-gitlab` });
  await call('contrib:code-review:signInGitHubWithToken', `${ALICE_MARK}-github-token`);
  const review = await call<{ session: { id: string } }>('contrib:code-review:loadGitDiff', { repoPath, baseRef: 'HEAD', headRef: '__WORKING_TREE__' });
  const sessionId = review.session.id;
  const thread = await call<{ id: string; comments: { id: string }[] }>('contrib:code-review:createComment', {
    sessionId,
    filePath: 'notes.txt',
    side: 'right',
    lineStart: 2,
    body: `${ALICE_MARK}-review-comment`
  });
  await call('contrib:code-review:setFileViewed', { sessionId, filePath: 'notes.txt', viewed: true });

  return { repoPath, sessionId, reviewThreadId: thread.id, reviewCommentId: thread.comments[0].id };
}

/** Writes, as Alice, something in every place a user can write. */
export async function seedAlice(server: TwoUsers): Promise<AliceIds> {
  const chats = await seedChats(server);
  const features = await seedFeatures(server, chats.threadId);
  await seedSettings(server);
  const review = await seedCodeReview(server, chats.projectId);
  // Last: while the computer is there, what Alice does runs on it. It stays connected, so that the job's output can be asked for.
  // Stopped by her rather than left to end: a job ending by itself has a failure of its own, which two-users-events covers.
  const job = await server.runJobOnOwnComputer('alice', chats.threadId, `${ALICE_MARK}-job-output`, 'stopped');

  return { ...chats, ...features, ...review, ...job };
}
