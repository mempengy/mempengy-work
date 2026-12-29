// One user's agent in their container: the same parts as on a server (`boot/`), over the data client and the gateway, with no database,
// no cipher, no provider sign-in and no control-plane service.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createBuiltinProviders, ProviderRegistry, type ModelProvider } from '../../agent/providers';
import { DatabaseSaver } from '../../agent/checkpointer';
import { McpManager, type McpServerConfig } from '../../agent/mcp';
import { NetworkApprovals } from '../../agent/network-approvals';
import { AnchorFollower } from '../../anchor-follow';
import { ArtifactStore } from '../../artifacts';
import { AttachmentStore } from '../../attachments';
import { connectSessions, createRuns, type Runs } from '../../boot/coordinator';
import { createAgent } from '../../boot/agent-core';
import type { MainFeature } from '../../contrib-host/types';
import { EventBus } from '../../event-bus';
import { FileSearch } from '../../file-search';
import { JobManager } from '../../jobs';
import type { AppPaths } from '../../paths';
import { PluginManager } from '../../plugins';
import { broadcast } from '../../push';
import { SandboxManager } from '../../sandbox';
import { SearchService } from '../../search';
import { SessionStore } from '../../sessions';
import { Shutdown } from '../../shutdown';
import { SkillMirror } from '../../skill-mirror';
import { SkillStore } from '../../skills';
import { SnapshotStore } from '../../snapshots';
import { MemoryBlobStore } from '../../storage/providers/blob/memory';
import { ThreadStore } from '../../threads';
import { toolSetup } from '../../tool-setup';
import { TranscriptStore } from '../../transcript-store';
import { createLocalWorkspace } from '../../workspace/local';
import { WorkspaceFiles } from '../../workspace-files';
import { CONTAINER_PATHS, gatewayUrl, type ContainerConnector, type ContainerSetup } from '../protocol';
import { ArchiveSync } from './archives';
import type { ChatNoticeFeed, ContainerClients } from './data';
import { providerTransport } from './gateway';
import { ContainerProjects, type ProjectProgress } from './projects';
import { SavedWorkKeeper } from './saved-work';
import type { ControlSession } from './session';
import { ContainerSettings, PLACEHOLDERS } from './settings';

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
}

/** The connectors as `mcp.json` would hold them: those reached over HTTP go through the gateway, those that run a command run here. */
export function connectorServers(session: ControlSession, connectors: ContainerConnector[]): Record<string, McpServerConfig> {
  return Object.fromEntries(
    connectors
      .filter((connector) => connector.isEnabled)
      .map((connector): [string, McpServerConfig] => [
        connector.name,
        connector.kind === 'command'
          ? { command: connector.command, args: connector.args, env: connector.env }
          : { url: gatewayUrl(session.serverUrl, 'connector', connector.id, connector.url), headers: { authorization: session.authorization } }
      ])
  );
}

