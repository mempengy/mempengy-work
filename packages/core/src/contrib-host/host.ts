import type { ImportShift } from '../transfer/shift';
import { createClosableFeatureDatabases, type FeatureDatabases } from './feature-databases';
import { ownerDirectory } from '../owned-stores';
import { currentAudience, currentOwnerId, LOCAL_OWNER_ID, runAsOwner } from '../ownership';
import type { AppEvents, EventBus } from '../event-bus';
import { join } from 'node:path';
import type { FeatureDb, FeatureMigrations, OpenFeatureDatabase } from './feature-database';
import { storageRegistry, type BlobStore } from '../storage';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '@mempengy/shared/contrib';
import type { ContentHit } from '@mempengy/shared/ipc/chats';
import { createSettingsFile } from '../settings-file';
import type { RunHooks, RunOverrides } from '../run-hooks';
import { joinFirstParty, type FirstPartyFeature } from '../first-party';
import { theme } from '@mempengy/themes/active';
import { grantedParts } from './privileged';
import type { BrowserWindow } from 'electron';
import { registerFileEngine } from '../file-engine';
import { registerPartRules } from '../agent/tools/claim-rules';
import type { CoreAccess, FeatureContext, FeatureHooks, FeatureIpc, FeatureRuntime, FeatureSkills, MainFeature } from './types';

export { createFeatureDatabases, type FeatureDatabases } from './feature-databases';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents' | 'spawnIsolated' | 'astGrep'> {
  /** Whose host this is: its settings, secrets, folders and database are theirs, and what it calls runs as them. Left out, `local`'s. */
  ownerId?: string;
  /** The process's feature databases. Left out, the host opens its own with `openDatabase` and closes them when it is disposed. */
  databases?: FeatureDatabases;
  /** Whether the chat is the caller's. Left out, every chat is (the single-user app, and tests). */
  canSeeChat?: (threadId: string) => boolean;
  /** Runs work as a chat's owner. Left out, work runs as whoever is asking (the single-user app, and tests). */
  runForChat?: FeatureContext['runForChat'];
  settingsDir: string;
  /** The feature's encrypted keys, by feature id. Left out (in tests), keys are kept in memory only. */
  secretsOf?: (feature: string) => FeatureContext['secrets'];
  dataDir: string;
  /** User-private OS cache root for disposable feature data, outside exports and OS backups. Defaults next to `dataDir` in tests. */
  cacheDir?: string;
  /** Needed only when `databases` is left out. */
  openDatabase?: OpenFeatureDatabase;
  /** Root blob store; each feature receives a scoped view (`blobs.scope('contrib:' + id)`). */
  blobs?: BlobStore;
  /** The app's own stores, given to the features that have the `core-stores` capability. */
  core?: CoreAccess;
  /** The app window that a call from the window came from. */
  windowOfSender: (sender: unknown) => BrowserWindow | undefined;
  /** Tells every window of the app; gives how many it reached. */
  send: (event: ContribEvent) => number;
  /** Read-only access to the app's Skills registry. */
  skills?: FeatureSkills;
  /** Creates a chat model for background feature tasks (e.g. code review). */
  createChatModel?: FeatureContext['createChatModel'];
  /** Opens an external https URL in the system browser. */
  openExternal?: (url: string) => void;
  /** Returns the current persona display name. */
  personaName?: () => string;
}

/** Throws the error a chat that is not there gives, so that another user's chat cannot be told from one that never existed. */
export function assertSeen(canSee: (threadId: string) => boolean, threadId: string): void {
  if (!canSee(threadId)) {
    throw new Error('Chat not found');
  }
}

/** Runs work as the host's owner. */
type RunAsHostOwner = <Result>(work: () => Result) => Result;

/** The same function, run as the host's owner whoever or nothing is calling. */
const boundTo =
  <Args extends unknown[], Result>(run: RunAsHostOwner, call: (...args: Args) => Result): ((...args: Args) => Result) =>
  (...args) =>
    run(() => call(...args));

/** The same object, with each of its methods run as the host's owner. */
function withBoundMethods<Part extends object>(run: RunAsHostOwner, part: Part): Part {
  return new Proxy(part, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);

      return typeof value === 'function' ? (...args: unknown[]) => run(() => value.apply(target, args) as unknown) : value;
    }
  });
}

