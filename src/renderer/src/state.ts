import { signal } from '@preact/signals'
import type { PermissionMode, ThreadMode } from '../../shared/events'
import type { Channel, IpcInvoke, ModelEntry, ProjectInfo, ProjectPatch, ProviderAuthState, ProviderId, ProviderUsage, PublicSettings, SideChatInfo, SideChatSource, ThreadRow, WorkspaceTree } from '../../shared/ipc'
import { DEFAULT_PERSONA } from '../../shared/ipc'
import { memberIdOf, type Actor } from '../../shared/actor'
import { huddle, memberNames } from './huddle/state'
import { colorOf } from './huddle/hat-colors'
import { api } from './api'
import { store } from '@/lib/store'
import { ipcErrorMessage } from '@/lib/errors'
import { pruneNavThread, recordNav, replaceNav, resetNav, stepNav, type NavEntry } from './history'
import { copy } from '../../themes/active'

export const settings = signal<PublicSettings | null>(null)
/** What the assistant is called: the persona name from Settings. Use it wherever the UI speaks of the agent; "Mempengy" is the app. */
export const personaName = () => settings.value?.profile.personaName || DEFAULT_PERSONA
/** Who a change is by, as the window names it. A member's name comes with the huddle work (T1.12); until then it says Member. */
export const actorName = (a: Actor, saved?: string) => (a === 'user' ? copy.chat.actor.you : a === 'persona' ? personaName() : memberNames.value[memberIdOf(a) ?? ''] ?? saved ?? copy.huddle.member)
/** The colour an actor's messages wear: the persona's, a member's own hat colour, or the text colour for the user. */
export const actorColor = (a: Actor): string => {
  if (a === 'user') return 'var(--foreground)'
  if (a === 'persona') return colorOf(1)
  const m = huddle.value?.members.find((x) => x.threadId === memberIdOf(a))
  return m ? colorOf(m.color) : colorOf(2)
}
export const providerUsage = signal<Record<string, ProviderUsage>>({})
export const usageLoading = signal<Record<string, boolean>>({})
export const providerAuthStates = signal<Record<string, ProviderAuthState>>({})
export const threads = signal<ThreadRow[]>([])
export const activeId = signal<string | null>(null)
export const workspaceTree = signal<WorkspaceTree>({ workspaces: [], projects: [] })
export const activeWorkspaceId = signal<string | null>(store.get('pengy.activeWorkspaceId'))
export const activeProjectId = signal<string | null>(null)
export const draftText = signal<string>(store.get('pengy.draftText') ?? '')
/** The app-wide mode. Work and code each have their own chats and projects; workspaces are shared. */
export const appMode = signal<ThreadMode>(store.get('pengy.appMode') === 'code' ? 'code' : 'work')
/** Everything the app has, in every mode; `threads` and `workspaceTree` show only the current mode's. */
let rawThreads: ThreadRow[] = []
let rawTree: WorkspaceTree = { workspaces: [], projects: [] }
export const draftProjectId = signal<string | null>(store.get('pengy.draftProjectId'))
/** Plan mode chosen on the new-chat page, before the chat exists; it is applied when the chat is created. */
export const draftPlan = signal(false)
/** Huddle mode chosen on the new-chat page, applied when the first message creates the chat. */
export const draftHuddle = signal(false)
/** A folder chosen for a code chat that does not have a project yet. */
export const draftFolderPath = signal<string | null>(store.get('pengy.draftFolderPath'))
export const collapsedProjects = signal<Record<string, boolean>>(store.json('pengy.collapsedProjects', {}))
export const settingsOpen = signal(false)
export const settingsTab = signal<'providers' | 'models' | 'usage' | 'plugins' | 'connectors' | 'skills' | 'memory' | 'profile' | 'instructions' | 'features' | 'huddle' | 'computer' | 'data' | 'advanced' | `contrib:${string}`>('providers')
export const appPage = signal<'chat' | 'plugins'>('chat')
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover')

export const searchOpen = signal(false)

