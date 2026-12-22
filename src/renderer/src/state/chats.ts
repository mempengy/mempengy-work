/** Changing chats, and turning the draft into one. */
import type { PermissionMode } from '../../../shared/events'
import type { ThreadRow } from '../../../shared/ipc'
import { api } from '../api'
import { store } from '@/lib/store'
import { pruneNavThread, replaceNav } from '../history'
import { copy } from '../../../themes/active'
import { draftFolderPath, draftHuddle, draftPlan, draftProjectId, setDraftProject, setDraftText } from './drafts'
import { activeId, activeProjectId, activeWorkspaceId, appMode, projectById, refreshThreads, setActiveThread, threads, workspaceTree } from './library'
import { newThread, selectThread } from './navigation'
import { guarded, notice } from './notice'
import { createProject, pickProjectFolder } from './projects'
import { settings } from './settings'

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