/** Keys that last until the app quits, for a host made without a secret store. A host is one user's, so these are theirs. */
function secretsInMemory(): FeatureContext['secrets'] {
  const keys = new Map<string, string>();

  return {
    get: (name) => keys.get(name),
    has: (name) => keys.has(name),
    set: (name, value) => {
      keys.set(name, value.trim());
    },
    remove: (name) => {
      keys.delete(name);
    }
  };
}

/** The owner's keys, from a store taken once, when the host is made. */
function secretsOfOwner(run: RunAsHostOwner, id: string, open: (feature: string) => FeatureContext['secrets']): FeatureContext['secrets'] {
  const secrets = run(() => open(id));

  return {
    get: boundTo(run, (name: string) => secrets.get(name)),
    has: boundTo(run, (name: string) => secrets.has(name)),
    set: boundTo(run, (name: string, value: string) => secrets.set(name, value)),
    remove: boundTo(run, (name: string) => secrets.remove(name))
  };
}

/** A blob store that stores and reads as the owner, also from a timer or a listener with nobody behind it. */
function blobsOfOwner(run: RunAsHostOwner, store: BlobStore): BlobStore {
  return {
    put: boundTo(run, (...args: Parameters<BlobStore['put']>) => store.put(...args)),
    get: boundTo(run, (key: string) => store.get(key)),
    stream: boundTo(run, (key: string) => store.stream(key)),
    meta: boundTo(run, (key: string) => store.meta(key)),
    delete: boundTo(run, (key: string) => store.delete(key)),
    size: boundTo(run, () => store.size()),
    clear: boundTo(run, () => store.clear()),
    scope: (namespace) => blobsOfOwner(run, store.scope(namespace))
  };
}

/** What one user's host shares among the contexts of its features. */
interface OwnerHost {
  ownerId: string;
  run: RunAsHostOwner;
  enterChat: FeatureContext['runForChat'];
  canSee: (threadId: string) => boolean;
  openView: <Schema>(id: string, migrations: FeatureMigrations) => Promise<FeatureDb<Schema>>;
  rootBlobs: BlobStore;
  /** Who sent the call being answered, for `senderWindow`. Handlers start synchronously, so nothing else can change it before they read it. */
  sender: { current: unknown };
}

function contextFor(id: string, deps: HostDeps, host: OwnerHost, hasCoreStores: boolean): FeatureContext {
  const { ownerId, run, canSee } = host;
  const settingsFile = createSettingsFile(ownerDirectory(deps.settingsDir, ownerId), id);
  let database: Promise<FeatureDb<unknown>> | undefined;
  const ownDirectory = (parent: string, mode?: number) => {
    const dir = ownerDirectory(join(parent, id), ownerId);
    mkdirSync(dir, { recursive: true, ...(mode === undefined ? {} : { mode }) });

    return dir;
  };

  return {
    senderWindow: () => run(() => deps.windowOfSender(host.sender.current)),
    ...(hasCoreStores && deps.core ? { core: deps.core } : {}),
    settings: { read: (defaults) => settingsFile.read(defaults), write: (value) => settingsFile.write(value) },
    secrets: deps.secretsOf ? secretsOfOwner(run, id, deps.secretsOf) : secretsInMemory(),
    dataDir: () => ownDirectory(deps.dataDir),
    cacheDir: () => ownDirectory(deps.cacheDir ?? join(deps.dataDir, '.cache'), 0o700),
    database: <Schema = unknown>(migrations: FeatureMigrations): Promise<FeatureDb<Schema>> => {
      if (!database) {
        database = host.openView<unknown>(id, migrations);
        database.catch(() => (database = undefined));
      }

      return database as Promise<FeatureDb<Schema>>;
    },
    blobs: blobsOfOwner(run, host.rootBlobs.scope(`contrib:${id}`)),
    isOwnChat: boundTo(run, canSee),
    assertChat: boundTo(run, (threadId: string) => assertSeen(canSee, threadId)),
    chat: boundTo(run, (threadId: string) => (canSee(threadId) ? deps.chat(threadId) : undefined)),
    resourceIdOf: boundTo(run, deps.resourceIdOf),
    runForChat: host.enterChat,
    rootOf: boundTo(run, deps.rootOf),
    push: (contract, name, payload) => run(() => deps.send({ feature: contract.id, name, payload })),
    spawnIsolated: boundTo(run, deps.spawnIsolated),
    astGrep: boundTo(run, deps.astGrep),
    invalidateAgents: boundTo(run, deps.invalidateAgents),
    skills: deps.skills ? { list: boundTo(run, deps.skills.list), read: boundTo(run, deps.skills.read) } : { list: () => [], read: () => '' },
    createChatModel: boundTo(
      run,
      deps.createChatModel ??
        (() => {
          throw new Error('No chat model provider is available.');
        })
    ),
    openExternal: boundTo(run, deps.openExternal ?? (() => undefined)),
    personaName: boundTo(run, deps.personaName ?? (() => theme.brand.persona))
  };
}

