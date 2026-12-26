import type { ImportShift } from '../transfer/shift';
import { join } from 'node:path';
import { openFeatureDatabase, wrapFeatureDatabase, type FeatureDb } from './feature-database';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '../../shared/contrib';
import type { ContentHit } from '../../shared/ipc/chats';
import { createSettingsFile } from '../settings-file';
import type { RunHooks, RunOverrides } from '../run-hooks';
import { joinFirstParty } from '../first-party';
import { theme } from '../../themes/active';
import { grantedParts } from './privileged';
import type { BrowserWindow } from 'electron';
import { registerFileEngine } from '../file-engine';
import { registerPartRules } from '../agent/tools/claim-rules';
import type { CoreAccess, FeatureContext, FeatureHooks, FeatureIpc, FeatureRuntime, FeatureSkills, MainFeature } from './types';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents' | 'spawnIsolated' | 'astGrep'> {
  settingsDir: string;
  /** The feature's encrypted keys, by feature id. Left out (in tests), keys are kept in memory only. */
  secretsOf?: (feature: string) => FeatureContext['secrets'];
  dataDir: string;
  /** User-private OS cache root for disposable feature data, outside exports and OS backups. Defaults next to `dataDir` in tests. */
  cacheDir?: string;
  /** Where each feature's database lives, in `<id>/feature.db`. Outside the data folder, which an export copies as plain files. */
  databaseDir: string;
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

/** Keys that last until the app quits, for a host made without a secret store. */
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

function contextFor(id: string, deps: HostDeps, opened: Map<string, FeatureDb<unknown>>, hasCoreStores: boolean, sender: { current: unknown }): FeatureContext {
  return {
    senderWindow: () => deps.windowOfSender(sender.current),
    ...(hasCoreStores && deps.core ? { core: deps.core } : {}),
    settings: createSettingsFile(deps.settingsDir, id),
    secrets: deps.secretsOf?.(id) ?? secretsInMemory(),
    dataDir: () => {
      const dir = join(deps.dataDir, id);
      mkdirSync(dir, { recursive: true });

      return dir;
    },
    cacheDir: () => {
      const dir = join(deps.cacheDir ?? join(deps.dataDir, '.cache'), id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });

      return dir;
    },
    database: <Schema = unknown>(steps: readonly string[]): FeatureDb<Schema> => {
      let db = opened.get(id);
      if (!db) {
        opened.set(id, (db = wrapFeatureDatabase(openFeatureDatabase(join(deps.databaseDir, id, 'feature.db'), steps))));
      }

      return db as FeatureDb<Schema>;
    },
    chat: deps.chat,
    resourceIdOf: deps.resourceIdOf,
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

/** Only what a feature may change, even if it returns more. */
const allowed = (overrides: RunOverrides | undefined): RunOverrides | undefined =>
  overrides && { model: overrides.model, promptExtra: overrides.promptExtra, permissionCap: overrides.permissionCap };

function guardedHooks(id: string, hooks: FeatureHooks): RunHooks {
  return {
    options: (threadId) => guarded(id, 'options', () => allowed(hooks.options?.(threadId)), undefined),
    notes: (threadId) => guarded(id, 'notes', () => hooks.notes?.(threadId) ?? [], []),
    inbox: (threadId) => guarded(id, 'inbox', () => hooks.inbox?.(threadId) ?? [], []),
    onEvent: (threadId, ev) => guarded(id, 'onEvent', () => hooks.onEvent?.(threadId, ev), undefined),
    onTurnEnd: (threadId, outcome) => guarded(id, 'onTurnEnd', () => hooks.onTurnEnd?.(threadId, outcome), undefined)
  };
}

/** Sets up every feature once and gathers what each one contributes. */
export function createFeatureHost(features: readonly MainFeature[], deps: HostDeps) {
  const databases = new Map<string, FeatureDb<unknown>>();
  /** Who sent the call being answered, for `senderWindow`. Handlers start synchronously, so nothing else can change it before they read it. */
  const sender: { current: unknown } = { current: undefined };
  const running: (FeatureRuntime & { id: string })[] = features.map(({ manifest: { id, capabilities = [] }, setup }) => ({
    id,
    ...guarded(id, 'setup', () => setup?.(contextFor(id, deps, databases, capabilities.includes('core-stores'), sender)), undefined)
  }));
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
    hooks: running.flatMap((feature) => (feature.hooks ? [guardedHooks(feature.id, feature.hooks)] : [])),
    /** `more` are the channels of what was made after setup (a feature that starts runs gives its handlers then). */
    registerIpc(handle: (channel: ContribChannel, listener: (event: unknown, ...args: unknown[]) => unknown) => void, more: FeatureIpc[] = []) {
      for (const ipc of [...running.map((feature) => feature.ipc), ...more]) {
        for (const [method, handler] of Object.entries(ipc?.handlers ?? {})) {
          handle(channelOf(ipc!.id, method), (e, ...args) => {
            sender.current = (e as { sender?: unknown } | undefined)?.sender;

            return handler(...args);
          });
        }
      }
    },
    threadDeleted: (threadId: string) => each('onThreadDeleted', (feature) => feature.onThreadDeleted?.(threadId)),
    threadForked: (from: string, to: string) => each('onThreadForked', (feature) => feature.onThreadForked?.(from, to)),
    /** Each feature's part of an export, by feature id. A feature with nothing to give, or one that throws, is left out. */
    exportData(): Record<string, unknown> {
      const parts: Record<string, unknown> = {};
      for (const feature of running) {
        const exported = guarded(feature.id, 'exportData', () => feature.exportData?.(), undefined);
        if (exported !== undefined) {
          parts[feature.id] = exported;
        }
      }

      return parts;
    },
    /** A feature's part of an import. A part for a feature this build does not have is ignored. */
    importData(id: string, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) {
      const feature = running.find((candidate) => candidate.id === id);
      if (feature?.importData) {
        guarded(id, 'importData', () => feature.importData?.(exported, importedChatIds, shift), undefined);
      }
    },
    /** What the features found for a search, in the order the features are listed. A feature that throws finds nothing. */
    search: (query: string, limit: number): ContentHit[] =>
      running.flatMap((feature) => guarded(feature.id, 'search', () => feature.search?.(query, limit) ?? [], [])),
    describeChat: (threadId: string) =>
      running.map((feature) => guarded(feature.id, 'describeChat', () => feature.describeChat?.(threadId), undefined)).find(Boolean),
    sweepOrphans: (liveChatIds: ReadonlySet<string>) => void each('sweepOrphans', (feature) => feature.sweepOrphans?.(liveChatIds)),
    dispose() {
      for (const feature of running) {
        guarded(feature.id, 'onQuit', () => feature.onQuit?.(), undefined);
      }

      for (const db of databases.values()) {
        guarded('host', 'closing a database', () => db.close(), undefined);
      }

      databases.clear();
    }
  };
}
