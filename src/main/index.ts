import * as dev from './dev'
import { askTools } from './agent/ask-tools'
import { showTools } from './agent/show-tools'
import { ShownStore } from './shown'
import { registerFrameScheme, serveFrames } from './shown-protocol'
import { toolGroupTools } from './agent/tool-groups'
import { AttachmentStore } from './attachments'
import { app, BrowserWindow, Notification, safeStorage, screen, shell, globalShortcut, nativeImage } from 'electron'
import { join } from 'node:path'
import { AgentService } from './agent/service'
import { ProviderAuthManager, ProviderRegistry, createBuiltinProviders } from './agent/providers'
import { createRejectedRequestFetch } from './agent/providers/rejected-requests'
import { BrowserManager } from './browser/manager'
import { browserTools } from './browser/tools'
import { ThreadStore } from './db'
import { UsageStore } from './usage'
import { ArtifactStore } from './artifacts'
import { CommentStore } from './comments'
import { artifactTools } from './agent/artifact-tools'
import { officeTools } from './agent/office-tools'
import { registerIpc } from './ipc'
import { OfficeLive } from './office-live'
import { RunCoordinator } from './runs'
import { ThreadService } from './thread-service'
import { ChangeTracker } from './files'
import { SnapshotStore } from './snapshots'
import { Settings } from './settings'
import { SqliteSaver } from './agent/checkpointer'
import { McpManager } from './agent/mcp'
import { SkillStore } from './skills'
import { SkillMirror } from './skill-mirror'
import { toolSetup } from './tool-setup'
import { PluginManager } from './plugins'
import { MemoryStore, memoryTools } from './memory'
import { webTools } from './agent/web-tools'
import { documentTools } from './agent/doc-tools'
import { editTools } from './agent/edit-tools'
import { checkTools } from './agent/check-tools'
import { gitTools, gitWriteTools } from './agent/git-tools'
import { planTools } from './agent/plan-mode'
import { workerBrief, workerTools } from './workers/tools'
import { WorkerStore } from './workers/store'
import { HuddleStore } from './huddle/store'
import { HuddleService } from './huddle/service'
import { huddleRunHooks } from './huddle/run-hooks'
import { ClaimStore } from './claims'
import { ChatHatStore, HatStore, TeamStore, hatLookup } from './huddle/hat-store'
import { huddleTools } from './huddle/tools'
import { memberActor, memberIdOf } from '../shared/actor'
import { cuaDriver } from './computer/driver'
import { ControlLock } from './computer/guard'
import { computerTools } from './computer/tools'
import { ComputerOverlay, isOverlay } from './computer/overlay'
import { searchTools } from './agent/search-tools'
import { lspTools } from './agent/lsp-tools'
import { instructionTools } from './agent/instruction-tools'
import { LspService } from './lsp/service'
import { SearchService } from './search'
import { JobManager } from './jobs'
import { migrateLegacyWorkspaces, ProjectStore } from './projects'
import { jobTools } from './agent/job-tools'
import { shellTools } from './agent/shell-tools'
import { SandboxManager, scrubbedEnv } from './sandbox'
import { SessionStore } from './sessions'

// Keep the data folder from before the rename ("pengy") so existing chats and keys stay put.
// PENGY_USER_DATA points a test run at a scratch folder, so it never touches real chats.
const userData = process.env['PENGY_USER_DATA'] || join(app.getPath('appData'), 'pengy')
app.setName('Mempengy Work')
app.setPath('userData', userData)

let browser: BrowserManager | undefined
let jobs: JobManager | undefined
let sandboxMgr: SandboxManager | undefined
let lspSvc: LspService | undefined
let providerAuthMgr: ProviderAuthManager | undefined
let threads: ThreadStore | undefined
let mcpManager: McpManager | undefined
let pluginManager: PluginManager | undefined

const STOP_COMPUTER = 'Control+Alt+Command+Escape'

/** The app's window. The computer overlay's windows are not it. */
const mainWindow = () => BrowserWindow.getAllWindows().find((w) => !isOverlay(w))