/** The bus as a feature hears it: its listeners run as the host's owner, and are not told of another user's chat. */
function busOfOwner(host: OwnerHost, bus: EventBus): EventBus {
  const on: EventBus['on'] = <Name extends keyof AppEvents>(name: Name, listener: (event: AppEvents[Name]) => void) =>
    bus.on(name, (event) => {
      const acting = currentAudience();
      if (!acting || acting.ownerId === host.ownerId) {
        host.run(() => listener(event));
      }
    });

  return { on, emit: bus.emit.bind(bus) } as unknown as EventBus;
}

/** A feature's parts that the core calls directly, each made to run as the host's owner. */
function boundParts(host: OwnerHost, parts: Omit<FirstPartyFeature, 'id'>): Omit<FirstPartyFeature, 'id'> {
  const { run } = host;
  const { actorOf, people, claiming, changed, tools, hooks, agentExtension, threadHooks } = parts;
  const { workingWindowId, workingTabFrame, workspaceOf, isNameTaken, describeChat, listen, start } = parts;

  return {
    ...(actorOf ? { actorOf: boundTo(run, actorOf) } : {}),
    ...(people ? { people: withBoundMethods(run, people) } : {}),
    ...(claiming ? { claiming: withBoundMethods(run, claiming) } : {}),
    ...(changed ? { changed } : {}),
    ...(tools ? { tools: boundTo(run, tools) } : {}),
    ...(hooks ? { hooks: withBoundMethods(run, hooks) } : {}),
    ...(agentExtension ? { agentExtension: withBoundMethods(run, agentExtension) } : {}),
    ...(threadHooks ? { threadHooks: withBoundMethods(run, threadHooks) } : {}),
    ...(workingWindowId ? { workingWindowId: boundTo(run, workingWindowId) } : {}),
    ...(workingTabFrame ? { workingTabFrame: boundTo(run, workingTabFrame) } : {}),
    ...(workspaceOf ? { workspaceOf: boundTo(run, workspaceOf) } : {}),
    ...(isNameTaken ? { isNameTaken: boundTo(run, isNameTaken) } : {}),
    ...(describeChat ? { describeChat: boundTo(run, describeChat) } : {}),
    ...(listen ? { listen: boundTo(run, (bus: EventBus) => listen(busOfOwner(host, bus))) } : {}),
    ...(start ? { start: boundTo(run, start) } : {})
  };
}

/** A feature that throws is logged and skipped: it must not stop a run, a chat's deletion or the app's start. */
function guarded<Result>(id: string, what: string, run: () => Result, otherwise: Result): Result {
  try {
    return run();
  } catch (e) {
    console.warn(`[contrib] ${id}: ${what} failed:`, e);

    return otherwise;
  }
}

async function guardedAsync<Result>(id: string, what: string, run: () => Result | Promise<Result>): Promise<Result | undefined> {
  try {
    return await run();
  } catch (error) {
    console.warn(`[contrib] ${id}: ${what} failed:`, error);
    return undefined;
  }
}

/** Only what a feature may change, even if it returns more. */
const allowed = (overrides: RunOverrides | undefined): RunOverrides | undefined =>
  overrides && { model: overrides.model, promptExtra: overrides.promptExtra, permissionCap: overrides.permissionCap };

function guardedHooks(id: string, hooks: FeatureHooks, enter: FeatureContext['runForChat']): RunHooks {
  return {
    options: (threadId) => guarded(id, 'options', () => enter(threadId, () => allowed(hooks.options?.(threadId))), undefined),
    notes: (threadId) => guarded(id, 'notes', () => enter(threadId, () => hooks.notes?.(threadId) ?? []), []),
    inbox: (threadId) => guarded(id, 'inbox', () => enter(threadId, () => hooks.inbox?.(threadId) ?? []), []),
    onEvent: (threadId, ev) => guarded(id, 'onEvent', () => enter(threadId, () => hooks.onEvent?.(threadId, ev)), undefined),
    onTurnEnd: (threadId, outcome) => guarded(id, 'onTurnEnd', () => enter(threadId, () => hooks.onTurnEnd?.(threadId, outcome)), undefined)
  };
}

