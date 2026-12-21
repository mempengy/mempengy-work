import { effect } from '@preact/signals'
import { api } from './api'
import { activeId } from './state'
import { huddle, memberNames } from './huddle-state'

/** Loads the open chat's huddle and member names. A failure leaves them empty: a chat without huddle features still works. */
export async function loadHuddle(threadId: string | null) {
  if (!threadId) {
    huddle.value = null
    memberNames.value = {}
    return
  }
  try {
    const [h, names] = await Promise.all([api.huddle.get(threadId), api.huddle.names(threadId)])
    if (activeId.value !== threadId) return // the chat changed while loading
    huddle.value = h
    memberNames.value = names
  } catch {
    huddle.value = null
    memberNames.value = {}
  }
}

/** Refreshes only the member names, when a huddle reports a change to a chat that is open. */
export async function loadMemberNames(threadId: string) {
  try {
    const names = await api.huddle.names(threadId)
    if (activeId.value === threadId) memberNames.value = names
  } catch {
    // keep the names we have
  }
}

// Whenever the open chat changes, its huddle is loaded.
effect(() => {
  void loadHuddle(activeId.value)
})
