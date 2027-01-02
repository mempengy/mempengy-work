// A user's chats and the runs on them, made the same on a server, on Desktop and in a user's container. Nothing here opens a database.
import type { ChatAccess } from '../chat-access';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { composeHooks } from '../run-hooks';
import { CommentAsks } from '../comment-asks';
import { MessageSubmission } from '../message-submission';
import { RunCoordinator } from '../runs';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import type { SessionStore } from '../sessions';
import type { AgentModels, AgentServices } from './agent-core';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Stores } from './stores';

/** What tells a user's chats that their documents changed, and drops their built agents when what they are made from did. */
export function connectSessions(
  {
    models,
    stores,
    extensions,
    agent: { agent, features },
    sessions
  }: Omit<RunParts, 'services' | 'paths' | 'access'> & { extensions: Pick<Extensions, 'skills' | 'plugins' | 'mcp'> },
  cleanup: Shutdown
) {
  // Every change to a document or file tells the window, so an open editor shows what an agent (or a huddle member) wrote.
  stores.artifacts.onChange = (threadId, artifactId, version, actor) => {
    sessions.emit(threadId, { type: 'artifact_changed', artifactId, version, actor });
    stores.bus.emit('documentChanged', { threadId, artifactId, version, actor });
  };

  // What an agent is built from changes only when one of these says so (the rest is part of its cache key).
  for (const changed of [
    models.settings.changed,
    extensions.mcp.changed,
    extensions.plugins.changed,
    extensions.skills.changed,
    ...features.privileged.changed
  ]) {
    cleanup.add(
      'agent rebuilding',
      changed.on(() => agent.invalidate())
    );
  }
}

export interface RunParts {
  paths: AppPaths;
  models: AgentModels;
  stores: Stores;
  services: Pick<AgentServices, 'jobs' | 'networkApprovals'>;
  agent: Agent;
  sessions: SessionStore;
  /** What the host lends chats for their turns. Left out, a chat uses only what the server has. */
  access?: ChatAccess;
}

export function createRuns({ models, stores, services, agent: { agent, features, workspace }, sessions, access }: RunParts) {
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
      const chat = await threads.get(id);
      const model = chat?.model || settings.activeModel;
      const providerId = model ? parseModelRef(model).provider : '';
      if (providerId) {
        void providers.getUsageLimits(providerId, { force: true });
      }
    }
  });

  const submission = new MessageSubmission({ runs, sessions, hooks, access });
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

/** Explicit late-bound bridge between agent callbacks and the RunCoordinator constructed after it. */
export function createRunBridge() {
  let target: Runs['runs'] | undefined;
  const requireRuns = (): Runs['runs'] => {
    if (!target) {
      throw new Error('RunCoordinator is not bound yet.');
    }

    return target;
  };

  return {
    bind(runs: Runs): void {
      target = runs.runs;
    },
    startRun: (id: string, text: string) => requireRuns().start(id, text),
    stopRun: (id: string) => requireRuns().stop(id),
    canWake: (id: string) => requireRuns().canWake(id)
  };
}
