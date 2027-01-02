// One user's agent in their container: the same parts as on a server (`boot/`), over the data client and the gateway, with no database,
// no cipher, no provider sign-in and no control-plane service.
import { mkdirSync } from 'node:fs';
import { createBuiltinProviders, ProviderRegistry } from '../../agent/providers/registry';
import type { ModelProvider } from '../../agent/providers/types';
import { DatabaseSaver } from '../../agent/checkpoints/checkpointer';
import { NetworkApprovals } from '../../agent/network-approvals';
import { connectSessions, createRunBridge, createRuns, type Runs } from '../../boot/coordinator';
import { createAgent } from '../../boot/agent-core';
import type { MainFeature } from '../../contrib-host/types';
import type { ContainerClientBridge } from './client-bridge';
import { FileSearch } from '../../file-search';
import { JobManager } from '../../jobs';
import type { AppPaths } from '../../paths';
import { broadcast } from '../../push';
import { SandboxManager } from '../../sandbox';
import { SearchService } from '../../search';
import { SEQ_PER_EPOCH } from '../../cluster';
import { SessionStore } from '../../sessions';
import { Shutdown } from '../../shutdown';
import { ThreadStore } from '../../threads';
import { toolSetup } from '../../tool-setup';
import { TranscriptStore } from '../../transcript-store';
import { createLocalWorkspace } from '../../workspace/local';
import { WorkspaceFiles } from '../../workspace-files';
import type { ContainerSetup, NewConnector } from '../protocol';
import { openGitAccess } from './git-access';
import { createContainerModels, openChatLends } from './models';
import { openExtensions } from './extensions';
import { KeptDocuments } from './kept-documents';
import { Outbox } from './outbox';
import { createOutputs, hasUnkeptFiles } from './outputs';
import { openStores } from './stores';
import type { ChatNoticeFeed, ContainerClients } from './data';
import { providerTransport } from './gateway';
import type { ControlSession } from './session';
import { ContainerSettings } from './settings';
import { ThreadService } from '../../thread-service';

export interface HostOptions {
  session: ControlSession;
  clients: ContainerClients;
  notices: ChatNoticeFeed;
  paths: AppPaths;
  /** Where the user's projects and chats have their files. */
  workspaceRoot: string;
  mainFeatures: readonly MainFeature[];
  /** The folder of the skills shipped with the app. */
  builtinSkillsDir: string;
  /** Providers beside the built-in ones and the features'. */
  providers?: ModelProvider[];
  /** Reverse RPC bridge to the user's connected Desktop client(s). */
  clientBridge?: ContainerClientBridge;
}

/** The settings, providers and chats, as this user has them. */
async function openModels({ session, clients, notices, paths, mainFeatures, providers: more = [] }: HostOptions, setup: ContainerSetup, cleanup: Shutdown) {
  const contributed = mainFeatures.flatMap((feature) => feature.providers?.() ?? []);
  const providerList = [...createBuiltinProviders(), ...contributed, ...createContainerModels(setup.providers, session.lends), ...more];
  const settings = ContainerSettings.open(paths.config, setup, () => providerList);
  const providers = new ProviderRegistry(settings, { providers: providerList, transport: providerTransport(session) });
  cleanup.add('providers', () => providers.dispose());
  const threads = new ThreadStore(clients.core.threads, notices);
  threads.prime(await clients.core.threads.directory());
  const transcripts = new TranscriptStore(clients.core.transcripts, threads);
  cleanup.add('transcripts', () => transcripts.flushAll());

  return { settings, providers, threads, transcripts };
}

/** Where commands run, and what runs beside them. */
function openServices(paths: AppPaths, cleanup: Shutdown) {
  const sandbox = new SandboxManager({ denyReadPaths: [paths.private], toolSetup: toolSetup(paths.cache, paths.skillsMirror) });
  cleanup.add('sandbox', () => sandbox.dispose());
  const jobs = new JobManager((event) => broadcast('jobs:event', event), sandbox);
  cleanup.add('jobs', () => jobs.killAll());

  return { sandbox, jobs, search: new SearchService(), networkApprovals: new NetworkApprovals() };
}

