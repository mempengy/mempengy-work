import { useEffect } from 'preact/hooks';
import { chatSlots, type MentionEntry } from '@/chat-slots';
import { applyMention, mentionQuery } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { personaName, settings } from '../../state';

const useNoEntries = (): MentionEntry[] => [];

/** Who the @ word before the cursor may name: the chat's agent, then, with the huddle on, the experts. */
export function useMentionEntries(beforeCursor: string): MentionEntry[] {
  // The slots are filled before the first render, so this is the same hook on every one.
  const experts = (chatSlots.useMentions ?? useNoEntries)(beforeCursor, false, false);
  const query = mentionQuery(beforeCursor);
  if (query === null) {
    return [];
  }

  const name = personaName();
  const persona: MentionEntry[] = name.toLowerCase().startsWith(query.toLowerCase())
    ? [{ id: 'persona', group: copy.editor.comments.mentionPersona, name, hint: '', applyTo: (text) => applyMention(text, name) }]
    : [];

  return [...persona, ...(settings.value?.huddleEnabled ? experts : [])];
}

/** Every name a comment may mention, the agent's first. */
export function useMentionNames(): string[] {
  useEffect(() => chatSlots.members?.loadNames(), []);

  return [personaName(), ...(settings.value?.huddleEnabled ? (chatSlots.members?.allNames() ?? []) : [])];
}
