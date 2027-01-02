// A stand-in control plane for tests of the container: a real HTTP and WebSocket server that speaks docs/container-contract.md, made
// of the real dispatcher and data on SQLite with several users. It has a simple gateway in front of whatever fake vendor a test
// starts, a git host behind `git http-backend`, and switches to drop connections, lose answers and refuse.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { connectData } from '@mempengy/core/data/feature-connection';
import { createDispatcher, type DataDispatcher } from '@mempengy/core/data/dispatcher';
import { createDatabaseData, createDatabaseFiles } from '@mempengy/core/data/database';
import type { FeatureData } from '@mempengy/core/data/database/feature-data';
import type { DataOperation, OperationTable } from '@mempengy/core/data/operation-table';
import { CORE_OPERATIONS } from '@mempengy/core/data/operations';
import type { CoreData } from '@mempengy/core/data/types';
import { decodeMessage, encodeMessage } from '@mempengy/core/data/wire';
import { createFeatureDatabases } from '@mempengy/core/contrib-host/feature-databases';
import { CONTAINER_OPERATIONS } from '@mempengy/core/container/operations';
import { applyDocumentChanges } from '@mempengy/core/container/control/document-changes';
import { checkArchive } from '@mempengy/core/container/control/archive-check';
import { REFUSED_FEATURE_OPERATIONS, REFUSED_OPERATIONS } from '@mempengy/core/container/control/operation-set';
import {
  CONTAINER_PATHS,
  CONTAINER_PROTOCOL_VERSION,
  containerFrame,
  type ContainerArchive,
  type ContainerData,
  type ContainerFrame,
  type ContainerSetup,
  type ControlFrame,
  type NoticeTopic,
  type RefusalCode,
  type SavedWork
} from '@mempengy/core/container/protocol';
import { scopeBlobsToOwner } from '@mempengy/core/owned-stores';
import { runAsOwner } from '@mempengy/core/ownership';
import { openTestDb, openFeatureDatabases } from './db-fixture';
import { storageRegistry } from '@mempengy/core/storage';
import { mainFeatures } from '@mempengy/features/main';

export interface GatewayRequest {
  kind: string;
  id: string;
  url: string;
  headers: IncomingMessage['headers'];
  ownerId: string;
}

interface Credential {
  ownerId: string;
  epoch: number;
}

interface Container {
  ownerId: string;
  socket: WebSocket;
  isReady: boolean;
}

interface Refusal {
  code: RefusalCode;
  times: number;
  match: (path: string) => boolean;
}

const STATUS: Record<RefusalCode, number> = { bad_token: 401, version: 409, replaced: 409, not_allowed: 403, over_limit: 413, unavailable: 503 };

