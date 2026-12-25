import { useEffect } from 'preact/hooks';
import { chatSlots, type MentionEntry } from '@/chat-slots';
import { applyMention, mentionQuery } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { personaName } from '../../state';

const useNoEntries = (): MentionEntry[] => [];
/** The slots are filled before the first render, so this is the same hook on every one. */
const useFeatureMentions: NonNullable<typeof chatSlots.useMentions> = (...typed) => (chatSlots.useMentions ?? useNoEntries)(...typed);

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

/** Who the @ word of the message box may name: the chat's agent, when a feature has other members, then those members. */
export function useComposerMentions(draft: string, isSlashing: boolean, isSlashMenuOpen: boolean): MentionEntry[] {
  const members = useFeatureMentions(draft, isSlashing, isSlashMenuOpen);
  // With no other members every message is the agent's, so naming it would change nothing.
  const isOffered = !isSlashing && !isSlashMenuOpen && !!chatSlots.agents?.isEnabled();

  return isOffered ? [...personaEntries(draft), ...members] : members;
}

/**
 * Who the @ word before the cursor may name: the chat's agent, then the members a feature has, when it is on.
 * `isPersonaOnly` leaves the members out, for a place where only the agent can be asked, such as a code review.
 */
export function useMentionEntries(beforeCursor: string, isPersonaOnly = false): MentionEntry[] {
  const members = useFeatureMentions(beforeCursor, false, false);
  if (mentionQuery(beforeCursor) === null) {
    return [];
  }

  return [...personaEntries(beforeCursor), ...(chatSlots.agents?.isEnabled() && !isPersonaOnly ? members : [])];
}

/** Every name a comment may mention, the agent's first. */
export function useMentionNames(): string[] {
  useEffect(() => chatSlots.agents?.loadNames(), []);

  return [personaName(), ...(chatSlots.agents?.isEnabled() ? chatSlots.agents.allNames() : [])];
}
