import { signal } from '@preact/signals'
import type { Channel, IpcInvoke, ModelEntry, ProjectInfo, ProjectPatch, ProviderId, PublicSettings, SideChatInfo, SideChatSource, ThreadRow, WorkspaceTree } from '../../shared/ipc'
import { PROVIDERS } from '../../shared/ipc'
import { api } from './api'

export const settings = signal<PublicSettings | null>(null)
export const threads = signal<ThreadRow[]>([])
export const activeId = signal<string | null>(null)
export const workspaceTree = signal<WorkspaceTree>({ workspaces: [], projects: [] })
export const activeWorkspaceId = signal<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.activeWorkspaceId') : null)
export const activeProjectId = signal<string | null>(null)
export const draftText = signal<string>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.draftText') ?? '' : '')
export const draftProjectId = signal<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.draftProjectId') : null)
export const collapsedProjects = signal<Record<string, boolean>>((() => {
  try {
    return JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem('pengy.collapsedProjects')) || '{}')
  } catch {
    return {}
  }
})())
export const settingsOpen = signal(false)
export const settingsTab = signal<'providers' | 'models' | 'plugins' | 'connectors' | 'skills' | 'memory' | 'instructions' | 'advanced'>('providers')
export const appPage = signal<'chat' | 'plugins'>('chat')
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover')

export const notice = signal<string | null>(null)
// --- Actions ---
async function guarded<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return undefined
  }
}

/** Remember which chat is open across reloads; an empty value means a new-chat draft. */
export function setActiveThread(id: string | null) {
  activeId.value = id
  try {
    localStorage.setItem('pengy.activeThreadId', id ?? '')
  } catch {}
}

export function setActiveWorkspace(id: string | null) {
  activeWorkspaceId.value = id
  try {
    if (id) localStorage.setItem('pengy.activeWorkspaceId', id)
    else localStorage.removeItem('pengy.activeWorkspaceId')
  } catch {}
}

export function toggleProjectCollapsed(id: string) {
  const next = { ...collapsedProjects.value, [id]: !collapsedProjects.value[id] }
  collapsedProjects.value = next
  try {
    localStorage.setItem('pengy.collapsedProjects', JSON.stringify(next))
  } catch {}
}

export const projectById = (id: string | null | undefined) => (id ? workspaceTree.value.projects.find((p) => p.id === id) : undefined)
export const activeThread = () => threads.value.find((t) => t.id === activeId.value)
export const activeProject = () => projectById(activeId.value ? activeThread()?.projectId : draftProjectId.value)

export function setDraftText(text: string) {
  draftText.value = text
  try {
    if (text) localStorage.setItem('pengy.draftText', text)
    else localStorage.removeItem('pengy.draftText')
  } catch {}
}

export async function setDraftProject(projectId: string | null) {
  draftProjectId.value = projectId
  try {
    if (projectId) localStorage.setItem('pengy.draftProjectId', projectId)
    else localStorage.removeItem('pengy.draftProjectId')
  } catch {}
  if (activeId.value === null) {
    activeProjectId.value = projectId
    const r = await guarded(api.projects.activate(projectId))
    if (r) settings.value = r
  }
}

function syncWorkspaceSelection(tree: WorkspaceTree) {
  workspaceTree.value = tree
  const valid = tree.workspaces.some((w) => w.id === activeWorkspaceId.value)
  if (!valid) setActiveWorkspace(tree.workspaces[0]?.id ?? null)
  if (draftProjectId.value && !tree.projects.some((p) => p.id === draftProjectId.value)) {
    void setDraftProject(null)
  }
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(await api.workspaces.list())
}

export async function selectThread(id: string) {
  appPage.value = 'chat'
  setActiveThread(id)
  const t = threads.value.find((x) => x.id === id)
  const pid = t?.projectId ?? null
  activeProjectId.value = pid
  const wid = pid ? projectById(pid)?.workspaceId ?? t?.workspaceId ?? null : t?.workspaceId ?? null
  if (wid && wid !== activeWorkspaceId.value) setActiveWorkspace(wid)
  const r = await guarded(api.projects.activate(pid))
  if (r) settings.value = r
}

export async function initState() {
  settings.value = await api.settings.get()
  await refreshWorkspaces()
  await refreshThreads()
  let saved: string | null = null
  try {
    saved = localStorage.getItem('pengy.activeThreadId')
  } catch {}
  if (saved === '') {
    // The app closed on a new-chat draft: restore it, draft text and project already persisted.
    setActiveThread(null)
    await setDraftProject(draftProjectId.value)
    return
  }
  const remembered = saved ? threads.value.find((t) => t.id === saved) : null
  if (remembered) {
    await selectThread(remembered.id)
    return
  }
  if (!threads.value.length) await newThread(null)
  else await selectThread(threads.value[0].id)
}

export async function refreshThreads() {
  threads.value = await api.threads.list()
}

export async function newThread(projectId?: string | null) {
  appPage.value = 'chat'
  setActiveThread(null)
  const pid = projectId !== undefined ? projectId : draftProjectId.value
  await setDraftProject(pid)
  const p = projectById(pid)
  if (p && p.workspaceId !== activeWorkspaceId.value) setActiveWorkspace(p.workspaceId)
}

export async function materializeDraftThread(): Promise<ThreadRow> {
  const pid = draftProjectId.value
  const wid = pid ? projectById(pid)?.workspaceId ?? activeWorkspaceId.value : activeWorkspaceId.value
  const t = await api.threads.create(undefined, pid, wid)
  await refreshThreads()
  setActiveThread(t.id)
  activeProjectId.value = t.projectId
  setDraftText('')
  draftProjectId.value = null
  try {
    localStorage.removeItem('pengy.draftProjectId')
  } catch {}
  return t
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
  if (activeId.value) await selectThread(activeId.value)
}

export async function createProject(workspaceId: string, name: string, instructions = '', folderPath: string | null = null) {
  const prev = new Set(workspaceTree.value.projects.map((p) => p.id))
  const tree = await guarded(api.projects.create(workspaceId, name, instructions, folderPath))
  if (!tree) return undefined
  syncWorkspaceSelection(tree)
  return tree.projects.find((p) => !prev.has(p.id))
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(api.projects.update(id, patch))
  if (!tree) return
  syncWorkspaceSelection(tree)
  if (activeProject()?.id === id) {
    const r = await guarded(api.projects.activate(id))
    if (r) settings.value = r
  }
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

export async function removeThread(id: string) {
  await api.threads.delete(id)
  await refreshThreads()
  if (activeId.value === id) {
    if (!threads.value.length) await newThread(null)
    else await selectThread(threads.value[0].id)
  }
}

export const saveKey = async (p: ProviderId, key: string) => {
  const r = await guarded(api.settings.setKey(p, key))
  if (r) settings.value = r
  else settings.value = await api.settings.get() // the key may have been saved even though the model list failed
  return !!r
}
export async function connectOllama(url: string) {
  const r = await guarded(api.settings.connectOllama(url))
  if (r) settings.value = r
  return !!r
}
export const clearKey = async (p: ProviderId) => void (settings.value = (await guarded(api.settings.clearKey(p))) ?? settings.value)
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
export const providerLabel = (id: string) => settings.value?.customProviders.find((c) => c.id === id)?.name ?? PROVIDERS.find((p) => p.id === id)?.label ?? id
export const baseName = (p: string | null) => (p ? p.split('/').filter(Boolean).pop() ?? p : null)
export function ago(t: number) {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h` : h < 48 ? 'Yesterday' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
