import { useEffect } from 'preact/hooks';
import { chatSlots, type MentionEntry } from '@/chat-slots';
import { applyMention, mentionQuery } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { personaName, settings } from '../../state';

const useNoEntries = (): MentionEntry[] => [];
/** The slots are filled before the first render, so this is the same hook on every one. */
const useExperts: NonNullable<typeof chatSlots.useMentions> = (...typed) => (chatSlots.useMentions ?? useNoEntries)(...typed);

export const PERSONA_ENTRY_ID = 'persona';

/** The chat's agent as a choice for the @ word at the end of the text, when its name matches. */
function personaEntries(text: string): MentionEntry[] {
  const query = mentionQuery(text);
  const name = personaName();
  if (query === null || !name.toLowerCase().startsWith(query.toLowerCase())) {
    return [];
  }

  return [{ id: PERSONA_ENTRY_ID, group: copy.editor.comments.mentionPersona, name, hint: '', applyTo: (draft) => applyMention(draft, name) }];
}

/** Who the @ word of the message box may name: the chat's agent, with the huddle on, then the experts. */
export function useComposerMentions(draft: string, isSlashing: boolean, isSlashMenuOpen: boolean): MentionEntry[] {
  const experts = useExperts(draft, isSlashing, isSlashMenuOpen);
  // With the huddle off every message is the agent's, so naming it would change nothing.
  const isOffered = !isSlashing && !isSlashMenuOpen && !!settings.value?.huddleEnabled;

  return isOffered ? [...personaEntries(draft), ...experts] : experts;
}

/** Who the @ word before the cursor may name: the chat's agent, then, with the huddle on, the experts. */
export function useMentionEntries(beforeCursor: string): MentionEntry[] {
  const experts = useExperts(beforeCursor, false, false);
  if (mentionQuery(beforeCursor) === null) {
    return [];
  }

  return [...personaEntries(beforeCursor), ...(settings.value?.huddleEnabled ? experts : [])];
}

/** Every name a comment may mention, the agent's first. */
export function useMentionNames(): string[] {
  useEffect(() => chatSlots.members?.loadNames(), []);

  return [personaName(), ...(settings.value?.huddleEnabled ? (chatSlots.members?.allNames() ?? []) : [])];
}
