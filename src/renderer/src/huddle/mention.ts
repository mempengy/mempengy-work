import { api } from '../api'
import { huddle } from './state'
import { mentionedHats, mentionedMembers } from '../../../shared/huddle/mentions'
import { notice } from '../state'
import { ipcErrorMessage } from '@/lib/errors'

/**
 * The active members of a running huddle a message names with @, when it should go to them alone: they answer the user directly, and
 * the facilitator is left out. None when the message carries attachments (those go the usual way) or names no member.
 */
export function directMembers(text: string, hasAttachments: boolean): string[] {
  const h = huddle.value
  if (!h || h.status !== 'running' || hasAttachments) return []
  return mentionedMembers(text, h.members.filter((m) => m.status !== 'removed')).map((m) => m.name)
}

/** The user's message to experts by name: shown in the chat and delivered to them alone. */
export function sayToMembers(threadId: string, names: string[], text: string) {
  api.huddle.say(threadId, names, text).catch((e) => (notice.value = ipcErrorMessage(e)))
}

/**
 * Before a message goes out, its @ mentions act: an expert not yet in the huddle joins it (or starts one with this message as the goal),
 * and an active member also hears the message in its own thread. The facilitator gets the message as usual.
 */
export async function actOnMentions(threadId: string, text: string) {
  try {
    const hats = await api.hats.list(threadId)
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
