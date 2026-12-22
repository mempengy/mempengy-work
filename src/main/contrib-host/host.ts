import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { channelOf, type ContribChannel, type ContribEvent } from '../../shared/contrib';
import { readJson, writeJson } from '../json-file';
import type { RunHooks, RunOverrides } from '../run-hooks';
import type { FeatureContext, FeatureHooks, FeatureRuntime, MainFeature } from './types';

export interface HostDeps extends Pick<FeatureContext, 'chat' | 'resourceIdOf' | 'rootOf' | 'invalidateAgents'> {
  settingsDir: string;
  dataDir: string;
  send: (event: ContribEvent) => void;
}

function contextFor(id: string, d: HostDeps): FeatureContext {
  const settingsFile = join(d.settingsDir, `${id}.json`);

  return {
    settings: {
      read: (defaults) => ({ ...defaults, ...readJson(settingsFile, {}) }),
      write: (value) => {
        mkdirSync(d.settingsDir, { recursive: true });
        writeJson(settingsFile, value, { pretty: true });
      }
    },
    dataDir: () => {
      const dir = join(d.dataDir, id);
      mkdirSync(dir, { recursive: true });

      return dir;
    },
    chat: d.chat,
    resourceIdOf: d.resourceIdOf,
    rootOf: d.rootOf,
    push: (contract, name, payload) => d.send({ feature: contract.id, name, payload }),
    invalidateAgents: d.invalidateAgents
  };
}

/** A feature that throws is logged and skipped: it must not stop a run, a chat's deletion or the app's start. */
function guarded<T>(id: string, what: string, f: () => T, otherwise: T): T {
  try {
    return f();
  } catch (e) {
    console.warn(`[contrib] ${id}: ${what} failed:`, e);

    return otherwise;
  }
}

/** Only what a feature may change, even if it returns more. */
const allowed = (o: RunOverrides | undefined): RunOverrides | undefined => o && { model: o.model, promptExtra: o.promptExtra, permissionCap: o.permissionCap };

function guardedHooks(id: string, h: FeatureHooks): RunHooks {
  return {
    options: (t) => guarded(id, 'options', () => allowed(h.options?.(t)), undefined),
    notes: (t) => guarded(id, 'notes', () => h.notes?.(t) ?? [], []),
    inbox: (t) => guarded(id, 'inbox', () => h.inbox?.(t) ?? [], []),
    onEvent: (t, ev) => guarded(id, 'onEvent', () => h.onEvent?.(t, ev), undefined),
    onTurnEnd: (t, outcome) => guarded(id, 'onTurnEnd', () => h.onTurnEnd?.(t, outcome), undefined)
  };
}

/** Sets up every feature once and gathers what each one contributes. */
export function createFeatureHost(features: readonly MainFeature[], deps: HostDeps) {
  const running: (FeatureRuntime & { id: string })[] = features.map(({ manifest: { id }, setup }) => ({
    id,
    ...guarded(id, 'setup', () => setup?.(contextFor(id, deps)), undefined)
  }));
  /** One feature at a time; one that fails does not stop the rest. */
  const each = async (what: string, f: (runtime: FeatureRuntime) => void | Promise<void>) => {
    for (const runtime of running) {
      try {
        await f(runtime);
      } catch (e) {
        console.warn(`[contrib] ${runtime.id}: ${what} failed:`, e);
      }
    }
  };

  return {
    tools: () => running.flatMap((f) => guarded(f.id, 'tools', () => f.tools?.() ?? [], [])),
    hooks: running.flatMap((f) => (f.hooks ? [guardedHooks(f.id, f.hooks)] : [])),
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
    threadDeleted: (threadId: string) => each('onThreadDeleted', (f) => f.onThreadDeleted?.(threadId)),
    threadForked: (from: string, to: string) => each('onThreadForked', (f) => f.onThreadForked?.(from, to)),
    dispose() {
      for (const f of running) {
        guarded(f.id, 'onQuit', () => f.onQuit?.(), undefined);
      }
    }
  };
}