export async function openAgentHost(options: HostOptions) {
  const { session, clients, paths, workspaceRoot, mainFeatures } = options;
  const { core, container } = clients;
  const ownerId = session.ownerId;
  const cleanup = new Shutdown();
  for (const dir of [paths.config, paths.history, paths.user, paths.cache, workspaceRoot]) {
    mkdirSync(dir, { recursive: true });
  }

  let setup: ContainerSetup = await container.setup.read();
  const providerList = [...createBuiltinProviders(), ...mainFeatures.flatMap((feature) => feature.providers?.() ?? []), ...(options.providers ?? [])];
  const settings = ContainerSettings.open(paths.config, setup, () => providerList);
  const providers = new ProviderRegistry(settings, { providers: providerList, transport: providerTransport(session) });
  cleanup.add('providers', () => providers.dispose());

  const threads = new ThreadStore(core.threads, options.notices);
  threads.prime(await core.threads.directory());
  const transcripts = new TranscriptStore(core.transcripts, threads);
  cleanup.add('transcripts', () => transcripts.flushAll());

  const sandbox = new SandboxManager({ denyReadPaths: [paths.private], toolSetup: toolSetup(paths.cache, paths.skillsMirror) });
  cleanup.add('sandbox', () => sandbox.dispose());
  const jobs = new JobManager((event) => broadcast('jobs:event', event), sandbox);
  cleanup.add('jobs', () => jobs.killAll());
  const search = new SearchService();
  const networkApprovals = new NetworkApprovals();
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));

  const sessions = new SessionStore(threads, transcripts);
  const progressOf = (chatId: string, phase: 'starting' | 'ready' | 'failed', detail?: string) =>
    sessions.emit(chatId, { type: 'workspace_status', phase, ...(detail ? { detail } : {}), at: Date.now() });
  const progress: ProjectProgress = {
    starting: (chatId) => progressOf(chatId, 'starting'),
    ready: (chatId, notes) => progressOf(chatId, 'ready', notes.join('\n')),
    failed: (chatId, message) => progressOf(chatId, 'failed', message)
  };
  const keeper = new SavedWorkKeeper(session, container, join(paths.cache, 'saved-work'));
  const projects = new ContainerProjects(core.projects, workspaceRoot, keeper, progress);

  const artifacts = new ArtifactStore(core.artifacts);
  artifacts.anchors = new AnchorFollower(core.comments, async (threadId, docId) => {
    const moved = await artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const rootBlobs = new MemoryBlobStore();
  const stores = {
    storageUsage: async () => undefined,
    rootBlobs,
    blobs: rootBlobs.scope('blobs'),
    snapshots,
    files: { artifacts: core.artifacts, attachments: core.attachments },
    artifacts,
    comments: core.comments,
    projects,
    bus: new EventBus(),
    attachments: new AttachmentStore(core.attachments),
    frames: { serve: () => undefined },
    rootOfThread: async (threadId: string) => {
      try {
        return await projects.rootOf(threadId);
      } catch {
        return null;
      }
    }
  };

  const plugins = new PluginManager(join(paths.user, 'plugins'));
  cleanup.add('plugins', () => plugins.dispose());
  const skillsDir = join(paths.user, 'skills');
  const archives = new ArchiveSync(session, container, { skills: skillsDir, plugins: join(paths.user, 'plugins') });
  await archives.apply(setup.archives);
  plugins.reload();
  const sharedSkills = new SkillStore(skillsDir, {
    builtinDir: options.builtinSkillsDir,
    getWorkspace: () => null,
    getDisabled: () => [],
    setDisabled: () => undefined,
    plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
  });
  const skills = sharedSkills.forUser({
    getWorkspace: () => settings.workspace,
    isFolderHere: (folder) => projects.isHere(folder),
    getDisabled: () => settings.disabledSkills,
    setDisabled: (ids) => settings.setDisabledSkills(ids)
  });
  const skillMirror = new SkillMirror(paths.skillsMirror, { builtin: options.builtinSkillsDir, user: skillsDir, plugins: plugins.installedRoot });
  const skillSources = async (folder: string | null) => {
    const sources = skills.sources(folder);
    try {
      await skillMirror.sync(sources);
    } catch (error) {
      console.warn('[skills] Could not update the copy the shell reads:', error);
    }

    return sources;
  };
  const mcp = new McpManager(join(paths.config, 'mcp.json'), {
    cipher: PLACEHOLDERS,
    open: () => undefined,
    servers: () => connectorServers(session, setup.connectors),
    extra: () => plugins.connectors(),
    canRunCommands: true
  });
  cleanup.add('connectors', () => mcp.close());
  cleanup.add(
    'plugin connectors',
    plugins.changed.on(() => void mcp.reload())
  );

  const workspace = createLocalWorkspace({ sandbox, jobs, search, snapshots });
  const models = { threads, transcripts, settings, providers, sandbox, appData: core };
  const services = { jobs, search, networkApprovals, git: { access: () => undefined } };
  const extensions = { skills, plugins, mcp, skillSources };

  // oxlint-disable-next-line prefer-const -- referenced by agent callbacks before assignment
  let runs: Runs | undefined;
  const agent = await createAgent({
    ownerId,
    state: { workspace, checkpointer: new DatabaseSaver(core.checkpoints), publishedOutputs: new Map() },
    mainFeatures,
    paths,
    models,
    stores,
    extensions,
    services,
    // The container is the computer: nothing else is started, and what is in it is saved by the keeper.
    computers: { wire: () => undefined, unsavedWork: () => undefined, outputs: () => undefined },
    featureData: (featureId, operations) => clients.featureClient(featureId, operations),
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id),
    canWake: (id) => runs!.runs.canWake(id),
    sessionStatus: (id) => sessions.statusOf(id),
    shutdown: cleanup
  });
  connectSessions({ models, stores, extensions, agent, sessions }, cleanup);
  runs = createRuns({ paths, models, stores, services, agent, sessions });
  const { runs: coordinator } = runs;
  cleanup.add('runs', () => coordinator.close(), 10_000);

  const privileged = agent.features.privileged.start({ artifacts, comments: core.comments, runs: coordinator, sessions, usage: core.usage });
  const files = new WorkspaceFiles({ projects, snapshots, workspace: agent.workspace, openFolder: () => projects.usableFolder(settings.workspace) });
  const fileSearch = new FileSearch({ projects, threads, search: workspace.search, panel: workspace.panel });

  return {
    ownerId,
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
    callDeps: {
      sessions,
      runs: coordinator,
      submission: runs.submission,
      commentAsks: runs.commentAsks,
      jobs,
      files,
      fileSearch,
      tracker: runs.tracker,
      git: agent.workspace.git,
      artifacts,
      comments: core.comments,
      projects,
      threads,
      mcp,
      skills,
      plugins
    },
    gitHosts: () => setup.gitHosts,
    /** Reads the setup again and brings what was made from it up to date. */
    async refreshSetup(): Promise<void> {
      setup = await container.setup.read();
      settings.apply(setup);
      await archives.apply(setup.archives);
      plugins.reload();
      sharedSkills.changed.emit();
      await mcp.reload();
    },
    setup: () => setup,
    close: () => cleanup.run()
  };
}

export type AgentHost = Awaited<ReturnType<typeof openAgentHost>>;