export const notice = signal<string | null>(null)
// --- Actions ---
async function guarded<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p
  } catch (e) {
    notice.value = ipcErrorMessage(e)
    return undefined
  }
}

/** Remember which chat is open across reloads; an empty value means a new-chat draft. */
export function setActiveThread(id: string | null) {
  activeId.value = id
  store.set('pengy.activeThreadId', id ?? '') // empty = the app closed on a new-chat draft
}

export function setActiveWorkspace(id: string | null) {
  activeWorkspaceId.value = id
  store.set('pengy.activeWorkspaceId', id)
}

export function toggleProjectCollapsed(id: string) {
  const next = { ...collapsedProjects.value, [id]: !collapsedProjects.value[id] }
  collapsedProjects.value = next
  store.set('pengy.collapsedProjects', JSON.stringify(next))
}

export const projectById = (id: string | null | undefined) => (id ? workspaceTree.value.projects.find((p) => p.id === id) : undefined)
export const activeThread = () => threads.value.find((t) => t.id === activeId.value)

/** Turns plan mode on or off for a chat. The list refreshes so the toggle shows it. */
export async function setPlanMode(id: string, on: boolean) {
  await guarded(api.threads.setPlan(id, on))
  await refreshThreads()
}
/** Turns huddle mode on or off for a chat: the agent starts a huddle for the request. */
export async function setHuddleMode(id: string, on: boolean) {
  await guarded(api.threads.setHuddleMode(id, on))
  await refreshThreads()
}
/** Sets what the agent may do without asking in one chat. Applies from the next message. */
export async function setThreadPermission(id: string, permission: PermissionMode) {
  await guarded(api.threads.setPermission(id, permission))
  await refreshThreads()
}

/** The mode in force for the open chat; on the new-chat page, the default a new chat starts with. */
export const effectivePermission = (): PermissionMode => activeThread()?.permission ?? settings.value?.permissionMode ?? 'ask'
export const activeProject = () => projectById(activeId.value ? activeThread()?.projectId : draftProjectId.value)

export function setDraftText(text: string) {
  draftText.value = text
  store.set('pengy.draftText', text || null)
}

export async function setDraftProject(projectId: string | null) {
  draftFolderPath.value = null
  store.set('pengy.draftFolderPath', null)
  draftProjectId.value = projectId
  store.set('pengy.draftProjectId', projectId)
  if (activeId.value === null) {
    activeProjectId.value = projectId
    const r = await guarded(api.projects.activate(projectId))
    if (r) settings.value = r
  }
}

/** Shows the current mode's chats and projects. */
function applyMode() {
  threads.value = rawThreads.filter((t) => t.mode === appMode.value)
  workspaceTree.value = { workspaces: rawTree.workspaces, projects: rawTree.projects.filter((p) => p.mode === appMode.value) }
}

function syncWorkspaceSelection(full: WorkspaceTree) {
  rawTree = full
  applyMode()
  const tree = workspaceTree.value
  const valid = tree.workspaces.some((w) => w.id === activeWorkspaceId.value)
  if (!valid) setActiveWorkspace(tree.workspaces[0]?.id ?? null)
  if (draftProjectId.value && !tree.projects.some((p) => p.id === draftProjectId.value)) {
    void setDraftProject(null)
  }
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(await api.workspaces.list())
}

export async function selectThread(id: string, record = true) {
  appPage.value = 'chat'
  setActiveThread(id)
  const t = threads.value.find((x) => x.id === id)
  if (record) recordNav({ kind: 'thread', threadId: id, mode: t?.mode ?? appMode.value })
  const pid = t?.projectId ?? null
  activeProjectId.value = pid
  const wid = pid ? projectById(pid)?.workspaceId ?? t?.workspaceId ?? null : t?.workspaceId ?? null
  if (wid && wid !== activeWorkspaceId.value) setActiveWorkspace(wid)
  const r = await guarded(api.projects.activate(pid))
  if (r) settings.value = r
}