interface RunsParts {
  options: HostOptions;
  workspace: ReturnType<typeof createLocalWorkspace>;
  models: Parameters<typeof createAgent>[0]['models'];
  services: Parameters<typeof createAgent>[0]['services'];
  stores: Parameters<typeof createAgent>[0]['stores'];
  extensions: Parameters<typeof createAgent>[0]['extensions'];
  sessions: SessionStore;
  cleanup: Shutdown;
  documents: KeptDocuments;
}

/** The agent, its features and the runs on the user's chats. */
async function openRuns({ options, workspace, models, services, stores, extensions, sessions, cleanup, documents }: RunsParts) {
  const { session, clients, paths, mainFeatures } = options;
  const runBridge = createRunBridge();
  const agent = await createAgent({
    ownerId: session.ownerId,
    state: { workspace, checkpointer: new DatabaseSaver(clients.core.checkpoints), publishedOutputs: new Map() },
    mainFeatures,
    paths,
    featureFiles: documents,
    models,
    stores,
    extensions,
    services,
    // The container is the computer: nothing else is started, and what is in it is saved by the keeper.
    computers: { outputs: createOutputs({ artifacts: stores.artifacts, threads: models.threads }) },
    featureData: (featureId, operations) => clients.featureClient(featureId, operations),
    clientBridge: options.clientBridge,
    startRun: runBridge.startRun,
    stopRun: runBridge.stopRun,
    canWake: runBridge.canWake,
    sessionStatus: (id) => sessions.statusOf(id),
    shutdown: cleanup
  });
  connectSessions({ models, stores, extensions, agent, sessions }, cleanup);
  cleanup.add(
    'agent rebuilding',
    documents.changed.on(() => agent.agent.invalidate())
  );
  const runs = createRuns({ paths, models, stores, services, agent, sessions, access: openChatLends(session.lends, models.settings, models.threads) });
  runBridge.bind(runs);
  const { runs: coordinator } = runs;
  cleanup.add('runs', () => coordinator.close(), 10_000);

  return { agent, runs };
}

interface CallParts {
  agent: Awaited<ReturnType<typeof createAgent>>;
  runs: Runs;
  sessions: SessionStore;
  stores: ReturnType<typeof openStores>['stores'];
  models: { settings: ContainerSettings; threads: ThreadStore; transcripts: TranscriptStore };
  services: { jobs: JobManager; networkApprovals: NetworkApprovals };
  extensions: Awaited<ReturnType<typeof openExtensions>>['extensions'];
  core: ContainerClients['core'];
}

/** What the handlers of window calls work with, and the features' handlers started on the same. */
function openCallDeps({ agent, runs, sessions, stores, models, services, extensions, core }: CallParts) {
  const { settings, threads, transcripts } = models;
  const { jobs, networkApprovals } = services;
  const { projects, artifacts, snapshots } = stores;
  const { skills, plugins, mcp } = extensions;
  const { runs: coordinator, submission, commentAsks, tracker } = runs;
  const privileged = agent.features.privileged.start({ artifacts, comments: core.comments, runs: coordinator, sessions, usage: core.usage });
  const files = new WorkspaceFiles({ projects, snapshots, workspace: agent.workspace, openFolder: () => projects.usableFolder(settings.workspace) });
  const fileSearch = new FileSearch({ projects, threads, search: agent.workspace.search, panel: agent.workspace.panel });
  const threadService = new ThreadService({
    threads,
    transcripts,
    sessions,
    agent: agent.agent,
    jobs,
    networkApprovals,
    tracker,
    projects,
    snapshots,
    hooks: [
      ...agent.features.privileged.threadHooks,
      { onDeleted: agent.features.threadDeleted, onFork: ({ from, to }) => agent.features.threadForked(from, to) }
    ]
  });
  const callDeps = {
    threadService,
    sessions,
    runs: coordinator,
    submission,
    commentAsks,
    jobs,
    files,
    fileSearch,
    tracker,
    git: agent.workspace.git,
    artifacts,
    comments: core.comments,
    projects,
    threads,
    mcp,
    skills,
    plugins,
    agent: agent.agent,
    settings
  };

  return { privileged, callDeps };
}

