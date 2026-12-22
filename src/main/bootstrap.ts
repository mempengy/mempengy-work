import { ShownStore } from './shown';
import { serveFrames } from './shown-protocol';
import { AttachmentStore } from './attachments';
import { app, ipcMain, Notification, safeStorage, shell, globalShortcut, nativeImage } from 'electron';
import { getBrowser, mainWindow } from './window';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentService } from './agent/service';
import { ProviderAuthManager, ProviderRegistry, createBuiltinProviders } from './agent/providers';
import { createRejectedRequestFetch } from './agent/providers/rejected-requests';
import { ThreadStore } from './db';
import { UsageStore } from './usage';
import { ArtifactStore } from './artifacts';
import { CommentStore } from './comments';
import { registerIpc } from './ipc';
import { OfficeLive } from './office-live';
import { RunCoordinator } from './runs';
import { ThreadService } from './thread-service';
import { ChangeTracker } from './change-tracker';
import { SnapshotStore } from './snapshots';
import { Settings } from './settings';
import { SqliteSaver } from './agent/checkpointer';
import { McpManager } from './agent/mcp';
import { SkillStore } from './skills';
import { SkillMirror } from './skill-mirror';
import { toolSetup } from './tool-setup';
import { PluginManager } from './plugins';
import { MemoryStore } from './memory';
import { applyPendingClear } from './stored-data';
import { workerBrief } from './workers/tools';
import { WorkerStore } from './workers/store';
import { composeHooks } from './run-hooks';
import { createHuddle } from './huddle/feature';
import { coreTools } from './core-tools';
import { createFeatureHost } from './contrib-host/host';
import { mainFeatures } from '../../contrib/main';
import { CONTRIB_EVENT } from '../shared/contrib';
import { modelInfo, profileFor } from './agent/profiles';
import { cuaDriver } from './computer/driver';
import { ControlLock } from './computer/guard';
import { computerTools } from './computer/tools';
import { ComputerOverlay } from './computer/overlay';
import { LspService } from './lsp/service';
import { CodeGraphService } from './codegraph/service';
import { SearchService } from './search';
import { JobManager } from './jobs';
import { ProjectStore } from './projects';
import type { AppPaths } from './paths';
import { SandboxManager, scrubbedEnv } from './sandbox';
import { broadcast, push } from './push';
import { SessionStore } from './sessions';
import { copy } from '../themes/active';
import { parseModelRef } from '../shared/model-ref';
import { ProviderConnections } from './provider-connections';
import { DataTransfer } from './transfer/service';
import { WorkspaceFiles } from './workspace-files';

let jobs: JobManager | undefined;
let sandboxMgr: SandboxManager | undefined;
let lspSvc: LspService | undefined;
let codegraphSvc: CodeGraphService | undefined;
let providerAuthMgr: ProviderAuthManager | undefined;
let threads: ThreadStore | undefined;
let mcpManager: McpManager | undefined;
let pluginManager: PluginManager | undefined;
let featureHost: ReturnType<typeof createFeatureHost> | undefined;

const CHORE_DELAY_MS = 1500;
const MODEL_REFRESH_MS = 60 * 60 * 1000;
const STOP_COMPUTER = 'Control+Alt+Command+Escape';

