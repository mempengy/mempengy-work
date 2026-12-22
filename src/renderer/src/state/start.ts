/** What the window opens on. */
import { api } from '../api'
import { store } from '@/lib/store'
import { resetNav } from '../history'
import { draftFolderPath, draftProjectId, setDraftProject } from './drafts'
import { activeProjectId, appMode, rawThreads, refreshThreads, setActiveThread, setAppModeSilently, threads } from './library'
import { newThread, selectThread } from './navigation'
import { guarded } from './notice'
import { refreshWorkspaces } from './projects'
import { refreshProviderUsage } from './providers'
import { settings } from './settings'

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
