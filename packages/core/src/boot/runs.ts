import type { ChatAccess } from '../chat-access';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { runUnscoped } from '../ownership';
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
  const sessions = new SessionStore(models.threads, models.transcripts, undefined, models.leases);
  if (models.cluster) {
    sessions.joinCluster(models.cluster);
  }

  // Every user's interrupted runs end here, so the start-up sweep sees all of them rather than only the local user's.
  void runUnscoped(() => sessions.recover()); // runs cut short by the last quit end as stopped before any window looks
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
  /** What the host lends chats for their turns. Left out, a chat uses only what the server has. */
  access?: ChatAccess;
}

export function createRuns({ models, stores, services, agent: { agent, features, workspace }, sessions, access }: RunParts) {
  // A computer that does not come back in time cuts off the runs that were waiting on it: they end as cut off, ready to resume.
  services.runtimes.onGaveUp((chatIds) => {
    for (const chatId of chatIds) {
      agent.stopLost(chatId);
    }
  });
  const { settings, threads, transcripts, providers } = models;
  const { snapshots } = stores;
  const { tracker } = workspace;
  const hooks = composeHooks([...features.privileged.hooks, ...features.hooks]);
  const runs = new RunCoordinator({
    settings,
    threads,
    transcripts,
    sessions,
    agent,
    attachments: stores.attachments,
    networkApprovals: services.networkApprovals,
    jobs: services.jobs,
    projects: stores.projects,
    tracker,
    snapshots,
    hooks,
    access,
    onTurnEnd: async (id, outcome, text) => {
      stores.bus.emit('turnEnded', { threadId: id, text, outcome });
      commentAsks.turnEnded(id, outcome);
      const model = (await threads.get(id))?.model || settings.activeModel;
      const providerId = model ? parseModelRef(model).provider : '';
      if (providerId) {
        void providers.getUsageLimits(providerId, { force: true });
      }
    }
  });

  services.jobs.onEnd((job) => runs.workFinished(job.threadId));

  const submission = new MessageSubmission({ runs, sessions, hooks, access });
  const commentAsks = new CommentAsks({
    comments: stores.comments,
    submission,
    hooks,
    personaName: () => settings.profile.personaName,
    blocks: (id) => sessions.snapshot(id).state.blocks
  });

  // A command's git traffic is served only while a run of its chat is going.
  services.git.bind({ isRunning: (chatId) => runs.isBusy(chatId) });

  return { runs, submission, commentAsks, tracker, snapshots };
}

export type Runs = ReturnType<typeof createRuns>;