export function openPlugins(record = true) {
  appPage.value = 'plugins'
  if (record) recordNav({ kind: 'plugins' })
}

const isNavValid = (entry: NavEntry) => entry.kind !== 'thread' || rawThreads.some((t) => t.id === entry.threadId)

async function applyNavEntry(entry: NavEntry) {
  if (entry.kind === 'plugins') {
    openPlugins(false)
    return
  }
  if (entry.mode !== appMode.value) setAppModeSilently(entry.mode)
  if (entry.kind === 'thread') {
    await selectThread(entry.threadId, false)
    return
  }
  await newThread(entry.projectId, false)
}

export async function goBack() {
  const entry = stepNav(-1, isNavValid)
  if (entry) await applyNavEntry(entry)
}

export async function goForward() {
  const entry = stepNav(1, isNavValid)
  if (entry) await applyNavEntry(entry)
}

export async function initState() {
  settings.value = await api.settings.get()
  void refreshProviderUsage()
  await refreshWorkspaces()
  await refreshThreads()
  // sessionStorage survives a renderer reload but not an app launch: only a reload restores the open chat,
  // a fresh launch opens on the new-chat page.
  const isReload = globalThis.sessionStorage?.getItem('pengy.booted') === '1'
  globalThis.sessionStorage?.setItem('pengy.booted', '1')
  const saved = isReload ? store.get('pengy.activeThreadId') : ''
  // The app closed in a chat of the other mode: reopen in that mode.
  const savedRow = saved ? rawThreads.find((t) => t.id === saved) : undefined
  if (savedRow && savedRow.mode !== appMode.value) setAppModeSilently(savedRow.mode)
  if (saved === '') {
    // The app closed on a new-chat draft: restore it, draft text and project already persisted.
    setActiveThread(null)
    if (draftFolderPath.value) {
      activeProjectId.value = null
      const r = await guarded(api.projects.activate(null))
      if (r) settings.value = r
    } else await setDraftProject(draftProjectId.value)
    resetNav({ kind: 'draft', mode: appMode.value, projectId: draftProjectId.value })
    return
  }
  const remembered = saved ? threads.value.find((t) => t.id === saved) : null
  if (remembered) {
    await selectThread(remembered.id, false)
    resetNav({ kind: 'thread', threadId: remembered.id, mode: remembered.mode })
    return
  }
  if (!threads.value.length) {
    await newThread(null, false)
    resetNav({ kind: 'draft', mode: appMode.value, projectId: null })
  } else {
    const first = threads.value[0]
    await selectThread(first.id, false)
    resetNav({ kind: 'thread', threadId: first.id, mode: first.mode })
  }
}

export async function refreshThreads() {
  rawThreads = await api.threads.list()
  applyMode()
}

function setAppModeSilently(mode: ThreadMode) {
  appMode.value = mode
  store.set('pengy.appMode', mode)
  applyMode()
}

/** Switch between work and code: the sidebar shows that mode's chats and projects, and the app opens its latest chat (or a new one). */
export async function setAppMode(mode: ThreadMode) {
  if (mode === appMode.value) return
  setAppModeSilently(mode)
  appPage.value = 'chat'
  draftProjectId.value = null
  store.set('pengy.draftProjectId', null)
  draftFolderPath.value = null
  store.set('pengy.draftFolderPath', null)
  if (!threads.value.length) await newThread(null)
  else await selectThread(threads.value[0].id)
}

/** Incremented whenever the UI wants the chat composer focused (e.g. clicking New chat even when already on a draft). */
export const composerFocusTick = signal(0)