/** Everything the app is made of, built after the window is already loading. Handlers are registered last; until then the preload holds requests back. */
export async function boot(paths: AppPaths): Promise<void> {
  applyPendingClear(paths);
  const cipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s: string) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (b: string) => safeStorage.decryptString(Buffer.from(b, 'base64'))
  };
  // Commands may read `shared` (their workspace, the skills copy) and nothing under `private`.
  const sandbox = new SandboxManager({ denyReadPaths: [paths.private], toolSetup: toolSetup(paths.cache, paths.skillsMirror) });
  sandboxMgr = sandbox;
  const builtinProviders = [...createBuiltinProviders(), ...mainFeatures.flatMap((f) => f.providers?.() ?? [])];
  const contributedProfiles = mainFeatures.flatMap((f) => f.profiles ?? []);
  const settings = new Settings(
    paths.config,
    cipher,
    () => ({ available: sandbox.isAvailable(), label: sandbox.availableLabel() }),
    () => builtinProviders.map((p) => p.meta)
  );
  let usage: UsageStore | undefined;
  const providers = new ProviderRegistry(settings, {
    providers: builtinProviders,
    fetch: createRejectedRequestFetch(join(paths.history, 'rejected-requests')),
    callbacksFor: (provider, model) => (usage ? [usage.recorder(provider, model)] : [])
  });
  const providerAuth = (providerAuthMgr = new ProviderAuthManager(settings, providers, { openExternal: (url) => void shell.openExternal(url) }));
  providers.onUsage((usage) => broadcast('providers:usage', usage));
  providerAuth.onStateChange((state) => broadcast('providers:authState', state));
  threads = new ThreadStore(paths.db);
  const usageStore = (usage = new UsageStore(threads.db));
  const artifacts = new ArtifactStore(threads.db);
  const comments = new CommentStore(threads.db);
  const projects = new ProjectStore(threads.db, paths.workspaces, [paths.root, paths.cache]);
  const workers = new WorkerStore(threads.db, paths.workspaces);
  const huddle = createHuddle({ threads, settings });
  projects.worktreeOf = (id) => workers.pathOf(id);
  const attachments = new AttachmentStore(join(paths.history, 'attachments'));
  const shown = new ShownStore(join(paths.history, 'shown'));
  serveFrames(shown);
  const plugins = new PluginManager(join(paths.user, 'plugins'));
  pluginManager = plugins;
  const skills = new SkillStore(
    join(paths.user, 'skills'),
    () => settings.workspace,
    () => settings.disabledSkills,
    (ids) => settings.setDisabledSkills(ids),
    () => ({ items: plugins.skillItems(), enabled: (f) => plugins.isEnabled(f) })
  );
  const skillMirror = new SkillMirror(paths.skillsMirror, { user: skills.userDir, plugins: plugins.installedRoot });
  /** The enabled skills for work in a folder, with the shell's copy brought up to date first. A failed copy must not stop a run. */
  const skillSources = (workspace: string | null) => {
    const sources = skills.sources(workspace);
    try {
      skillMirror.sync(sources);
    } catch (e) {
      console.warn('[skills] Could not update the copy the shell reads:', e);
    }

    return sources;
  };

  for (const store of [skills, plugins]) {
    store.changed.on(() => void skillSources(null));
  }

  const memory = new MemoryStore(join(paths.user, 'memory.json'));
  const jobMgr = new JobManager((e) => {
    const win = mainWindow();
    push(win?.webContents, 'jobs:event', e);
    // A job that ends while the user is elsewhere is worth a nudge.
    if (e.type === 'changed' && win && !win.isFocused() && Notification.isSupported()) {
      new Notification({
        title:
          e.job.status === 'exited'
            ? copy.system.notifications.jobFinished
            : e.job.status === 'killed'
              ? copy.system.notifications.jobStopped
              : copy.system.notifications.jobFailed,
        body: e.job.name
      }).show();
    }
  }, sandbox);
  const mcp = new McpManager(join(paths.config, 'mcp.json'), { cipher, open: (url) => void shell.openExternal(url), extra: () => plugins.connectors() });
  mcpManager = mcp;
  plugins.changed.on(() => void mcp.reload()); // a plugin brings connectors
  jobs = jobMgr;
  /** A worker is a code chat of its own, working in its worktree. It is started on its task straight away. */
  const startWorker = (parent: string, name: string, wt: { branch: string; path: string; baseCommit: string; deps: boolean }, task: string): string => {
    const p = threads!.get(parent);
    if (!p) {
      throw new Error(copy.system.notifications.workerParentGone);
    }

    const child = threads!.create(
      null,
      settings.activeModel,
      copy.system.notifications.workerTitle(name),
      p.projectId,
      parent,
      p.workspaceId,
      'code',
      p.permission ?? settings.permissionMode
    );
    workers.register({ threadId: child.id, parentThreadId: parent, name, branch: wt.branch, path: wt.path, baseCommit: wt.baseCommit });
    runs.start(child.id, workerBrief(name, wt.branch, task, wt.deps));

    return child.id;
  };

  const rootOfThread = (t: string) => {
    try {
      return projects.rootOf(t);
    } catch {
      return null;
    }
  };

  const searchService = new SearchService();
  // Language servers run in the same sandbox as shell commands, with no network.
  const lspService = (lspSvc = new LspService({
    spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false })
  }));
  const codegraph = (codegraphSvc = new CodeGraphService());
  const officeLive = new OfficeLive((r) => push(mainWindow()?.webContents, 'office:live', r));
  // Computer use: macOS only, and off until switched on in Settings.
  let stopComputer = () => {};
  const computerDriver = process.platform === 'darwin' ? cuaDriver() : null;
  const overlay = new ComputerOverlay(
    () => stopComputer(),
    () => settings.profile.personaName,
    computerDriver ? () => computerDriver.windows() : undefined
  );
  const computerLock = new ControlLock((holder) => {
    // While a chat holds the computer, the pill's button and one shortcut stop it from whatever app is in front.
    stopComputer = holder ? () => runs.stop(holder) : () => {};
    if (!holder) {
      overlay.hide();

      return globalShortcut.unregister(STOP_COMPUTER);
    }

    if (!globalShortcut.register(STOP_COMPUTER, () => runs.stop(holder))) {
      console.warn(`[computer] The stop shortcut ${STOP_COMPUTER} is taken by another app.`);
    }
  });
  const computer = computerDriver
    ? computerTools({
        driver: computerDriver,
        lock: computerLock,
        isWorker: (id) => workers.isWorker(id),
        ownPid: process.pid,
        enabled: () => settings.computerUse,
        show: (step) => overlay.show(step),
        thumbnail: (base64) => {
          const image = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));

          return image.isEmpty()
            ? undefined
            : `data:image/jpeg;base64,${image
                .resize({ width: Math.min(360, image.getSize().width) })
                .toJPEG(70)
                .toString('base64')}`;
        }
      })
    : [];
  artifacts.people = huddle.people;
  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features = (featureHost = createFeatureHost(mainFeatures, {
    settingsDir: join(paths.config, 'contrib'),
    dataDir: join(paths.history, 'contrib'),
    chat: (id) => threads?.get(id) ?? undefined,
    resourceIdOf: (id) => threads?.resourceThreadId(id) ?? id,
    rootOf: rootOfThread,
    invalidateAgents: () => agent.invalidate(),
    send: (event) => broadcast(CONTRIB_EVENT, event)
  }));
  const appTools = coreTools({
    settings,
    threads,
    sandbox,
    artifacts,
    comments,
    officeLive,
    shown,
    memory,
    workers,
    huddle,
    computer,
    search: searchService,
    lsp: lspService,
    codegraph,
    jobs: jobMgr,
    rootOf: rootOfThread,
    // The run coordinator is made after the agent service; a tool only calls these during a run.
    stopRun: (id) => runs.stop(id),
    startWorker
  });
  const agent: AgentService = new AgentService({
    callRefused: huddle.callRefused,
    resolveModel: (id, variant) => providers.resolveModel(id, variant) as any,
    helperModels: () => settings.public().helperModels,
    tools: () => [...appTools(), ...features.tools()],
    profileFor: (model, window) => profileFor(modelInfo(model, window), contributedProfiles),
    checkpointer: new SqliteSaver(threads.db),
    spillDir: join(paths.history, 'spill'),
    contextOverrides: () => settings.contextLimits,
    contextLimit: (m) => providers.contextLimit(m),
    externalTools: () => mcp.tools(),
    personal: {
      instructions: () => settings.instructions,
      profile: () => settings.profile,
      memory: () => memory.block(),
      skillSources,
      userSkillsDir: skills.userDir,
      pluginsDir: plugins.installedRoot
    },
    variantOf: (m) => settings.variantOf(m),
    seesImages: (m) => providers.seesImages(m),
    takesImagesInToolResults: (m) => providers.takesImagesInToolResults(m),
    allowedCommands: (id) => projects.allowedCommandsOf(id),
    isPlanning: (id) => !!threads?.get(id)?.plan,
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: () => settings.sandbox }
  });

  const sessions = new SessionStore(threads);
  sessions.recover(); // runs cut short by the last quit end as stopped before any window looks
  // Every change to a document or file tells the window, so an open editor shows what an agent (or a huddle member) wrote.
  artifacts.onChange = (t, artifactId, version, actor) => sessions.emit(t, { type: 'artifact_changed', artifactId, version, actor });
  // What an agent is built from changes only when one of these says so (the rest is part of its cache key).
  for (const store of [settings, mcp, plugins, skills]) {
    store.changed.on(() => agent.invalidate());
  }

  const tracker = new ChangeTracker();
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));
  const runs = new RunCoordinator({
    settings,
    threads,
    sessions,
    agent,
    attachments,
    jobs: jobMgr,
    projects,
    tracker,
    snapshots,
    workers,
    hooks: composeHooks([huddle.hooks, ...features.hooks]),
    // A worker's run ended: save its work as a commit on its branch, and let the user know if they are elsewhere.
    onTurnEnd: (id, outcome, text) => {
      computerLock.release(id);
      huddle.turnEnded(id, text);
      const model = threads?.get(id)?.model || settings.activeModel;
      const providerId = model ? parseModelRef(model).provider : '';
      if (providerId) {
        void providers.getUsageLimits(providerId, { force: true });
      }

      void workers.finish(id, outcome, text).then((w) => {
        const win = mainWindow();
        if (w && win && !win.isFocused() && Notification.isSupported()) {
          new Notification({ title: copy.system.notifications.worker(outcome === 'done' ? 'finished' : outcome), body: w.name }).show();
        }
      });
    }
  });
  const huddleIpc = huddle.start({ artifacts, comments, runs, sessions, usage: usageStore });
  const threadService = new ThreadService({
    threads,
    sessions,
    agent,
    jobs: jobMgr,
    tracker,
    projects,
    snapshots,
    artifacts,
    comments,
    ...huddle.threadDeps,
    closeBrowserTabs: (id) => getBrowser()?.closeThread(id),
    pruneShown: () =>
      shown.prune(
        (id) => !!threads?.get(id),
        (id) => !!threads?.mentions(id)
      ),
    workerChats: (id) => workers.list(id).map((w) => w.threadId),
    onDelete: async (id) => {
      const w = workers.get(id);
      if (w && w.status !== 'merged' && w.status !== 'discarded') {
        await workers.remove(rootOfThread(w.parentThreadId) ?? '', w, 'discarded');
      }
    },
    onDeleted: features.threadDeleted,
    onForked: features.threadForked
  });
  // Work logs of huddle experts whose conversation was deleted before their chats were deleted with it.
  void (async () => {
    for (const id of threads.orphanedMemberChats()) {
      await threadService.delete(id).catch(() => undefined);
    }
  })();

  const connections = new ProviderConnections(settings, providers, providerAuth);
  const files = new WorkspaceFiles({ projects, snapshots, openFolder: () => settings.workspace });
  const transfer = new DataTransfer({ threads, artifacts, memory, paths, appVersion: app.getVersion(), onProgress: (p) => broadcast('data:progress', p) });
  registerIpc(
    {
      settings,
      connections,
      files,
      transfer,
      providers,
      providerAuth,
      usage: usageStore,
      threads,
      artifacts,
      officeLive,
      comments,
      attachments,
      agent,
      mcp,
      skills,
      plugins,
      memory,
      jobs: jobMgr,
      projects,
      sessions,
      runs,
      threadService,
      workers,
      tracker,
      getBrowser
    },
    huddleIpc
  );
  features.registerIpc((channel, listener) => ipcMain.handle(channel, listener));
  // Chores nothing waits for run once the window has had time to paint, so they never delay it.
  setTimeout(() => {
    usageStore.prune();
    skillSources(null); // brings the shell's copy of the skills up to date before the first run needs it
    // Re-ask the connected providers what they offer, at most once an hour; an unreachable one keeps its stored list.
    const stamp = join(paths.config, 'models-refreshed-at');
    const last = existsSync(stamp) ? statSync(stamp).mtimeMs : 0;
    if (Date.now() - last > MODEL_REFRESH_MS) {
      void providers.refreshStoredModels().then(
        () => writeFileSync(stamp, ''),
        () => undefined
      );
    }
  }, CHORE_DELAY_MS);
}

app.on('before-quit', () => {
  providerAuthMgr?.cancel();
  globalShortcut.unregisterAll();
  jobs?.killAll();
  lspSvc?.dispose();
  codegraphSvc?.dispose();
  void sandboxMgr?.dispose();
  featureHost?.dispose();
  threads?.close();
  void mcpManager?.close();
  pluginManager?.dispose();
});
