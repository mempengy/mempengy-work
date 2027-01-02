import type { ImportShift } from '../transfer/shift';
import type { DataConnector } from '../data/feature-connection';
import { openDataHalf, type ConnectedData, type DataHalfHost } from './data-half';
import { guarded, guardedAsync, guardedHooks } from './guarded';
import type { OperationTable } from '../data/operation-table';
import { createClosableFeatureDatabases, type FeatureDatabases } from './feature-databases';
import { blobsOfOwner, boundParts, boundTo, secretsInMemory, secretsOfOwner, withBoundMethods, type RunAsHostOwner } from './owner-binding';
import { ownerDirectory } from '../owned-stores';
import { currentAudience, currentOwnerId, LOCAL_OWNER_ID, runAsOwner } from '../ownership';
import { join } from 'node:path';
import type { OpenFeatureDatabase } from './feature-database';
import type { BlobStore } from '../storage';
import { createScratchBlobs } from './scratch-blobs';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '@mempengy/shared/contrib';
import type { ContentHit } from '@mempengy/shared/ipc/chats';
import type { TextFiles } from '../json-file';
import { createSettingsFile } from '../settings-file';
import { joinFirstParty } from '../first-party';
import { copy, theme } from '@mempengy/themes/active';
import { grantedParts } from './privileged';
import type { BrowserWindow } from 'electron';
import { registerFileEngine } from '../file-engine';
import { registerPartRules } from '../agent/tools/claim-rules';
import type {
  CoreAccess,
  DesktopClientBridgeHandler,
  FeatureClientBridge,
  FeatureContext,
  FeatureIpc,
  FeatureRuntime,
  FeatureSkills,
  MainFeature
} from './types';

export { createFeatureDatabases, type FeatureDatabases } from './feature-databases';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents' | 'spawnIsolated' | 'astGrep'> {
  /** Whose host this is: its settings, secrets, folders and database are theirs, and what it calls runs as them. Left out, `local`'s. */
  ownerId?: string;
  /** The process's feature databases. Left out, the host opens its own with `openDatabase` and closes them when it is disposed. */
  databases?: FeatureDatabases;
  /** Whether a folder is on this machine and the user's. Left out, every folder is (the single-user app, and tests). */
  isFolderHere?: (folder: string) => boolean;
  /** Where projects are repositories and not folders: the clone of the user's project with this address, or undefined when none has it. */
  openRepository?: (address: string) => Promise<string | undefined>;
  /** Whether the chat is the caller's. Left out, every chat is (the single-user app, and tests). */
  canSeeChat?: (threadId: string) => boolean;
  /** Runs work as a chat's owner. Left out, work runs as whoever is asking (the single-user app, and tests). */
  runForChat?: FeatureContext['runForChat'];
  /** Whether another live process is running the chat. Left out, none is (one process). */
  isRunningElsewhere?: FeatureContext['isRunningElsewhere'];
  settingsDir: string;
  /** See `FeatureContext.keptFiles`. */
  settingsFiles?: TextFiles;
  /** The feature's encrypted keys, by feature id. Left out (in tests), keys are kept in memory only. */
  secretsOf?: (feature: string) => FeatureContext['secrets'];
  gitHosting?: FeatureContext['gitHosting'];
  dataDir: string;
  /** User-private OS cache root for disposable feature data, outside exports and OS backups. Defaults next to `dataDir` in tests. */
  cacheDir?: string;
  /**
   * The working half's client of a data half that is on another machine. With it no database is opened, and `databases` and
   * `openDatabase` are not needed.
   */
  dataClientOf?: (featureId: string, operations: OperationTable<never>) => unknown;
  /** Needed only when `databases` is left out. */
  openDatabase?: OpenFeatureDatabase;
  /** Root blob store; each feature receives a scoped view (`blobs.scope('contrib:' + id)`). */
  blobs?: BlobStore;
  /** How a feature's working half reaches its data half. Left out, it calls it directly. */
  connectData?: DataConnector;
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
  /** Reverse RPC bridge from a user's container to their connected Desktop client(s). */
  clientBridge?: FeatureClientBridge;
}

/** Throws the error a chat that is not there gives, so that another user's chat cannot be told from one that never existed. */
export function assertSeen(canSee: (threadId: string) => boolean, threadId: string): void {
  if (!canSee(threadId)) {
    throw new Error('Chat not found');
  }
}

/** What one user's host shares among the contexts of its features. */
interface OwnerHost {
  ownerId: string;
  run: RunAsHostOwner;
  enterChat: FeatureContext['runForChat'];
  canSee: (threadId: string) => boolean;
  openView: DataHalfHost<unknown>['openView'];
  rootBlobs: BlobStore;
  /** Who sent the call being answered, for `senderWindow`. Handlers start synchronously, so nothing else can change it before they read it. */
  sender: { current: unknown };
}

/** What one feature is given beyond what the host shares among them all. */
interface FeatureGrants {
  hasCoreStores: boolean;
  connected?: ConnectedData;
}