export async function newThread(projectId?: string | null, record = true) {
  const openThread = activeId.value ? activeThread() : undefined
  appPage.value = 'chat'
  setActiveThread(null)
  const openPid = openThread?.projectId && projectById(openThread.projectId) ? openThread.projectId : null
  const pid = projectId !== undefined ? projectId : openThread ? openPid : draftProjectId.value
  if (record) recordNav({ kind: 'draft', mode: appMode.value, projectId: pid })
  // Focus immediately rather than waiting on the projects:activate IPC round-trip.
  composerFocusTick.value++
  // Keep a newly chosen folder on the draft when already drafting a new chat.
  if (projectId !== undefined || openThread || !draftFolderPath.value) await setDraftProject(pid)
  const p = projectById(pid)
  if (p && p.workspaceId !== activeWorkspaceId.value) setActiveWorkspace(p.workspaceId)
}

export async function materializeDraftThread(): Promise<ThreadRow | null> {
  const pendingFolder = draftFolderPath.value
  const pid = pendingFolder ? null : draftProjectId.value
  const wid = pid ? projectById(pid)?.workspaceId ?? activeWorkspaceId.value : activeWorkspaceId.value
  // Create the chat first. A newly selected folder becomes a project only after this succeeds.
  const t = await api.threads.create(undefined, pid, wid, appMode.value, !!pendingFolder)
  let projectId = pid
  if (pendingFolder) {
    const project = workspaceTree.value.projects.find((p) => p.mode === 'code' && p.folderPath === pendingFolder && p.workspaceId === wid)
      ?? (wid ? await createProject(wid, pendingFolder.split(/[\\/]/).filter(Boolean).pop() ?? copy.dialogs.search.project, '', pendingFolder, 'code') : undefined)
    if (!project || project.mode !== 'code' || project.folderPath !== pendingFolder) {
      if (project) notice.value = copy.dialogs.project.notCode
      await guarded(api.threads.delete(t.id))
      await refreshThreads()
      return null
    }
    projectId = project.id
    if (t.projectId !== project.id) {
      await moveThread(t.id, project.id)
      await refreshThreads()
      if (!threads.value.some((thread) => thread.id === t.id && thread.projectId === project.id)) {
        await guarded(api.threads.delete(t.id))
        await refreshThreads()
        return null
      }
    }
  }
  if (draftPlan.value) {
    draftPlan.value = false
    await guarded(api.threads.setPlan(t.id, true))
  }
  if (draftHuddle.value) {
    draftHuddle.value = false
    await guarded(api.threads.setHuddleMode(t.id, true))
  }
  await refreshThreads()
  setActiveThread(t.id)
  replaceNav({ kind: 'thread', threadId: t.id, mode: appMode.value })
  activeProjectId.value = projectId
  setDraftText('')
  // Not setDraftProject(null): that would re-activate a project, but the new chat already carries its own.
  draftProjectId.value = null
  store.set('pengy.draftProjectId', null)
  draftFolderPath.value = null
  store.set('pengy.draftFolderPath', null)
  const r = await guarded(api.projects.activate(projectId))
  if (r) settings.value = r
  return { ...t, projectId }
}

export async function moveThread(id: string, projectId: string | null) {
  await guarded(api.threads.move(id, projectId))
  await refreshThreads()
  if (activeId.value === id) {
    activeProjectId.value = projectId
    const r = await guarded(api.projects.activate(projectId))
    if (r) settings.value = r
  }
}

export async function renameThread(id: string, title: string) {
  const name = title.trim()
  if (!name) return
  const cur = threads.value.find((t) => t.id === id)
  if (cur && cur.title === name) return
  await guarded(api.threads.rename(id, name))
  await refreshThreads()
}

/** Moving a chat to another workspace takes it out of its project. */
export async function moveThreadWorkspace(id: string, workspaceId: string | null) {
  await guarded(api.threads.moveWorkspace(id, workspaceId))
  await refreshThreads()
  if (activeId.value === id) {
    activeProjectId.value = null
    const r = await guarded(api.projects.activate(null))
    if (r) settings.value = r
  }
}

export async function createWorkspace(name: string) {
  const prev = new Set(workspaceTree.value.workspaces.map((w) => w.id))
  const tree = await guarded(api.workspaces.create(name))
  if (!tree) return
  syncWorkspaceSelection(tree)
  const created = tree.workspaces.find((w) => !prev.has(w.id)) ?? tree.workspaces[tree.workspaces.length - 1]
  if (created) setActiveWorkspace(created.id)
}