export async function startControl({ orphanExitMs = 60_000 } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'control-'));
  const { appDb } = openTestDb(join(directory, 'app.db'));
  const blobs = await storageRegistry.openBlobStore('memory:');
  const scoped = scopeBlobsToOwner(blobs);
  const databases = createFeatureDatabases(openFeatureDatabases(join(directory, 'features')));
  const gitRoot = join(directory, 'git');
  mkdirSync(gitRoot, { recursive: true });

  const tokens = new Map<string, Credential>();
  const credentials = new Map<string, Credential>();
  const epochs = new Map<string, number>();
  const writes = new Map<string, { request: string; response: string }>();
  const archives = new Map<string, Uint8Array>();
  const parts = new Map<string, Uint8Array>();
  const saved = new Map<string, SavedWork[]>();
  const containers = new Map<string, Container>();
  const waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const refusals: Refusal[] = [];
  const losses: { match: (name: string) => boolean; times: number }[] = [];
  const setups = new Map<string, ContainerSetup>();
  /** Where each project is cloned from: the data half keeps this once projects have a `remote_url`. */
  const remotes = new Map<string, string>();

  const log = {
    frames: [] as (ContainerFrame & { ownerId: string })[],
    operations: [] as { ownerId: string; operation: string }[],
    gateway: [] as GatewayRequest[],
    git: [] as { ownerId: string; path: string; authorization: string }[]
  };
  /** Where the gateway sends each origin, and what it adds as the secret. */
  const upstreams = new Map<string, { target: string; headers: Record<string, string> }>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  const setupOf = (ownerId: string): ContainerSetup => {
    let setup = setups.get(ownerId);
    if (!setup) {
      setup = { settings: {}, providers: [], connectors: [], archives: [], gitHosts: [], gitServers: [], gitAccounts: [], addedBuiltins: [], documents: {} };
      setups.set(ownerId, setup);
    }

    return setup;
  };

  /** Keeps an archive as the control plane does: checked, listed by its hash, and switched as it was before. */
  const keep = async (ownerId: string, kind: ContainerArchive['kind'], name: string, archive: Uint8Array) => {
    const { isEnabled } = await checkArchive(kind, name, archive);
    const hash = createHash('sha256').update(archive).digest('hex');
    archives.set(hash, archive);
    const setup = setupOf(ownerId);
    const before = setup.archives.find((entry) => entry.kind === kind && entry.name === name);
    setup.archives = [...setup.archives.filter((entry) => entry !== before), { kind, name, hash, isEnabled: before?.isEnabled ?? isEnabled }];

    return { hash };
  };

  const drop = async (ownerId: string, kind: ContainerArchive['kind'], name: string) => {
    const setup = setupOf(ownerId);
    setup.archives = setup.archives.filter((entry) => !(entry.kind === kind && entry.name === name));
  };

  const containerData = (ownerId: string): ContainerData => ({
    setup: {
      changeDocument: async (name, changes) => {
        const { documents } = setupOf(ownerId);
        documents[name] = applyDocumentChanges(documents[name], changes);
      },
      setSkillEnabled: async () => undefined,
      setPluginEnabled: async () => undefined,
      addConnector: async () => undefined,
      removeConnector: async () => undefined,
      read: async () => setupOf(ownerId),
      putSkill: (name, archive) => keep(ownerId, 'skill', name, archive),
      removeSkill: (name) => drop(ownerId, 'skill', name),
      putGithubSkill: (name, archive) => keep(ownerId, 'githubSkill', name, archive),
      removeGithubSkill: (name) => drop(ownerId, 'githubSkill', name),
      putPlugin: (folder, archive) => keep(ownerId, 'plugin', folder, archive),
      removePlugin: (folder) => drop(ownerId, 'plugin', folder),
      putMarketplace: (name, archive) => keep(ownerId, 'marketplace', name, archive),
      removeMarketplace: (name) => drop(ownerId, 'marketplace', name),
      setBuiltinMarketplaces: async (repos) => {
        setupOf(ownerId).addedBuiltins = repos;
      }
    },
    savedWork: {
      list: async (projectId) => saved.get(`${ownerId}/${projectId}`) ?? [],
      commit: async (projectId, work, replaces) => {
        for (const part of [work.bundle, work.files]) {
          if (parts.get(`${ownerId}/${projectId}/${part.part}`)?.byteLength !== part.bytes) {
            throw new Error(`The part ${part.part} is not there as described.`);
          }
        }

        const key = `${ownerId}/${projectId}`;
        const earlier = saved.get(key)?.find((entry) => entry.folder === work.folder);
        if ((earlier?.files.part ?? null) !== replaces) {
          throw new Error('Other work is saved for this folder, so it was not replaced.');
        }

        saved.set(key, [{ ...work, savedAt: Date.now() }, ...(saved.get(key) ?? []).filter((entry) => entry.folder !== work.folder)]);
      },
      clear: async (projectId, folder, replaces) => {
        const key = `${ownerId}/${projectId}`;
        const earlier = saved.get(key)?.find((entry) => entry.folder === folder);
        if (earlier && earlier.files.part !== replaces) {
          throw new Error('Other work is saved for this folder, so it was not cleared.');
        }

        saved.set(
          key,
          (saved.get(key) ?? []).filter((entry) => entry.folder !== folder)
        );
      }
    }
  });

  const dispatchers = new Map<string, Promise<DataDispatcher>>();
  const buildDispatcher = async (ownerId: string): Promise<DataDispatcher> => {
    const table: Record<string, DataOperation> = { ...CORE_OPERATIONS, ...CONTAINER_OPERATIONS };
    const stored = createDatabaseData(appDb);
    const { projects } = stored;
    const implementation: Record<string, unknown> = {
      ...stored,
      ...createDatabaseFiles(appDb, { artifacts: scoped.scope('artifacts'), attachments: scoped.scope('attachments') }),
      ...containerData(ownerId),
      projects: Object.assign(Object.create(projects) as typeof projects, {
        placeOf: async (threadId: string) => {
          const place = await projects.placeOf(threadId);
          const remoteUrl = place.project && remotes.get(place.project.id);

          return remoteUrl ? { ...place, project: { ...place.project, remoteUrl } } : place;
        }
      })
    };
    for (const { manifest, dataHalf } of mainFeatures) {
      if (!dataHalf) {
        continue;
      }

      const half = dataHalf as unknown as FeatureData<unknown, Record<string, unknown>>;
      const db = await databases.viewFor(ownerId, manifest.id, half.migrations);
      const families = runAsOwner(ownerId, () => half.implement({ db, ownerId, blobs: scoped.scope(`contrib:${manifest.id}`) }));
      for (const [name, operation] of Object.entries(half.operations as Record<string, DataOperation>)) {
        table[`${manifest.id}/${name}`] = operation;
      }

      for (const [family, part] of Object.entries(families)) {
        implementation[`${manifest.id}/${family}`] = part;
      }
    }

    // What the control plane does not let a container ask.
    const allowed = Object.fromEntries(
      Object.entries(table).filter(([name]) => !REFUSED_OPERATIONS.has(name) && !REFUSED_FEATURE_OPERATIONS.has(name.slice(name.indexOf('/') + 1)))
    );

    return createDispatcher(allowed as unknown as OperationTable<Record<string, unknown>>, implementation);
  };

  const dispatcherOf = (ownerId: string) => {
    let dispatcher = dispatchers.get(ownerId);
    if (!dispatcher) {
      dispatchers.set(ownerId, (dispatcher = buildDispatcher(ownerId)));
    }

    return dispatcher;
  };

  const body = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }

    return Buffer.concat(chunks);
  };

  const refuse = (response: ServerResponse, code: RefusalCode) => {
    response.writeHead(STATUS[code], { 'content-type': 'application/json' });
    response.end(JSON.stringify({ code, message: `Refused: ${code}` }));
  };

  const takeRefusal = (path: string) => {
    const found = refusals.find((refusal) => refusal.times > 0 && refusal.match(path));
    if (found) {
      found.times--;
    }

    return found?.code;
  };

  const authorize = (request: IncomingMessage): Credential | RefusalCode => {
    const header = request.headers.authorization ?? '';
    const credential = credentials.get(header.replace(/^Bearer /, ''));
    if (!credential) {
      return 'not_allowed';
    }

    return credential.epoch < (epochs.get(credential.ownerId) ?? 0) ? 'replaced' : credential;
  };

  const join_ = async (request: IncomingMessage, response: ServerResponse) => {
    const { joinToken, protocolVersion } = JSON.parse(String(await body(request))) as { joinToken: string; protocolVersion: number };
    const token = tokens.get(joinToken);
    tokens.delete(joinToken);
    if (!token) {
      return refuse(response, 'bad_token');
    }

    if (protocolVersion !== CONTAINER_PROTOCOL_VERSION) {
      return refuse(response, 'version');
    }

    const credential = randomBytes(32).toString('hex');
    credentials.set(credential, token);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ containerId: randomUUID(), ownerId: token.ownerId, epoch: token.epoch, credential, serverUrl: url, orphanExitMs }));
  };

  const operations = async (request: IncomingMessage, response: ServerResponse, { ownerId }: Credential) => {
    const text = String(await body(request));
    const { operation, writeId } = decodeMessage(text) as { operation: string; writeId?: string };
    const kept = writeId ? writes.get(writeId) : undefined;
    let answer: string;
    if (kept) {
      if (kept.request !== text) {
        return refuse(response, 'not_allowed');
      }

      answer = kept.response;
    } else {
      log.operations.push({ ownerId, operation });
      answer = await (await dispatcherOf(ownerId))(text, { ownerId });
      // A write that failed was undone, so its ID is not kept: the same write may be tried again.
      if (writeId && (decodeMessage(answer) as { isOk: boolean }).isOk) {
        writes.set(writeId, { request: text, response: answer });
      }
    }

    const loss = losses.find((entry) => entry.times > 0 && entry.match(operation));
    if (loss) {
      loss.times--;

      return void request.socket.destroy();
    }

    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(answer);
    changed();
  };

  const gateway = async (request: IncomingMessage, response: ServerResponse, { ownerId }: Credential, rest: string) => {
    const [kind, id, scheme, host, ...path] = rest.split('/');
    const origin = `${scheme}://${host}`;
    const target = `${origin}/${path.join('/')}`;
    log.gateway.push({ kind, id, url: target, headers: request.headers, ownerId });
    const upstream = upstreams.get(origin);
    if (!upstream) {
      return refuse(response, 'not_allowed');
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (!['authorization', 'x-api-key', 'x-goog-api-key', 'cookie', 'host', 'connection', 'content-length'].includes(name) && typeof value === 'string') {
        headers[name] = value;
      }
    }

    const content = await body(request);
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    try {
      const answer = await fetch(`${upstream.target}/${path.join('/')}`, {
        method: request.method,
        headers: { ...headers, ...upstream.headers },
        body: content.length ? content : undefined,
        redirect: 'manual',
        signal: controller.signal
      });
      const answerHeaders = Object.fromEntries(
        [...answer.headers].filter(([name]) => !['content-length', 'content-encoding', 'transfer-encoding', 'set-cookie', 'connection'].includes(name))
      );
      response.writeHead(answer.status, answerHeaders);
      response.flushHeaders();
      if (answer.body) {
        await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), response);
      } else {
        response.end();
      }
    } catch {
      response.destroy();
    }
  };

  const git = async (request: IncomingMessage, response: ServerResponse, { ownerId }: Credential, rest: string) => {
    const [path, query = ''] = rest.split('?');
    log.git.push({ ownerId, path, authorization: request.headers.authorization ?? '' });
    const content = await body(request);
    const [host, ...repository] = path.split('/');
    const backend = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH ?? '',
        GIT_PROJECT_ROOT: join(gitRoot, host),
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method ?? 'GET',
        PATH_INFO: `/${repository.join('/')}`,
        QUERY_STRING: query,
        CONTENT_TYPE: String(request.headers['content-type'] ?? ''),
        CONTENT_LENGTH: String(content.length),
        HTTP_CONTENT_ENCODING: String(request.headers['content-encoding'] ?? ''),
        HTTP_GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
        REMOTE_USER: 'container',
        REMOTE_ADDR: '127.0.0.1'
      }
    });
    const out: Buffer[] = [];
    backend.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    backend.on('close', () => {
      const raw = Buffer.concat(out);
      const split = raw.indexOf('\r\n\r\n');
      const head = raw.subarray(0, split).toString().split('\r\n');
      const fields = head.map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]);
      const status = fields.find(([name]) => name.toLowerCase() === 'status');
      response.writeHead(status ? Number(status[1].split(' ')[0]) : 200, Object.fromEntries(fields.filter(([name]) => name.toLowerCase() !== 'status')));
      response.end(raw.subarray(split + 4));
    });
    // It may have answered and gone before it was given all of the request.
    backend.stdin.on('error', () => undefined);
    backend.stdin.end(content);
  };

  const savedWorkParts = async (request: IncomingMessage, response: ServerResponse, { ownerId }: Credential, rest: string) => {
    const key = `${ownerId}/${rest}`;
    if (request.method === 'PUT') {
      parts.set(key, await body(request));
      response.writeHead(204).end();

      return;
    }

    const part = parts.get(key);
    if (request.method === 'DELETE') {
      parts.delete(key);
      response.writeHead(204).end();

      return;
    }

    if (!part) {
      return refuse(response, 'not_allowed');
    }

    response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(part);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? '/';
    const forced = takeRefusal(path);
    if (forced) {
      return refuse(response, forced);
    }

    if (path === CONTAINER_PATHS.join) {
      return join_(request, response);
    }

    const credential = authorize(request);
    if (typeof credential === 'string') {
      return refuse(response, credential);
    }

    if (path === CONTAINER_PATHS.operations) {
      return operations(request, response, credential);
    }

    const under = (base: string) => (path.startsWith(`${base}/`) ? path.slice(base.length + 1) : undefined);
    const routes = [
      [under(CONTAINER_PATHS.gateway), gateway],
      [under(CONTAINER_PATHS.git), git],
      [under(CONTAINER_PATHS.savedWork), savedWorkParts]
    ] as const;
    for (const [rest, route] of routes) {
      if (rest !== undefined) {
        return route(request, response, credential, rest);
      }
    }

    const archive = archives.get(under(CONTAINER_PATHS.archives) ?? '');

    return archive ? void response.writeHead(200).end(archive) : refuse(response, 'not_allowed');
  };

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      console.error('[control]', error);
      response.destroy();
    });
  });
  const sockets = new Set<Duplex>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const events = new WebSocketServer({ noServer: true, maxPayload: 150_000_000 });
  const send = (socket: WebSocket, frame: ControlFrame) => socket.send(JSON.stringify(frame));
  let isAcking = true;

  server.on('upgrade', (request, socket, head) => {
    const credential = authorize(request);
    if (typeof credential === 'string') {
      socket.end(`HTTP/1.1 409 Conflict\r\n\r\n${JSON.stringify({ code: credential })}`);

      return;
    }

    events.handleUpgrade(request, socket, head, (webSocket) => {
      const { ownerId } = credential;
      const container: Container = { ownerId, socket: webSocket, isReady: false };
      webSocket.on('message', (message) => {
        const parsed = containerFrame.safeParse(JSON.parse(String(message)));
        if (!parsed.success) {
          console.error('[control] bad frame', parsed.error.message);

          return;
        }

        const frame = parsed.data;
        log.frames.push({ ...frame, ownerId });
        if (frame.type === 'hello') {
          send(webSocket, { type: 'welcome' });
        } else if (frame.type === 'ready') {
          container.isReady = true;
          containers.set(ownerId, container);
        } else if (frame.type === 'event' && isAcking) {
          send(webSocket, { type: 'received', sequence: frame.sequence });
        } else if (frame.type === 'answer') {
          const call = waiting.get(frame.id);
          waiting.delete(frame.id);
          if (frame.isOk) {
            call?.resolve(frame.value === undefined ? undefined : (decodeMessage(JSON.stringify(frame.value)) as unknown));
          } else {
            call?.reject(Object.assign(new Error(frame.error.message), { name: frame.error.name }));
          }
        }

        changed();
      });
      webSocket.on('close', () => {
        if (containers.get(ownerId) === container) {
          containers.delete(ownerId);
        }

        changed();
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** Resolves when `check` returns something, looked at again each time anything happens. */
  function until<Found>(check: () => Found | undefined | false, what: string, timeoutMs = 20_000): Promise<Found> {
    return new Promise((resolve, reject) => {
      const look = () => {
        const found = check();
        if (found) {
          clearTimeout(timer);
          clearInterval(poll);
          listeners.delete(look);
          resolve(found);
        }
      };

      const timer = setTimeout(() => {
        clearInterval(poll);
        listeners.delete(look);
        reject(new Error(`Timed out waiting for ${what}`));
      }, timeoutMs);
      const poll = setInterval(look, 50);
      listeners.add(look);
      look();
    });
  }

  const containerOf = (ownerId: string) => {
    const found = containers.get(ownerId);
    if (!found) {
      throw new Error(`No container of ${ownerId} is ready.`);
    }

    return found;
  };

  return {
    url,
    directory,
    log,
    appDb,
    upstreams,
    archives,
    saved,
    parts,
    writes,
    until,
    setup: setupOf,
    setRemote: (projectId: string, url: string) => remotes.set(projectId, url),
    /** The data as one user's operations see it, for arranging a test and looking at what was kept. */
    dataOf(ownerId: string): CoreData {
      const stored = {
        ...createDatabaseData(appDb),
        ...createDatabaseFiles(appDb, { artifacts: scoped.scope('artifacts'), attachments: scoped.scope('attachments') })
      };
      const owned = Object.fromEntries(
        Object.entries(connectData(CORE_OPERATIONS as unknown as OperationTable<typeof stored>, stored, () => ownerId)).map(([name, family]) => [
          name,
          new Proxy(family as object, {
            get: (target, property) => {
              const value: unknown = Reflect.get(target, property);

              return typeof value === 'function' ? (...args: unknown[]) => runAsOwner(ownerId, () => value.apply(target, args)) : value;
            }
          })
        ])
      );

      return owned as unknown as CoreData;
    },
    /** A join token for a new container of this user, as the control plane makes one: it raises the epoch. */
    startContainer(ownerId: string): string {
      const epoch = (epochs.get(ownerId) ?? 0) + 1;
      epochs.set(ownerId, epoch);
      const token = randomBytes(24).toString('hex');
      tokens.set(token, { ownerId, epoch });
      // The one before is out of date from here on, whether or not its connection has closed yet.
      containers.delete(ownerId);

      return token;
    },
    raiseEpoch(ownerId: string) {
      epochs.set(ownerId, (epochs.get(ownerId) ?? 0) + 1);
    },
    ready: (ownerId: string) => until(() => containers.get(ownerId), `a container of ${ownerId}`),
    /** A window's call, passed to the container. With `id`, the same call sent again. */
    call(ownerId: string, channel: string, args: unknown[], { id = randomUUID() as string, senderId = 'window-1' } = {}): Promise<unknown> {
      const encoded = args.map((value) => (JSON.parse(encodeMessage({ isOk: true, value })) as { value: unknown }).value);

      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        send(containerOf(ownerId).socket, { type: 'call', id, channel, senderId, args: encoded });
      });
    },
    cancel: (ownerId: string, id: string) => send(containerOf(ownerId).socket, { type: 'cancel', id }),
    ping: (ownerId: string) => send(containerOf(ownerId).socket, { type: 'ping' }),
    notice: (ownerId: string, topic: NoticeTopic, payload?: unknown) => send(containerOf(ownerId).socket, { type: 'notice', topic, payload }),
    stop: (ownerId: string, reason: 'idle' | 'upgrade' | 'shutdown' | 'replaced', deadlineInMs = 10_000) =>
      send(containerOf(ownerId).socket, { type: 'stop', reason, deadlineAt: Date.now() + deadlineInMs }),
    /** Cuts every connection, as a lost network does. */
    dropConnections() {
      events.clients.forEach((client) => client.terminate());
      sockets.forEach((socket) => socket.destroy());
    },
    setAcking(isOn: boolean) {
      isAcking = isOn;
    },
    /** The next requests to a path that `match` takes are refused with `code`. */
    refuse(code: RefusalCode, times = 1, match: (path: string) => boolean = () => true) {
      refusals.push({ code, times, match });
    },
    /** The next operations of this name are done, and their answers never arrive. */
    loseAnswers(operation: string, times = 1) {
      losses.push({ match: (name) => name === operation, times });
    },
    /** A bare repository at `<host>/<path>` with one commit on `main`. Returns its folder. */
    createRepository(host: string, path: string, files: Record<string, string>): string {
      const bare = join(gitRoot, host, path);
      mkdirSync(bare, { recursive: true });
      const git = (cwd: string, ...args: string[]) => {
        const done = spawnSync('git', ['-c', 'user.name=Seed', '-c', 'user.email=seed@example.com', ...args], { cwd, encoding: 'utf8' });
        if (done.status !== 0) {
          throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
        }
      };

      git(bare, 'init', '-q', '--bare', '-b', 'main');
      git(bare, 'config', 'http.receivepack', 'true');
      const seed = mkdtempSync(join(tmpdir(), 'seed-'));
      git(seed, 'init', '-q', '-b', 'main');
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(join(seed, name, '..'), { recursive: true });
        spawnSync('sh', ['-c', 'cat > "$0"', join(seed, name)], { input: content });
      }

      git(seed, 'add', '-A');
      git(seed, 'commit', '-qm', 'first');
      git(seed, 'push', '-q', bare, 'main');
      rmSync(seed, { recursive: true, force: true });

      return bare;
    },
    async close() {
      events.clients.forEach((client) => client.terminate());
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await databases.close();
      await appDb.destroy();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

export type Control = Awaited<ReturnType<typeof startControl>>;
