import type { ImportShift } from '../transfer/shift';
import { openOwnedFeatureDatabase } from './feature-ownership';
import { ownerDirectory } from '../owned-stores';
import { currentOwnerId } from '../ownership';
import { join } from 'node:path';
import type { FeatureDb, FeatureMigrations, OpenFeatureDatabase } from './feature-database';
import { storageRegistry, type BlobStore } from '../storage';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '@mempengy/shared/contrib';
import type { ContentHit } from '@mempengy/shared/ipc/chats';
import { createSettingsFile } from '../settings-file';
import type { RunHooks, RunOverrides } from '../run-hooks';
import { joinFirstParty } from '../first-party';
import { theme } from '@mempengy/themes/active';
import { grantedParts } from './privileged';
import type { BrowserWindow } from 'electron';
import { registerFileEngine } from '../file-engine';
import { registerPartRules } from '../agent/tools/claim-rules';
import type { CoreAccess, FeatureContext, FeatureHooks, FeatureIpc, FeatureRuntime, FeatureSkills, MainFeature } from './types';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents' | 'spawnIsolated' | 'astGrep'> {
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
  openDatabase: OpenFeatureDatabase;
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

/** Keys that last until the app quits, for a host made without a secret store. Each user has their own. */
function secretsInMemory(): FeatureContext['secrets'] {
  const keysByOwner = new Map<string, Map<string, string>>();
  const keys = () => {
    const ownerId = currentOwnerId();
    let own = keysByOwner.get(ownerId);
    if (!own) {
      own = new Map();
      keysByOwner.set(ownerId, own);
    }

    return own;
  };

  return {
    get: (name) => keys().get(name),
    has: (name) => keys().has(name),
    set: (name, value) => {
      keys().set(name, value.trim());
    },
    remove: (name) => {
      keys().delete(name);
    }
  };
}

/** The feature's settings file: each user has one of their own, found again at each call, since a feature is set up once for everyone. */
function settingsOfCaller(directory: string, id: string): FeatureContext['settings'] {
  const file = () => createSettingsFile(ownerDirectory(directory), id);

  return { read: (defaults) => file().read(defaults), write: (value) => file().write(value) };
}

/** The feature's keys, looked up for whoever is asking at each call. A feature is set up once, so a store bound then would be one user's for all. */
function secretsOfCaller(id: string, open: (feature: string) => FeatureContext['secrets']): FeatureContext['secrets'] {
  return {
    get: (name) => open(id).get(name),
    has: (name) => open(id).has(name),
    set: (name, value) => open(id).set(name, value),
    remove: (name) => open(id).remove(name)
  };
}

