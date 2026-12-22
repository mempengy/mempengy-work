import { api } from '../api';
import { focus, huddle } from './state';
import { mentionedHats, mentionedMembers } from '../../../shared/huddle/mentions';
import { notice, personaName } from '../state';
import { ipcErrorMessage } from '@/lib/errors';

/**
 * The active members of a running huddle a message names with @, when it should go to them alone: they answer the user directly, and
 * the facilitator is left out. None when the message carries attachments (those go the usual way) or names no member.
 */
export function directMembers(text: string, hasAttachments: boolean): string[] {
  const snapshot = huddle.value;
  if (!snapshot || snapshot.status !== 'running' || hasAttachments) {
    return [];
  }

  return mentionedMembers(
    text,
    snapshot.members.filter((member) => member.status !== 'removed')
  ).map((member) => member.name);
}

/**
 * Whether a message may go to one expert alone: no Huddle session is running and there are no attachments, and it either has an @ or
 * the user is already talking to an expert (a message with no @ then goes to it).
 */
export function mayBeSolo(text: string, hasAttachments: boolean): boolean {
  const snapshot = huddle.value;
  if ((snapshot && snapshot.status !== 'ended') || hasAttachments) {
    return false;
  }

  return text.includes('@') || !!focus.value;
}

/** Asks the main process which experts of this chat the text names, fresh: an expert hatched after the chat opened is not in the cached list. */
async function namedHatIds(threadId: string, text: string): Promise<string[]> {
  const hats = await api.hats.list(threadId);

  return mentionedHats(text, hats).map((hat) => hat.id);
}

const namesPersona = (text: string) => new RegExp(`(^|[^\\w-])@${personaName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text);

/** Forgets who the user is talking to: the next message goes to the facilitator again. */
export function clearFocus(threadId: string) {
  focus.value = null;
  api.huddle.clearFocus(threadId).catch((e) => (notice.value = ipcErrorMessage(e)));
}

/**
 * A message with no Huddle session running. One expert named, or none named while the user is talking to one, is answered by that
 * expert alone (and becomes who the user is talking to). Naming several experts, or the facilitator, ends that and `usual` sends it the
 * usual way, as does a message that names nobody when the user is not talking to anyone.
 */
export async function consultExpert(threadId: string, text: string, usual: () => void) {
  try {
    const ids = await namedHatIds(threadId, text);
    const followUp = ids.length === 0 && !namesPersona(text) ? focus.value?.hatId : undefined;
    const target = ids.length === 1 ? ids[0] : followUp;
    if (target && (await api.huddle.consult(threadId, target, text))) {
      focus.value = await api.huddle.focus(threadId);

      return;
    }
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return;
  }

  if (focus.value) {
    clearFocus(threadId);
  }

  usual();
}

/** The user's message to experts by name: shown in the chat and delivered to them alone. */
export function sayToMembers(threadId: string, names: string[], text: string) {
  api.huddle.say(threadId, names, text).catch((e) => (notice.value = ipcErrorMessage(e)));
}

/**
 * Before a message goes out, its @ mentions act: an expert not yet in the huddle joins it (or starts one with this message as the goal),
 * and an active member also hears the message in its own thread. The facilitator gets the message as usual.
 */
export async function actOnMentions(threadId: string, text: string) {
  try {
    const hats = await api.hats.list(threadId);
    const named = mentionedHats(text, hats);
    if (!named.length) {
      return;
    }

    const current = huddle.value;
    if (!current || current.status === 'ended') {
      await api.huddle.start(
        threadId,
        text,
        named.map((hat) => hat.id)
      );

      return;
    }

    const activeIds = new Set(current.members.filter((member) => member.status !== 'removed').map((member) => member.hatId));
    for (const hat of named) {
      if (!activeIds.has(hat.id)) {
        await api.huddle.add(threadId, hat.id);
      }
    }

    for (const member of current.members) {
      if (member.status !== 'removed' && named.some((hat) => hat.id === member.hatId)) {
        await api.huddle.tell(threadId, member.name, text);
      }
    }
  } catch (e) {
    notice.value = ipcErrorMessage(e);
  }
}

/** After a comment or reply is saved, each @Name of an active member hears it in the huddle and answers on the thread. */
export function mentionMembersInComment(threadId: string, commentId: number, text: string) {
  const members = (huddle.value?.members ?? []).filter((member) => member.status !== 'removed');
  for (const member of members) {
    if (!new RegExp(`@${member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text)) {
      continue;
    }

    api.huddle.mentionInComment(threadId, member.name, commentId).catch((e) => (notice.value = ipcErrorMessage(e)));
  }
}