/**
 * Process scope: what a feature gives that is code and no state (file engines, part rules), so it is registered once for every user.
 * Calling it again changes nothing.
 */
export function registerFeatureStatics(features: readonly MainFeature[]): void {
  for (const { fileEngines, partRules } of features) {
    for (const [format, engine] of Object.entries(fileEngines ?? {})) {
      registerFileEngine(format, engine);
    }

    for (const [kind, rules] of Object.entries(partRules ?? {})) {
      registerPartRules(kind, rules);
    }
  }
}

/** Sets up every feature for one user and gathers what each one contributes. */
export async function createFeatureHost(features: readonly MainFeature[], deps: HostDeps) {
  const ownerId = deps.ownerId ?? LOCAL_OWNER_ID;
  const run: RunAsHostOwner = (work) => runAsOwner(ownerId, work);
  const { openDatabase } = deps;
  if (!deps.databases && !openDatabase) {
    throw new Error('A feature host needs `databases` or `openDatabase`.');
  }

  const ownDatabases = deps.databases ? undefined : createClosableFeatureDatabases(openDatabase!);
  const databases = deps.databases ?? ownDatabases!;
  const enterChat = deps.runForChat ?? ((_threadId, work) => work());
  /** Runs work about a chat, refusing one whose owner is someone else. */
  const enter: FeatureContext['runForChat'] = (threadId, work) =>
    run(() =>
      enterChat(threadId, () => {
        if (currentOwnerId() !== ownerId) {
          throw new Error('Chat not found');
        }

        return work();
      })
    );
  const canSee = deps.canSeeChat ?? (() => true);
  const host: OwnerHost = {
    ownerId,
    run,
    enterChat: enter,
    canSee,
    openView: <Schema>(id: string, migrations: FeatureMigrations) => databases.viewFor<Schema>(ownerId, id, migrations),
    rootBlobs: deps.blobs ?? (await storageRegistry.openBlobStore('memory:')),
    sender: { current: undefined }
  };
  registerFeatureStatics(features);

  const running: (FeatureRuntime & { id: string })[] = [];
  for (const {
    manifest: { id, capabilities = [] },
    setup
  } of features) {
    try {
      const runtime = await run(async () => setup?.(contextFor(id, deps, host, capabilities.includes('core-stores'))));
      running.push({ id, ...runtime });
    } catch (error) {
      console.warn(`[contrib] ${id}: setup failed:`, error);
      // A shared connection is other users' too. Only a host's own is closed.
      if (ownDatabases) {
        // Let queries the feature started before it failed finish, so they do not land on a closed database.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await ownDatabases.closeFeature(id).catch((failure) => console.warn(`[contrib] ${id}: database cleanup failed:`, failure));
      }

      running.push({ id });
    }
  }

  const privileged = joinFirstParty(
    running.flatMap((runtime, i) => {
      const {
        id,
        tools: _tools,
        hooks: _hooks,
        describeChat: _describe,
        fullHooks,
        ipc: _ipc,
        onThreadDeleted: _a,
        onThreadForked: _b,
        exportData: _c,
        importData: _d,
        search: _e,
        sweepOrphans: _f,
        onQuit: _g,
        flush: _flush,
        isBusy: _h,
        windows: _i,
        ...parts
      } = runtime;
      const { granted, refused } = grantedParts(features[i].manifest.capabilities ?? [], { ...parts, ...(fullHooks ? { hooks: fullHooks } : {}) });
      if (refused.length) {
        console.warn(`[contrib] ${id}: not granted ${refused.join(', ')}; it has to declare the capability.`);
      }

      return Object.keys(granted).length ? [{ id, ...boundParts(host, granted) }] : [];
    })
  );
  /** One feature at a time; one that fails does not stop the rest. */
  const each = async (what: string, call: (runtime: FeatureRuntime) => void | Promise<void>) => {
    for (const runtime of running) {
      try {
        await run(async () => call(runtime));
      } catch (e) {
        console.warn(`[contrib] ${runtime.id}: ${what} failed:`, e);
      }
    }
  };

  /** `guarded`, run as the owner. */
  const ask = <Result>(id: string, what: string, call: () => Result, otherwise: Result): Result => guarded(id, what, () => run(call), otherwise);
  let disposal: Promise<void> | undefined;

  /** For the window observers, which the process keeps after the host is gone: a disposed host does nothing. */
  const runUnlessDisposed: RunAsHostOwner = <Result>(work: () => Result): Result => (disposal ? (undefined as Result) : run(work));

  return {
    privileged,
    /** What the features want to know about the app's windows. A disposed host hears nothing more. */
    windowObservers: running.flatMap((feature) => (feature.windows ? [withBoundMethods(runUnlessDisposed, feature.windows)] : [])),
    /** Whether any feature has work under way. One that cannot say counts as busy, so nothing of its is cut off. */
    isBusy: (): boolean => running.some((feature) => ask(feature.id, 'isBusy', () => feature.isBusy?.() ?? false, true)),
    tools: () => running.flatMap((feature) => ask(feature.id, 'tools', () => feature.tools?.() ?? [], [])),
    hooks: running.flatMap((feature) => (feature.hooks ? [guardedHooks(feature.id, feature.hooks, enter)] : [])),
    /** `more` are the channels of what was made after setup (a feature that starts runs gives its handlers then). */
    registerIpc(handle: (channel: ContribChannel, listener: (event: unknown, ...args: unknown[]) => unknown) => void, more: FeatureIpc[] = []) {
      for (const ipc of [...running.map((feature) => feature.ipc), ...more]) {
        for (const [method, handler] of Object.entries(ipc?.handlers ?? {})) {
          const feature = running.find((entry) => entry.id === ipc!.id);
          handle(channelOf(ipc!.id, method), (e, ...args) => {
            // A call is routed to its caller's host. One that arrives while acting for someone else would answer with this user's data.
            const acting = currentAudience();
            if (acting && acting.ownerId !== ownerId) {
              throw new Error('This feature host belongs to another user.');
            }

            return run(() => {
              host.sender.current = (e as { sender?: unknown } | undefined)?.sender;

              for (const position of ipc?.chats?.[method] ?? []) {
                const threadId = args[position];
                if (typeof threadId === 'string') {
                  assertSeen(canSee, threadId);
                }
              }

              const result = handler(...args);
              if (!feature?.flush) {
                return result;
              }

              return Promise.resolve(result).then(async (value) => {
                await feature.flush?.();

                return value;
              });
            });
          });
        }
      }
    },
    threadDeleted: (threadId: string) => each('onThreadDeleted', (feature) => enter(threadId, () => feature.onThreadDeleted?.(threadId))),
    threadForked: (from: string, to: string) => each('onThreadForked', (feature) => enter(to, () => feature.onThreadForked?.(from, to))),
    /** Each feature's part of an export, by feature id. A feature with nothing to give, or one that throws, is left out. */
    async exportData(): Promise<Record<string, unknown>> {
      const parts: Record<string, unknown> = {};
      for (const feature of running) {
        const exported = await guardedAsync(feature.id, 'exportData', () => run(() => feature.exportData?.()));
        if (exported !== undefined) {
          parts[feature.id] = exported;
        }
      }

      return parts;
    },
    /** A feature's part of an import. A part for a feature this build does not have is ignored. */
    async importData(id: string, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) {
      const feature = running.find((candidate) => candidate.id === id);
      if (feature?.importData) {
        await guardedAsync(id, 'importData', () => run(() => feature.importData?.(exported, importedChatIds, shift)));
      }
    },
    /** What the features found for a search, in the order the features are listed. A feature that throws finds nothing. */
    search: (query: string, limit: number): ContentHit[] =>
      running.flatMap((feature) => ask(feature.id, 'search', () => feature.search?.(query, limit) ?? [], [])),
    describeChat: (threadId: string) =>
      running.map((feature) => ask(feature.id, 'describeChat', () => feature.describeChat?.(threadId), undefined)).find(Boolean),
    sweepOrphans: (liveChatIds: ReadonlySet<string>) => each('sweepOrphans', (feature) => feature.sweepOrphans?.(liveChatIds)),
    /** Stops every feature of this user. Shared databases stay open. Calling it again waits for the same closing. */
    dispose(): Promise<void> {
      disposal ??= (async () => {
        await each('onQuit', (feature) => feature.onQuit?.());
        await each('flush', (feature) => feature.flush?.());
        await ownDatabases?.close().catch((error) => console.warn('[contrib] closing a database failed:', error));
      })();

      return disposal;
    }
  };
}
