import { api } from './api'
import { huddle } from './huddle-state'
import { mentionedHats } from '../../shared/huddle-mentions'
import { notice } from './state'
import { ipcErrorMessage } from '@/lib/errors'

/**
 * Before a message goes out, its @ mentions act: an expert not yet in the huddle joins it (or starts one with this message as the goal),
 * and an active member also hears the message in its own thread. The facilitator gets the message as usual.
 */
export async function actOnMentions(threadId: string, text: string) {
  try {
    const hats = await api.hats.list()
    const named = mentionedHats(text, hats)
    if (!named.length) return
    const current = huddle.value
    if (!current || current.status === 'ended') {
      await api.huddle.start(threadId, text, named.map((h) => h.id))
      return
    }
    const activeIds = new Set(current.members.filter((m) => m.status !== 'removed').map((m) => m.hatId))
    for (const hat of named) if (!activeIds.has(hat.id)) await api.huddle.add(threadId, hat.id)
    for (const m of current.members) {
      if (m.status !== 'removed' && named.some((h) => h.id === m.hatId)) await api.huddle.tell(threadId, m.name, text)
    }
  } catch (e) {
    notice.value = ipcErrorMessage(e)
  }
}

/** After a comment or reply is saved, each @Name of an active member hears it in the huddle and answers on the thread. */
export function mentionMembersInComment(threadId: string, commentId: number, text: string) {
  const members = (huddle.value?.members ?? []).filter((m) => m.status !== 'removed')
  for (const m of members) {
    if (!new RegExp(`@${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text)) continue
    api.huddle.mentionInComment(threadId, m.name, commentId).catch((e) => (notice.value = ipcErrorMessage(e)))
  }
}