/** What the container changes that the control plane keeps, on its way there. */
function openOutbox(container: ContainerClients['container'], settings: ContainerSettings, mainFeatures: readonly MainFeature[], setup: ContainerSetup) {
  const outbox = new Outbox();
  settings.onSkillSwitched = (id, isEnabled) => outbox.put(`the switch of ${id}`, () => container.setup.setSkillEnabled(id, isEnabled));
  const documents = new KeptDocuments(container, outbox, (name) => mainFeatures.some((feature) => feature.agentDocuments?.(name)));
  documents.apply(setup.documents);
  /** `refresh` takes up a change at once, so that the agent sees what it did. */
  const connectors = (refresh: () => Promise<void>) => ({
    add: (name: string, connector: NewConnector) => container.setup.addConnector(name, connector).then(refresh),
    remove: (name: string) => container.setup.removeConnector(name).then(refresh)
  });

  return { outbox, documents, connectors };
}

function makeFolders(paths: AppPaths, workspaceRoot: string): void {
  for (const dir of [paths.config, paths.history, paths.user, paths.cache, workspaceRoot]) {
    mkdirSync(dir, { recursive: true });
  }
}

export async function openAgentHost(options: HostOptions) {
  const { session, clients, paths, workspaceRoot } = options;
  const { core, container } = clients;
  const ownerId = session.ownerId;
  const cleanup = new Shutdown();
  makeFolders(paths, workspaceRoot);
  let setup: ContainerSetup = await container.setup.read();
  options.clientBridge?.applySnapshot(setup.clientBridge);
  const { settings, providers, threads, transcripts } = await openModels(options, setup, cleanup);

  const { sandbox, jobs, search, networkApprovals } = openServices(options.paths, cleanup);
  // Each new container pod has a higher lease epoch; flooring `seq` by epoch ensures windows never drop its deltas as stale.
  const sessions = new SessionStore(threads, transcripts, undefined, undefined, session.epoch * SEQ_PER_EPOCH);
  const { outbox, documents, connectors } = openOutbox(container, settings, options.mainFeatures, setup);
  const { stores, keeper } = openStores(session, clients, { paths, workspaceRoot, sessions });
  const { projects, snapshots } = stores;
  const {
    archives,
    extensions,
    refresh: refreshExtensions
  } = await openExtensions(session, container, {
    paths,
    builtinSkillsDir: options.builtinSkillsDir,
    settings,
    projects,
    setup: () => setup,
    connectors: connectors(() => refreshSetup()),
    cleanup
  });
  const { mcp } = extensions;
  const workspace = createLocalWorkspace({ sandbox, jobs, search, snapshots });

  const git = openGitAccess(() => setup, networkApprovals, {
    session,
    providers: options.mainFeatures.flatMap((feature) => feature.gitProviders ?? [])
  });
  const { agent, runs } = await openRuns({
    options,
    workspace,
    documents,
    models: { threads, transcripts, settings, providers, sandbox, appData: core },
    services: { jobs, search, networkApprovals, git },
    stores,
    extensions,
    sessions,
    cleanup
  });

  /** Reads the setup again and brings what was made from it up to date. */
  async function refreshSetup(): Promise<void> {
    setup = await container.setup.read();
    options.clientBridge?.applySnapshot(setup.clientBridge);
    settings.apply(setup);
    documents.apply(setup.documents);
    await refreshExtensions();
  }

  const models = { settings, threads, transcripts };
  const { privileged, callDeps } = openCallDeps({ agent, runs, sessions, stores, models, services: { jobs, networkApprovals }, extensions, core });

  return {
    ownerId,
    outbox,
    /** Whether the chat's folder holds files that will not outlive this container. */
    hasUnkeptFiles: async (chatId: string) => hasUnkeptFiles(await projects.rootOf(chatId), workspaceRoot),
    keeper,
    archives,
    settings,
    threads,
    projects,
    sessions,
    jobs,
    mcp,
    bus: stores.bus,
    features: agent.features,
    privilegedIpc: privileged,
    runs,
    callDeps,
    gitHosts: () => setup.gitHosts,
    refreshSetup,
    setup: () => setup,
    close: () => cleanup.run()
  };
}

export type AgentHost = Awaited<ReturnType<typeof openAgentHost>>;
