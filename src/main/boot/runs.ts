import { parseModelRef } from '../../shared/model-ref';
import { ChangeTracker } from '../change-tracker';
import { composeHooks } from '../run-hooks';
import { CommentAsks } from '../comment-asks';
import { MessageSubmission } from '../message-submission';
import { RunCoordinator } from '../runs';
import type { AppPaths } from '../paths';
import { SessionStore } from '../sessions';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';
import { finishWorker } from './workers';
import { getBrowser } from '../window';
import { workerModelHooks } from '../workers/build-model';

/** The window's view of each chat. */
export function createSessions({
  models,
  stores,
  extensions,
  agent,
  features
}: {
  models: Models;
  stores: Stores;
  extensions: Extensions;
  agent: Agent['agent'];
  features: Agent['features'];
}) {
  const sessions = new SessionStore(models.threads, models.transcripts);
  sessions.recover(); // runs cut short by the last quit end as stopped before any window looks
  // Every change to a document or file tells the window, so an open editor shows what an agent (or a huddle member) wrote.
  stores.artifacts.onChange = (threadId, artifactId, version, actor) => {
    sessions.emit(threadId, { type: 'artifact_changed', artifactId, version, actor });
    stores.bus.emit('documentChanged', { threadId, artifactId, version, actor });
  };

  // What an agent is built from changes only when one of these says so (the rest is part of its cache key).
  for (const store of [models.settings, extensions.mcp, extensions.plugins, extensions.skills]) {
    store.changed.on(() => agent.invalidate());
  }

  for (const changed of features.privileged.changed) {
    changed.on(() => agent.invalidate());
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

export function createRuns({ models, stores, services, agent: { agent, features, computerLock, computerAccess }, sessions }: RunParts) {
  const { settings, threads, transcripts, providers } = models;
  const { workers, snapshots } = stores;
  const tracker = new ChangeTracker();
  const hooks = composeHooks([...features.privileged.hooks, workerModelHooks(workers, () => settings.orchestrator), ...features.hooks]);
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
    hooks,
    onTurnEnd: (id, outcome, text) => {
      computerLock.release(id);
      computerAccess.endTurn(id);
      getBrowser()?.endTurn(id);
      stores.bus.emit('turnEnded', { threadId: id, text });
      commentAsks.turnEnded(id, outcome);
      const model = threads.get(id)?.model || settings.activeModel;
      const providerId = model ? parseModelRef(model).provider : '';
      if (providerId) {
        void providers.getUsageLimits(providerId, { force: true });
      }

      void finishWorker(stores, id, outcome, text).then((worker) => worker && runs.workFinished(worker.parentThreadId));
    }
  });

  services.jobs.onEnd((job) => runs.workFinished(job.threadId));

  const submission = new MessageSubmission({ runs, sessions, hooks });
  const commentAsks = new CommentAsks({
    comments: stores.comments,
    submission,
    hooks,
    personaName: () => settings.profile.personaName,
    blocks: (id) => sessions.snapshot(id).state.blocks
  });

  return { runs, submission, commentAsks, tracker, snapshots };
}

export type Runs = ReturnType<typeof createRuns>;