export async function renameWorkspace(id: string, name: string) {
  const tree = await guarded(api.workspaces.rename(id, name))
  if (tree) syncWorkspaceSelection(tree)
}

export async function deleteWorkspace(id: string) {
  const tree = await guarded(api.workspaces.delete(id))
  if (!tree) return
  syncWorkspaceSelection(tree)
  await refreshThreads()
  if (activeId.value) await selectThread(activeId.value, false)
}

export async function createProject(workspaceId: string, name: string, instructions = '', folderPath: string | null = null, mode: ThreadMode = appMode.value, extraFolders: string[] = []) {
  const prev = new Set(rawTree.projects.map((p) => p.id))
  const tree = await guarded(api.projects.create(workspaceId, name, instructions, folderPath, mode, extraFolders))
  if (!tree) return undefined
  syncWorkspaceSelection(tree)
  return tree.projects.find((p) => !prev.has(p.id) && p.workspaceId === workspaceId && p.mode === mode && p.folderPath === folderPath)
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(api.projects.update(id, patch))
  if (!tree) return false
  syncWorkspaceSelection(tree)
  if (activeProject()?.id === id) {
    const r = await guarded(api.projects.activate(id))
    if (r) settings.value = r
  }
  return true
}

export async function deleteProject(id: string) {
  const tree = await guarded(api.projects.delete(id))
  if (!tree) return
  syncWorkspaceSelection(tree)
  await refreshThreads()
  if (activeProjectId.value === id) {
    activeProjectId.value = null
    const r = await guarded(api.projects.activate(null))
    if (r) settings.value = r
  }
}

export const pickProjectFolder = () => guarded(api.projects.pickFolder())

/** Code needs a folder: pick one, make a project from it in the current workspace, and make it the project for the chat being drafted. */
export async function addCodeProjectFromFolder() {
  const folder = await pickProjectFolder()
  const wid = activeWorkspaceId.value ?? workspaceTree.value.workspaces[0]?.id
  if (!folder || !wid) return
  const existing = workspaceTree.value.projects.find((p) => p.mode === 'code' && p.folderPath === folder && p.workspaceId === wid)
  if (existing) {
    if (activeId.value === null) await setDraftProject(existing.id)
    else await moveThread(activeId.value, existing.id)
    return
  }
  if (activeId.value !== null) {
    const project = await createProject(wid, folder.split(/[\\/]/).filter(Boolean).pop() ?? copy.dialogs.search.project, '', folder, 'code')
    if (project) await moveThread(activeId.value, project.id)
    return
  }
  await setDraftProject(null)
  draftFolderPath.value = folder
  store.set('pengy.draftFolderPath', folder)
}

export async function removeThread(id: string) {
  await api.threads.delete(id)
  await refreshThreads()
  pruneNavThread(id)
  if (activeId.value === id) {
    if (!threads.value.length) await newThread(null)
    else await selectThread(threads.value[0].id)
  }
}

/** Subscribe to live provider usage updates pushed from the main process. */
export function connectProviderUsage() {
  return window.pengy?.onProviderUsage((u) => {
    providerUsage.value = { ...providerUsage.value, [u.providerId]: u }
  })
}

/** Subscribe to live provider device-code OAuth state updates pushed from the main process. */
export function connectProviderAuthState() {
  return window.pengy?.onProviderAuthState((st) => {
    providerAuthStates.value = { ...providerAuthStates.value, [st.providerId]: st }
    if (st.status === 'authorized') {
      void api.settings.get().then((next) => {
        settings.value = next
      })
      void refreshProviderUsage(st.providerId, true)
    }
  })
}

export async function startDeviceAuth(p: ProviderId) {
  const st = await guarded(api.providers.startDeviceAuth(p))
  if (st) {
    providerAuthStates.value = { ...providerAuthStates.value, [p]: st }
    if (st.status === 'pending') void guarded(api.providers.openAuthUrl(p))
  }
  return st
}

