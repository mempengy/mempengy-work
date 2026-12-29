// What one user's container is made of, for every app that has one (docs/user-scopes.md).
import type { WebFrameMain } from 'electron';
import type { ChatAccess } from '../chat-access';
import type { FrameServer } from '../frame-scheme';
import type { AppPaths } from '../paths';
import type { ProjectStore } from '../projects';
import type { MainFeature } from '../contrib-host/types';
import type { RemoteAnswer } from '../ipc/remote-calls';
import { LOCAL_OWNER_ID, runAsOwner } from '../ownership';
import type { OperatorPlugins } from '../plugins';
import type { RemoteManager } from '../remote/manager';
import type { SessionStore } from '../sessions';
import type { Settings } from '../settings';
import { Shutdown } from '../shutdown';
import { createAgent, type AgentPlatform, type AgentState } from './agent';
import { createUserExtensions, followUserChanges, type ProcessExtensions } from './extensions';
import type { HandlerParts } from './handlers';
import { createUserModels, type ProcessModels } from './models';
import { connectSessions, createRuns, type Runs } from './runs';
import type { Services } from './services';
import { createUserStores, type ProcessStores } from './stores';
import { CLOSE_USERS_TIMEOUT_MS, type UserContainer } from './user-containers';
import type { OpenUserFiles } from './user-files';

/** What the process makes once. Nothing in it is one user's, except behind an owner or a chat whose owner is checked. */
export interface ProcessScope {
  paths: AppPaths;
  mainFeatures: readonly MainFeature[];
  models: ProcessModels;
  stores: ProcessStores;
  extensions: ProcessExtensions;
  services: Services;
  sessions: SessionStore;
  agentState: AgentState;
  openFiles: OpenUserFiles;
  /** What the operator of a server installed for everyone. */
  operatorPlugins?: () => OperatorPlugins | undefined;
}

export interface UserOptions {
  projects: ProjectStore;
  /** Puts in the user's settings what the app gives everyone, before anything is made from them. */
  prepareSettings?: (settings: Settings) => Promise<void>;
  /** Where this user's features answer for the pages they serve. */
  frames: FrameServer;
  agentPlatform: AgentPlatform;
  access?: ChatAccess;
  hasLocalCompute?: boolean;
  remote?: RemoteManager;
  appVersion?: string;
  captureMainFrame?: () => WebFrameMain | undefined;
}

/** One user's services, with their process parts. */
export interface UserScope {
  ownerId: string;
  parts: HandlerParts;
  isBusy(): boolean;
  close(): Promise<void>;
}

/** How long closing waits for turns to be recorded. It leaves time for the rest of the closing. */
const CLOSE_RUNS_TIMEOUT_MS = CLOSE_USERS_TIMEOUT_MS / 2;

/** Whether closing the user's container now would cut something off. */
function isUserBusy(processScope: ProcessScope, ownerId: string, { models, agent, runs }: HandlerParts): boolean {
  const { threads } = processScope.models;
  const hasWork = (chatId: string) => {
    const status = processScope.sessions.statusOf(chatId);

    return status === 'running' || status === 'approval' || processScope.services.jobs.list(chatId).some((job) => job.status === 'running');
  };

  return (
    runs.runs.hasPendingWork() ||
    threads.cachedIds().some((chatId) => threads.ownerOf(chatId) === ownerId && hasWork(chatId)) ||
    models.providers.isBusy() ||
    models.providerAuth.isBusy() ||
    agent.features.isBusy()
  );
}

async function buildUserScope(processScope: ProcessScope, ownerId: string, options: UserOptions, cleanup: Shutdown): Promise<UserScope> {
  const { paths, mainFeatures, services, sessions, agentState } = processScope;
  const files = await processScope.openFiles(ownerId);
  // Added first, so that it runs last: what is written while closing is kept too.
  cleanup.add('saving files', () => files.settled());
  const userModels = createUserModels(paths, processScope.models, { ownerId, files, mainFeatures, cleanup });
  const models = { ...processScope.models, ...userModels };
  await options.prepareSettings?.(models.settings);
  const stores = { ...processScope.stores, ...createUserStores(processScope.stores, models, options) };
  const extensions = {
    ...processScope.extensions,
    ...createUserExtensions(paths, processScope.extensions, models, {
      ownerId,
      files,
      projects: options.projects,
      operatorPlugins: ownerId === LOCAL_OWNER_ID ? undefined : processScope.operatorPlugins,
      cleanup
    })
  };

  // oxlint-disable-next-line prefer-const -- referenced by agent callbacks before assignment
  let runs: Runs | undefined;
  const agent = await createAgent({
    ownerId,
    state: agentState,
    mainFeatures,
    paths,
    models,
    stores,
    extensions,
    services,
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id),
    canWake: (id) => runs!.runs.canWake(id),
    sessionStatus: (id) => sessions.statusOf(id),
    shutdown: cleanup,
    hasLocalCompute: options.hasLocalCompute,
    platform: options.agentPlatform
  });

  connectSessions({ models, stores, extensions, agent, sessions }, cleanup);
  runs = createRuns({ paths, models, stores, services, agent, sessions, access: options.access });
  // Added last, so that it runs first: a turn is recorded while everything it is recorded with is still there.
  const { runs: coordinator } = runs;
  cleanup.add('runs', () => coordinator.close(), CLOSE_RUNS_TIMEOUT_MS);
  const { remote, appVersion, captureMainFrame } = options;
  const parts: HandlerParts = { remote, appVersion, captureMainFrame, paths, models, stores, extensions, services, agent, sessions, runs };
  followUserChanges(extensions, models.settings, cleanup);

  return {
    ownerId,
    parts,
    isBusy: () => isUserBusy(processScope, ownerId, parts),
    close: () => cleanup.run()
  };
}

/** Makes one user's services. Call it as that user, so that everything started here stays theirs. */
export async function openUserScope(processScope: ProcessScope, ownerId: string, options: UserOptions): Promise<UserScope> {
  const cleanup = new Shutdown();
  try {
    return await buildUserScope(processScope, ownerId, options, cleanup);
  } catch (error) {
    await cleanup.run();
    throw error;
  }
}

export interface AppUserContainer extends UserContainer {
  readonly scope: UserScope;
  /** What another server asks of this user. */
  answerRemote(method: string, args: unknown[]): Promise<unknown>;
}

export function createUserContainer(scope: UserScope, handlers: UserContainer['handlers'], remoteAnswers: readonly RemoteAnswer[] = []): AppUserContainer {
  const { files } = scope.parts.extensions;

  return {
    ownerId: scope.ownerId,
    run: (work) => runAsOwner(scope.ownerId, work),
    // A call is answered once what it changed is kept, so that the next one finds it on whichever server it reaches.
    handlers: files.isInDatabase
      ? Object.fromEntries(
          Object.entries(handlers).map(([channel, handle]) => [
            channel,
            (senderId: string, ...args: unknown[]) => files.keepDuring(() => handle(senderId, ...args))
          ])
        )
      : handlers,
    scope,
    isBusy: () => scope.isBusy(),
    close: () => scope.close(),
    answerRemote: async (method, args) => {
      const answer = remoteAnswers.find((candidate) => candidate.accepts(method));
      if (!answer) {
        throw new Error(`Unknown call: ${method}`);
      }

      return answer.handle(method, args);
    }
  };
}