function createWindow(): void {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    minWidth: 420,
    minHeight: 600,
    show: false,
    title: 'Mempengy Work',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  browser?.destroy()
  browser = new BrowserManager(win, (e) => !win.webContents.isDestroyed() && win.webContents.send('browser:event', e))
  dev.attachToWindow(win)
  win.on('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

registerFrameScheme()

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.setIcon(join(import.meta.dirname, '../../resources/icon.png'))
  if (await dev.runStandalone()) return
  dev.isolateUserData()
  const dir = app.getPath('userData')
  // Keep agent-writable workspaces in a sibling directory outside userData so denyReadPaths: [dir] never blocks a chat's own cwd.
  const workspaceRoot = `${dir}-workspaces`
  migrateLegacyWorkspaces(dir, workspaceRoot)
  const cipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s: string) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (b: string) => safeStorage.decryptString(Buffer.from(b, 'base64'))
  }
  // Both are siblings of userData, which the sandbox hides: commands read the skills there and keep their caches there.
  const skillsMirrorRoot = `${dir}-skills`
  const sandbox = new SandboxManager({ denyReadPaths: [dir], toolSetup: toolSetup(`${dir}-cache`, skillsMirrorRoot) })
  sandboxMgr = sandbox
  const builtinProviders = createBuiltinProviders()
  const settings = new Settings(
    dir,
    cipher,
    () => ({ available: sandbox.isAvailable(), label: sandbox.availableLabel() }),
    () => builtinProviders.map((p) => p.meta)
  )
  let usage: UsageStore | undefined
  const providers = new ProviderRegistry(settings, { providers: builtinProviders, fetch: createRejectedRequestFetch(join(dir, 'rejected-requests')), callbacksFor: (provider, model) => (usage ? [usage.recorder(provider, model)] : []) })
  const providerAuth = (providerAuthMgr = new ProviderAuthManager(settings, providers, { openExternal: (url) => void shell.openExternal(url) }))
  providers.onUsage((usage) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send('providers:usage', usage)
    }
  })
  providerAuth.onStateChange((state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send('providers:authState', state)
    }
  })
  threads = new ThreadStore(join(dir, 'pengy.db'))
  const usageStore = (usage = new UsageStore(threads.db))
  usageStore.prune()
  const artifacts = new ArtifactStore(threads.db)
  const comments = new CommentStore(threads.db)
  const projects = new ProjectStore(threads.db, workspaceRoot, [dir, skillsMirrorRoot, `${dir}-cache`])
  const workers = new WorkerStore(threads.db, workspaceRoot)
  const huddles = new HuddleStore(threads.db)
  const hatStore = new HatStore(threads.db)
  const teamStore = new TeamStore(threads.db)
  const chatHatStore = new ChatHatStore(threads.db, hatStore)
  const hatOf = hatLookup(hatStore, chatHatStore)
  const claims = new ClaimStore(threads.db, (a) => (huddles.member(memberIdOf(a) ?? '') ? huddles.member(memberIdOf(a)!)!.name : 'a member'))
  // The last thing each chat said in its latest run: a facilitator's summary is what it writes when a huddle ends.
  const lastSaid = new Map<string, string>()
  // The huddle service is made once the run coordinator exists (it starts runs); tools reach it through this.
  let huddleService: HuddleService | undefined
  projects.worktreeOf = (id) => workers.pathOf(id)
  const attachments = new AttachmentStore(join(dir, 'attachments'))
  const shown = new ShownStore(join(dir, 'shown'))
  serveFrames(shown)
  const plugins = new PluginManager(join(dir, 'plugins'))
  pluginManager = plugins
  const skills = new SkillStore(join(dir, 'skills'), () => settings.workspace, () => settings.disabledSkills, (ids) => settings.setDisabledSkills(ids), () => ({ items: plugins.skillItems(), enabled: (f) => plugins.isEnabled(f) }))
  const skillMirror = new SkillMirror(skillsMirrorRoot, { user: skills.userDir, plugins: plugins.installedRoot })
  /** The enabled skills, with the shell's copy brought up to date first. A failed copy must not stop a run. */
  const skillSources = () => {
    const sources = skills.sources()
    try {
      skillMirror.sync(sources)
    } catch (e) {
      console.warn('[skills] Could not update the copy the shell reads:', e)
    }
    return sources
  }
  skillSources()
  for (const store of [skills, plugins]) store.changed.on(() => void skillSources())
  const memory = new MemoryStore(join(dir, 'memory.json'))
  const jobMgr = new JobManager((e) => {
    const win = mainWindow()
    if (win && !win.webContents.isDestroyed()) win.webContents.send('jobs:event', e)
    // A job that ends while the user is elsewhere is worth a nudge.
    if (e.type === 'changed' && win && !win.isFocused() && Notification.isSupported()) new Notification({ title: e.job.status === 'exited' ? 'Background task finished' : e.job.status === 'killed' ? 'Background task stopped' : 'Background task failed', body: e.job.name }).show()
  }, sandbox)
  const mcp = new McpManager(join(dir, 'mcp.json'), { cipher, open: (url) => void shell.openExternal(url), extra: () => plugins.connectors() })
  mcpManager = mcp
  jobs = jobMgr
  /** A worker is a code chat of its own, working in its worktree. It is started on its task straight away. */
  const startWorker = (parent: string, name: string, wt: { branch: string; path: string; baseCommit: string; deps: boolean }, task: string): string => {
    const p = threads!.get(parent)
    if (!p) throw new Error('The chat that started this worker is gone.')
    const child = threads!.create(null, settings.activeModel, `Worker · ${name}`, p.projectId, parent, p.workspaceId, 'code', p.permission ?? settings.permissionMode)
    workers.register({ threadId: child.id, parentThreadId: parent, name, branch: wt.branch, path: wt.path, baseCommit: wt.baseCommit })
    runs.start(child.id, workerBrief(name, wt.branch, task, wt.deps))
    return child.id
  }
  const rootOfThread = (t: string) => { try { return projects.rootOf(t) } catch { return null } }
  const searchService = new SearchService()
  // Language servers run in the same sandbox as shell commands, with no network.
  const lspService = (lspSvc = new LspService({ spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false }) }))
  const officeLive = new OfficeLive((r) => {
    const wc = mainWindow()?.webContents
    if (!wc || wc.isDestroyed()) return false
    wc.send('office:live', r)
    return true
  })
  // Computer use: macOS only, and off until switched on in Settings.
  let stopComputer = () => {}
  const computerDriver = process.platform === 'darwin' ? cuaDriver() : null
  const overlay = new ComputerOverlay(() => stopComputer(), () => settings.profile.personaName, computerDriver ? () => computerDriver.windows() : undefined)
  const computerLock = new ControlLock((holder) => {
    // While a chat holds the computer, the pill's button and one shortcut stop it from whatever app is in front.
    stopComputer = holder ? () => runs.stop(holder) : () => {}
    if (!holder) {
      overlay.hide()
      return globalShortcut.unregister(STOP_COMPUTER)
    }
    if (!globalShortcut.register(STOP_COMPUTER, () => runs.stop(holder))) console.warn(`[computer] The stop shortcut ${STOP_COMPUTER} is taken by another app.`)
  })
  const computer = computerDriver
    ? computerTools({
        driver: computerDriver,
        lock: computerLock,
        isWorker: (id) => workers.isWorker(id),
        ownPid: process.pid,
        enabled: () => settings.computerUse,
        show: (step) => overlay.show(step),
        thumbnail: (base64) => {
          const image = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'))
          return image.isEmpty() ? undefined : `data:image/jpeg;base64,${image.resize({ width: Math.min(360, image.getSize().width) }).toJPEG(70).toString('base64')}`
        }
      })
    : []
  // A huddle member's writes are signed by the member; everything else is the persona's.
  const actorOf = (id: string) => (huddles.member(id) ? memberActor(id) : 'persona') as import('../shared/actor').Actor
  const agent = new AgentService({
    callRefused: (id) => huddleService?.overBudget(id) ?? false,
    resolveModel: (id, variant) => providers.resolveModel(id, variant) as any,
    helperModels: () => settings.public().helperModels,
    tools: () => [...(settings.computerUse ? computer : []), ...shellTools({ sandboxManager: sandbox, getSandboxSettings: () => settings.sandbox, rootOf: rootOfThread }), ...browserTools(() => browser), ...artifactTools(artifacts, comments, (id) => threads?.resourceThreadId(id) ?? id, actorOf, { store: claims, huddleOn: (id) => !!huddles.active(id), changed: (id) => { const h = huddles.active(id); if (h) huddleService?.publish(h.id) } }), ...officeTools(artifacts, (id) => threads?.resourceThreadId(id) ?? id, officeLive, actorOf), ...(huddleService && settings.huddleEnabled ? huddleTools(huddleService, { hatch: settings.huddleHatch }) : []), ...askTools(), ...showTools(shown), ...toolGroupTools(), ...webTools(undefined, undefined, () => ({ provider: settings.searchProvider, apiKey: settings.getSearchKey(settings.searchProvider), searxngUrl: settings.searxngUrl })), ...documentTools(), ...searchTools(searchService), ...lspTools(lspService, searchService), ...instructionTools(), ...editTools(), ...gitTools(), ...gitWriteTools(), ...workerTools({ workers, rootOf: rootOfThread, stop: (id) => runs.stop(id), startChat: (parent, name, wt, task) => startWorker(parent, name, wt, task) }), ...planTools({ isPlanning: (id) => !!threads?.get(id)?.plan, setPlanning: (id, on) => threads?.setPlan(id, on) }), ...checkTools({ sandboxManager: sandbox, getSandboxSettings: () => settings.sandbox, rootOf: rootOfThread }), ...memoryTools(memory), ...jobTools(jobMgr, rootOfThread, { getSandboxSettings: () => settings.sandbox })],
    checkpointer: new SqliteSaver(threads.db),
    spillDir: join(dir, 'spill'),
    contextOverrides: () => settings.contextLimits,
    contextLimit: (m) => providers.contextLimit(m),
    externalTools: () => mcp.tools(),
    personal: { instructions: () => settings.instructions, profile: () => settings.profile, memory: () => memory.block(), skillSources, userSkillsDir: skills.userDir, pluginsDir: plugins.installedRoot },
    variantOf: (m) => settings.variantOf(m),
    seesImages: (m) => providers.seesImages(m),
    takesImagesInToolResults: (m) => providers.takesImagesInToolResults(m),
    allowedCommands: (id) => projects.allowedCommandsOf(id),
    isPlanning: (id) => !!threads?.get(id)?.plan,
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: () => settings.sandbox }
  })

  const sessions = new SessionStore(threads)
  sessions.recover() // runs cut short by the last quit end as stopped before any window looks
  // Every change to a document or file tells the window, so an open editor shows what an agent (or a huddle member) wrote.
  artifacts.onChange = (t, artifactId, version, actor) => sessions.emit(t, { type: 'artifact_changed', artifactId, version, actor })
  // What an agent is built from changes only when one of these says so (the rest is part of its cache key).
  for (const store of [settings, mcp, plugins, skills]) store.changed.on(() => agent.invalidate())

  const tracker = new ChangeTracker()
  const snapshots = new SnapshotStore(join(dir, 'snapshots'))
  const runs = new RunCoordinator({
    settings, threads, sessions, agent, attachments, jobs: jobMgr, projects, tracker, snapshots, workers,
    hooks: huddleRunHooks({ huddles, threads, hatOf, defaultPermission: () => settings.permissionMode, service: () => huddleService }),
    // A worker's run ended: save its work as a commit on its branch, and let the user know if they are elsewhere.
    onTurnEnd: (id, outcome, text) => {
      computerLock.release(id)
      lastSaid.set(id, text)
      const model = threads?.get(id)?.model || settings.activeModel
      const providerId = model?.includes(':') ? model.slice(0, model.indexOf(':')) : ''
      if (providerId) void providers.getUsageLimits(providerId, { force: true })
      void workers.finish(id, outcome, text).then((w) => {
        const win = mainWindow()
        if (w && win && !win.isFocused() && Notification.isSupported()) new Notification({ title: `Worker ${outcome === 'done' ? 'finished' : outcome}`, body: w.name }).show()
      })
    }
  })
  huddleService = new HuddleService({
    huddles, threads, artifacts, comments, runs, claims, hatOf, chatHats: chatHatStore, hatchEnabled: () => settings.huddleHatch, hatchLimit: () => settings.huddleHatchLimit,
    usage: (ids, since) => usageStore.spentBy(ids, since),
    personaName: () => settings.profile.personaName,
    userName: () => settings.profile.userName,
    maxParallelAgents: () => settings.maxParallelAgents,
    budget: () => settings.huddleBudget,
    summaryOf: (id) => lastSaid.get(id) ?? '',
    recordUser: (id, text) => void sessions.user(id, text, [], null, true),
    emit: (id, ev) => sessions.emit(id, ev)
  })
  huddleService.recover()
  const threadService = new ThreadService({ threads, sessions, agent, jobs: jobMgr, tracker, projects, snapshots, artifacts, comments, closeBrowserTabs: (id) => browser?.closeThread(id), pruneShown: () => shown.prune((id) => !!threads?.get(id), (id) => !!threads?.mentions(id)), workerChats: (id) => workers.list(id).map((w) => w.threadId), huddleChats: (id) => huddles.allMembers(id).map((m) => m.threadId), onDelete: async (id) => { const w = workers.get(id); if (w && w.status !== 'merged' && w.status !== 'discarded') await workers.remove(rootOfThread(w.parentThreadId) ?? '', w, 'discarded') } })
  // Work logs of huddle experts whose conversation was deleted before their chats were deleted with it.
  void (async () => { for (const id of threads.orphanedMemberChats()) await threadService.delete(id).catch(() => undefined) })()
  registerIpc({ settings, providers, providerAuth, usage: usageStore, threads, artifacts, officeLive, comments, attachments, agent, mcp, skills, plugins, memory, jobs: jobMgr, projects, sessions, runs, threadService, workers, huddles, huddleService, hats: hatStore, chatHats: chatHatStore, teams: teamStore, tracker, snapshots, getBrowser: () => browser })
  // Every load re-asks the connected providers what they offer; an unreachable one keeps its stored list.
  void providers.refreshStoredModels()
  createWindow()
  app.on('activate', () => {
    if (!mainWindow()) createWindow()
  })
})

app.on('before-quit', () => {
  providerAuthMgr?.cancel()
  globalShortcut.unregisterAll()
  jobs?.killAll()
  lspSvc?.dispose()
  void sandboxMgr?.dispose()
  threads?.close()
  void mcpManager?.close()
  pluginManager?.dispose()
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