function contextFor(
  id: string,
  deps: HostDeps,
  rootBlobs: BlobStore,
  opened: Map<string, Promise<FeatureDb<unknown>>>,
  hasCoreStores: boolean,
  sender: { current: unknown }
): FeatureContext {
  const canSee = deps.canSeeChat ?? (() => true);

  return {
    senderWindow: () => deps.windowOfSender(sender.current),
    ...(hasCoreStores && deps.core ? { core: deps.core } : {}),
    settings: settingsOfCaller(deps.settingsDir, id),
    secrets: deps.secretsOf ? secretsOfCaller(id, deps.secretsOf) : secretsInMemory(),
    dataDir: () => {
      const dir = ownerDirectory(join(deps.dataDir, id));
      mkdirSync(dir, { recursive: true });

      return dir;
    },
    cacheDir: () => {
      const dir = ownerDirectory(join(deps.cacheDir ?? join(deps.dataDir, '.cache'), id));
      mkdirSync(dir, { recursive: true, mode: 0o700 });

      return dir;
    },
    database: <Schema = unknown>(migrations: FeatureMigrations): Promise<FeatureDb<Schema>> => {
      let db = opened.get(id);
      if (!db) {
        db = openOwnedFeatureDatabase(deps.openDatabase, id, migrations);
        opened.set(id, db);
      }

      return db as Promise<FeatureDb<Schema>>;
    },
    blobs: rootBlobs.scope(`contrib:${id}`),
    isOwnChat: canSee,
    assertChat: (threadId) => assertSeen(canSee, threadId),
    chat: (threadId) => (canSee(threadId) ? deps.chat(threadId) : undefined),
    resourceIdOf: deps.resourceIdOf,
    runForChat: deps.runForChat ?? ((_threadId, work) => work()),
    rootOf: deps.rootOf,
    push: (contract, name, payload) => deps.send({ feature: contract.id, name, payload }),
    spawnIsolated: deps.spawnIsolated,
    astGrep: deps.astGrep,
    invalidateAgents: deps.invalidateAgents,
    skills: deps.skills ?? { list: () => [], read: () => '' },
    createChatModel:
      deps.createChatModel ??
      (() => {
        throw new Error('No chat model provider is available.');
      }),
    openExternal: deps.openExternal ?? (() => undefined),
    personaName: deps.personaName ?? (() => theme.brand.persona)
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

/** Sets up every feature once and gathers what each one contributes. */
export async function createFeatureHost(features: readonly MainFeature[], deps: HostDeps) {
  const rootBlobs = deps.blobs ?? (await storageRegistry.openBlobStore('memory:'));
  const databases = new Map<string, Promise<FeatureDb<unknown>>>();
  const canSee = deps.canSeeChat ?? (() => true);
  const enter: FeatureContext['runForChat'] = deps.runForChat ?? ((_threadId, work) => work());
  /** Who sent the call being answered, for `senderWindow`. Handlers start synchronously, so nothing else can change it before they read it. */
  const sender: { current: unknown } = { current: undefined };
  const running: (FeatureRuntime & { id: string })[] = [];
  for (const {
    manifest: { id, capabilities = [] },
    setup
  } of features) {
    try {
      const runtime = await setup?.(contextFor(id, deps, rootBlobs, databases, capabilities.includes('core-stores'), sender));
      running.push({ id, ...runtime });
    } catch (error) {
      console.warn(`[contrib] ${id}: setup failed:`, error);
      const pending = databases.get(id);
      databases.delete(id);
      if (pending) {
        // Let queries the feature started before it failed finish, so they do not land on a closed database.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await pending.then((db) => db.close()).catch((failure) => console.warn(`[contrib] ${id}: database cleanup failed:`, failure));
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
        partRules: _h,
        fileEngines: _i,
        windows: _j,
        ...parts
      } = runtime;
      const { granted, refused } = grantedParts(features[i].manifest.capabilities ?? [], { ...parts, ...(fullHooks ? { hooks: fullHooks } : {}) });
      if (refused.length) {
        console.warn(`[contrib] ${id}: not granted ${refused.join(', ')}; it has to declare the capability.`);
      }

      return Object.keys(granted).length ? [{ id, ...granted }] : [];
    })
  );
  for (const runtime of running) {
    for (const [format, engine] of Object.entries(runtime.fileEngines ?? {})) {
      registerFileEngine(format, engine);
    }

    for (const [kind, rules] of Object.entries(runtime.partRules ?? {})) {
      registerPartRules(kind, rules);
    }
  }

  /** One feature at a time; one that fails does not stop the rest. */
  const each = async (what: string, call: (runtime: FeatureRuntime) => void | Promise<void>) => {
    for (const runtime of running) {
      try {
        await call(runtime);
      } catch (e) {
        console.warn(`[contrib] ${runtime.id}: ${what} failed:`, e);
      }
    }
  };

  return {
    privileged,
    /** What the features want to know about the app's windows. */
    windowObservers: running.flatMap((feature) => (feature.windows ? [feature.windows] : [])),
    tools: () => running.flatMap((feature) => guarded(feature.id, 'tools', () => feature.tools?.() ?? [], [])),
    hooks: running.flatMap((feature) => (feature.hooks ? [guardedHooks(feature.id, feature.hooks, enter)] : [])),
    /** `more` are the channels of what was made after setup (a feature that starts runs gives its handlers then). */
    registerIpc(handle: (channel: ContribChannel, listener: (event: unknown, ...args: unknown[]) => unknown) => void, more: FeatureIpc[] = []) {
      for (const ipc of [...running.map((feature) => feature.ipc), ...more]) {
        for (const [method, handler] of Object.entries(ipc?.handlers ?? {})) {
          const feature = running.find((entry) => entry.id === ipc!.id);
          handle(channelOf(ipc!.id, method), (e, ...args) => {
            sender.current = (e as { sender?: unknown } | undefined)?.sender;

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
        }
      }
    },
    threadDeleted: (threadId: string) => each('onThreadDeleted', (feature) => enter(threadId, () => feature.onThreadDeleted?.(threadId))),
    threadForked: (from: string, to: string) => each('onThreadForked', (feature) => enter(to, () => feature.onThreadForked?.(from, to))),
    /** Each feature's part of an export, by feature id. A feature with nothing to give, or one that throws, is left out. */
    async exportData(): Promise<Record<string, unknown>> {
      const parts: Record<string, unknown> = {};
      for (const feature of running) {
        const exported = await guardedAsync(feature.id, 'exportData', () => feature.exportData?.());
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
        await guardedAsync(id, 'importData', () => feature.importData?.(exported, importedChatIds, shift));
      }
    },
    /** What the features found for a search, in the order the features are listed. A feature that throws finds nothing. */
    search: (query: string, limit: number): ContentHit[] =>
      running.flatMap((feature) => guarded(feature.id, 'search', () => feature.search?.(query, limit) ?? [], [])),
    describeChat: (threadId: string) =>
      running.map((feature) => guarded(feature.id, 'describeChat', () => feature.describeChat?.(threadId), undefined)).find(Boolean),
    sweepOrphans: (liveChatIds: ReadonlySet<string>) => each('sweepOrphans', (feature) => feature.sweepOrphans?.(liveChatIds)),
    async dispose() {
      await each('onQuit', (feature) => feature.onQuit?.());
      await each('flush', (feature) => feature.flush?.());
      for (const [id, pending] of databases) {
        await guardedAsync(id, 'closing a database', async () => (await pending).close());
      }
      databases.clear();
    }
  };
}
