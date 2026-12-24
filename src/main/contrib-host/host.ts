import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '../../shared/contrib';
import { readJson, writeJson } from '../json-file';
import type { RunHooks, RunOverrides } from '../run-hooks';
import { openFeatureDatabase } from './feature-database';
import type { FeatureContext, FeatureHooks, FeatureRuntime, MainFeature } from './types';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents' | 'spawnIsolated' | 'astGrep'> {
  settingsDir: string;
  dataDir: string;
  /** Where each feature's database lives, in `<id>/feature.db`. Outside the data folder, which an export copies as plain files. */
  databaseDir: string;
  send: (event: ContribEvent) => void;
}

function contextFor(id: string, deps: HostDeps, opened: Map<string, DatabaseSync>): FeatureContext {
  const settingsFile = join(deps.settingsDir, `${id}.json`);

  return {
    settings: {
      read: (defaults) => ({ ...defaults, ...readJson(settingsFile, {}) }),
      write: (value) => {
        mkdirSync(deps.settingsDir, { recursive: true });
        writeJson(settingsFile, value, { pretty: true });
      }
    },
    dataDir: () => {
      const dir = join(deps.dataDir, id);
      mkdirSync(dir, { recursive: true });

      return dir;
    },
    database: (steps) => {
      let db = opened.get(id);
      if (!db) {
        opened.set(id, (db = openFeatureDatabase(join(deps.databaseDir, id, 'feature.db'), steps)));
      }

      return db;
    },
    chat: deps.chat,
    resourceIdOf: deps.resourceIdOf,
    rootOf: deps.rootOf,
    push: (contract, name, payload) => deps.send({ feature: contract.id, name, payload }),
    spawnIsolated: deps.spawnIsolated,
    astGrep: deps.astGrep,
    invalidateAgents: deps.invalidateAgents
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
  const databases = new Map<string, DatabaseSync>();
  const running: (FeatureRuntime & { id: string })[] = features.map(({ manifest: { id }, setup }) => ({
    id,
    ...guarded(id, 'setup', () => setup?.(contextFor(id, deps, databases)), undefined)
  }));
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
    tools: () => running.flatMap((feature) => guarded(feature.id, 'tools', () => feature.tools?.() ?? [], [])),
    hooks: running.flatMap((feature) => (feature.hooks ? [guardedHooks(feature.id, feature.hooks)] : [])),
    registerIpc(handle: (channel: ContribChannel, listener: (event: unknown, ...args: unknown[]) => unknown) => void) {
      for (const { ipc } of running) {
        if (!ipc) {
          continue;
        }

        for (const [method, handler] of Object.entries(ipc.handlers)) {
          handle(channelOf(ipc.id, method), (_e, ...args) => handler(...args));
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
    importData(id: string, exported: unknown, importedChatIds: ReadonlySet<string>) {
      const feature = running.find((candidate) => candidate.id === id);
      if (feature?.importData) {
        guarded(id, 'importData', () => feature.importData?.(exported, importedChatIds), undefined);
      }
    },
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
