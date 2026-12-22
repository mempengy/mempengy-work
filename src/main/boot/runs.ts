import { join } from 'node:path';
import { parseModelRef } from '../../shared/model-ref';
import { ChangeTracker } from '../change-tracker';
import { composeHooks } from '../run-hooks';
import { RunCoordinator } from '../runs';
import type { AppPaths } from '../paths';
import { SessionStore } from '../sessions';
import { SnapshotStore } from '../snapshots';
import { copy } from '../../themes/active';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Models } from './models';
import { notifyWhenAway, type Services } from './services';
import type { Stores } from './stores';
import { getBrowser } from '../window';

/** The window's view of each chat. */
export function createSessions({ models, stores, extensions, agent }: { models: Models; stores: Stores; extensions: Extensions; agent: Agent['agent'] }) {
  const sessions = new SessionStore(models.threads, models.transcripts);
  sessions.recover(); // runs cut short by the last quit end as stopped before any window looks
  // Every change to a document or file tells the window, so an open editor shows what an agent (or a huddle member) wrote.
  stores.artifacts.onChange = (threadId, artifactId, version, actor) => sessions.emit(threadId, { type: 'artifact_changed', artifactId, version, actor });
  // What an agent is built from changes only when one of these says so (the rest is part of its cache key).
  for (const store of [models.settings, extensions.mcp, extensions.plugins, extensions.skills]) {
    store.changed.on(() => agent.invalidate());
  }

  return sessions;
}

export interface RunParts {
  paths: AppPaths;
  models: Models;
  stores: Stores;
  services: Services;
  agent: Agent;
  sessions: SessionStore;
}

export function createRuns({ paths, models, stores, services, agent: { agent, features, computerLock, computerAccess }, sessions }: RunParts) {
  const { settings, threads, transcripts, providers } = models;
  const { workers, huddle } = stores;
  const tracker = new ChangeTracker();
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));
  const runs = new RunCoordinator({
    settings,
    threads,
    transcripts,
    sessions,
    agent,
    attachments: stores.attachments,
    networkApprovals: services.networkApprovals,
    computerAccess,
    jobs: services.jobs,
    projects: stores.projects,
    tracker,
    snapshots,
    workers,
    hooks: composeHooks([huddle.hooks, ...features.hooks]),
    // A worker's run ended: save its work as a commit on its branch, and let the user know if they are elsewhere.
    onTurnEnd: (id, outcome, text) => {
      computerLock.release(id);
      computerAccess.endTurn(id);
      getBrowser()?.endTurn(id);
      huddle.turnEnded(id, text);
      const model = threads.get(id)?.model || settings.activeModel;
      const providerId = model ? parseModelRef(model).provider : '';
      if (providerId) {
        void providers.getUsageLimits(providerId, { force: true });
      }

      void workers.finish(id, outcome, text).then((worker) => {
        if (worker) {
          notifyWhenAway(() => copy.system.notifications.worker(outcome === 'done' ? 'finished' : outcome), worker.name);
        }
      });
    }
  });

  return { runs, tracker, snapshots };
}

export type Runs = ReturnType<typeof createRuns>;