function contextFor(id: string, deps: HostDeps, host: OwnerHost, { hasCoreStores, connected }: FeatureGrants): FeatureContext {
  const { ownerId, run, canSee } = host;
  const settingsFile = createSettingsFile(ownerDirectory(deps.settingsDir, ownerId), id, deps.settingsFiles);
  const ownDirectory = (parent: string, mode?: number) => {
    const dir = ownerDirectory(join(parent, id), ownerId);
    mkdirSync(dir, { recursive: true, ...(mode === undefined ? {} : { mode }) });

    return dir;
  };

  return {
    senderWindow: () => run(() => deps.windowOfSender(host.sender.current)),
    ...(hasCoreStores && deps.core ? { core: deps.core } : {}),
    settings: {
      read: (defaults) => settingsFile.read(defaults),
      write: (value) => settingsFile.write(value),
      onChange: (listener) => settingsFile.onChange?.(listener) ?? (() => undefined)
    },
    secrets: deps.secretsOf ? secretsOfOwner(run, id, deps.secretsOf) : secretsInMemory(),
    gitHosting: deps.gitHosting,
    keptFiles: deps.settingsFiles,
    dataDir: () => ownDirectory(deps.dataDir),
    cacheDir: () => ownDirectory(deps.cacheDir ?? join(deps.dataDir, '.cache'), 0o700),
    dataClient: <Families>(operations: OperationTable<Families>): Families => {
      if ((connected?.operations as unknown) !== operations) {
        throw new Error(`${id} did not declare these operations.`);
      }

      return connected!.client as Families;
    },
    blobs: blobsOfOwner(run, host.rootBlobs.scope(`contrib:${id}`)),
    openFolder: boundTo(run, async (source: string) => {
      const folder = (await deps.openRepository?.(source)) ?? source;
      if (deps.isFolderHere && !deps.isFolderHere(folder)) {
        throw new Error(copy.system.projects.notHere);
      }

      return folder;
    }),
    isOwnChat: boundTo(run, canSee),
    assertChat: boundTo(run, (threadId: string) => assertSeen(canSee, threadId)),
    chat: boundTo(run, (threadId: string) => (canSee(threadId) ? deps.chat(threadId) : undefined)),
    resourceIdOf: boundTo(run, deps.resourceIdOf),
    runForChat: host.enterChat,
    isRunningElsewhere: boundTo(run, deps.isRunningElsewhere ?? (async () => false)),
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
    personaName: boundTo(run, deps.personaName ?? (() => theme.brand.persona)),
    chatKind: boundTo(run, (threadId: string) => (canSee(threadId) ? (deps.core?.threads.cached(threadId)?.kind ?? undefined) : undefined)),
    ...(deps.core?.localAccess ? { localAccess: deps.core.localAccess } : {}),
    ...(deps.clientBridge ? { clientBridge: deps.clientBridge } : {}),
    ...(deps.core?.frames ? { frames: deps.core.frames } : {}),
    mentionsInTranscripts: boundTo(run, (itemId: string) => deps.core?.transcripts.mentions(itemId) ?? Promise.resolve(false)),
    runtime: {
      isDesktop: Boolean(process.versions['electron']),
      ...(ownerId !== 'local' ? { partitionName: `persist:pengy-browser-${ownerId}` } : {})
    }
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
  if (!deps.databases && !openDatabase && !deps.dataClientOf) {
    throw new Error('A feature host needs `databases`, `openDatabase` or `dataClientOf`.');
  }

  const ownDatabases = deps.databases || !openDatabase ? undefined : createClosableFeatureDatabases(openDatabase);
  const databases = deps.databases ?? ownDatabases;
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
    openView: (id, migrations) => databases!.viewFor(ownerId, id, migrations),
    rootBlobs: deps.blobs ?? createScratchBlobs(),
    sender: { current: undefined }
  };
  registerFeatureStatics(features);

  const connectHalf = async (id: string, dataHalf: NonNullable<MainFeature['dataHalf']>) => {
    const operations = dataHalf.operations as OperationTable<never>;
    if (deps.dataClientOf) {
      return { operations, client: deps.dataClientOf(id, operations) };
    }

    return openDataHalf(id, dataHalf, {
      ownerId,
      openView: host.openView,
      blobs: blobsOfOwner(run, host.rootBlobs.scope(`contrib:${id}`)),
      connect: deps.connectData
    });
  };

  const running: (FeatureRuntime & { id: string })[] = [];
  for (const {
    manifest: { id, capabilities = [] },
    dataHalf,
    setup
  } of features) {
    try {
      const runtime = await run(async () => {
        const connected = dataHalf ? await connectHalf(id, dataHalf) : undefined;

        return setup?.(contextFor(id, deps, host, { hasCoreStores: capabilities.includes('core-stores'), connected }));
      });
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
        clientBridge: _j,
        ...parts
      } = runtime;
      const { granted, refused } = grantedParts(features[i].manifest.capabilities ?? [], { ...parts, ...(fullHooks ? { hooks: fullHooks } : {}) });
      if (refused.length) {
        console.warn(`[contrib] ${id}: not granted ${refused.join(', ')}; it has to declare the capability.`);
      }

      return Object.keys(granted).length ? [{ id, ...boundParts(ownerId, granted) }] : [];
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
    /** Desktop-side reverse RPC handlers contributed by features, keyed by feature id. */
    clientBridgeHandlers: (): { feature: string; bridge: DesktopClientBridgeHandler }[] =>
      running.flatMap((feature) => (feature.clientBridge ? [{ feature: feature.id, bridge: feature.clientBridge }] : [])),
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