export async function cancelDeviceAuth(p: ProviderId) {
  await guarded(api.providers.cancelDeviceAuth(p))
  providerAuthStates.value = { ...providerAuthStates.value, [p]: { providerId: p, status: 'idle' } }
}

export async function openProviderAuthUrl(p: ProviderId) {
  await guarded(api.providers.openAuthUrl(p))
}

/** Fetches usage limits for one provider (or all connected providers when omitted). */
export async function refreshProviderUsage(providerId?: string, force = false) {
  const key = providerId ?? '__all__'
  usageLoading.value = { ...usageLoading.value, [key]: true }
  try {
    const res = await api.providers.usage(providerId, force)
    providerUsage.value = providerId ? { ...providerUsage.value, ...res } : { ...providerUsage.value, ...res }
  } catch {
    /* non-fatal: keep last known usage */
  } finally {
    usageLoading.value = { ...usageLoading.value, [key]: false }
  }
}

/** Brings the welcome dialog back over wherever the user is. */
export async function restartOnboarding() {
  const r = await guarded(api.settings.restartOnboarding())
  if (!r) return
  settingsOpen.value = false
  settings.value = r
}

export const saveKey = async (p: ProviderId, key: string) => {
  const r = await guarded(api.settings.setKey(p, key))
  if (r) {
    settings.value = r
    void refreshProviderUsage(p, true)
  } else settings.value = await api.settings.get() // the key may have been saved even though the model list failed
  return !!r
}
export async function connectOllama(url: string) {
  const r = await guarded(api.settings.connectOllama(url))
  if (r) settings.value = r
  return !!r
}
export const clearKey = async (p: ProviderId) => {
  const r = await guarded(api.settings.clearKey(p))
  if (r) {
    settings.value = r
    const next = { ...providerUsage.value }
    delete next[p]
    providerUsage.value = next
  }
}
export const addCustomProvider = async (name: string, baseUrl: string, key: string) => {
  const r = await guarded(api.providers.addCustom(name, baseUrl, key))
  if (r) settings.value = r
  else settings.value = await api.settings.get() // the provider may have been saved even though the model list failed
  return !!r
}
export const removeCustomProvider = async (id: string) => void (settings.value = (await guarded(api.providers.removeCustom(id))) ?? settings.value)
export const updateSettings = async (patch: Parameters<IpcInvoke['settings:update']>[0]) => void (settings.value = (await guarded(api.settings.update(patch))) ?? settings.value)
export const setVariant = async (model: string, variant: string) => void (settings.value = (await guarded(api.settings.setVariant(model, variant))) ?? settings.value)
export const selectModelVariant = async (model: string, variant: string) => void (settings.value = (await guarded(api.settings.selectModelVariant(model, variant))) ?? settings.value)
export const pickWorkspace = async () => void (settings.value = (await guarded(api.workspace.pick())) ?? settings.value)
export const setWorkspace = async (path: string) => void (settings.value = (await guarded(api.workspace.set(path))) ?? settings.value)


export const modelKey = (m: ModelEntry) => `${m.provider}:${m.id}`
export const providerLabel = (id: string) =>
  settings.value?.customProviders.find((c) => c.id === id)?.name ??
  settings.value?.providers.find((p) => p.id === id)?.label ??
  id
export const baseName = (p: string | null) => (p ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : null)
/** A file's path as people read it: an added folder's files start with that folder's name, not its full location. */
export const shortPath = (path: string) => {
  const folder = workspaceTree.value.projects.flatMap((p) => p.extraFolders).find((f) => path === f || path.startsWith(f + '/'))
  return folder ? baseName(folder) + path.slice(folder.length) : path
}
export function ago(t: number) {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return copy.common.time.shortMinutes(m)
  const h = Math.floor(m / 60)
  return h < 24 ? copy.common.time.shortHours(h) : h < 48 ? copy.common.time.yesterday : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
