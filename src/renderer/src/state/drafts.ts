/** The new chat being written: its text, project and modes, before it exists. */
import { signal } from '@preact/signals'
import { api } from '../api'
import { store } from '@/lib/store'
import { activeId, activeProjectId, activeThread, projectById } from './library'
import { guarded } from './notice'
import { settings } from './settings'

export const draftText = signal<string>(store.get('pengy.draftText') ?? '')
export const draftProjectId = signal<string | null>(store.get('pengy.draftProjectId'))

/** Plan mode chosen on the new-chat page, before the chat exists; it is applied when the chat is created. */
export const draftPlan = signal(false)

/** Huddle mode chosen on the new-chat page, applied when the first message creates the chat. */
export const draftHuddle = signal(false)

/** A folder chosen for a code chat that does not have a project yet. */
export const draftFolderPath = signal<string | null>(store.get('pengy.draftFolderPath'))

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

/** Incremented whenever the UI wants the chat composer focused (e.g. clicking New chat even when already on a draft). */
export const composerFocusTick = signal(0)
