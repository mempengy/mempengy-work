import { isShellTool } from '@/tool-kinds';
import { toolDrafts, type ToolDraft } from '@/tool-drafts';
import { copy } from '../../../../themes/active';
import { chatSlots } from '../../chat-slots';
import { toolMeta } from './tool-words';

/** What the interface says while the model writes a tool call. */

/** "Hatching Security Reviewer". It changes only when the subject becomes known, so the line stays still while a long call is written. */
export function draftLabel({ name, subject }: Pick<ToolDraft, 'name' | 'subject'>): string {
  const featureLabel = chatSlots.draftLabels?.[name];
  if (featureLabel) {
    return featureLabel;
  }

  // The command does not run until it is whole, and perhaps approved.
  return isShellTool(name) ? copy.chat.drafts.command : toolMeta(name, subject ?? {}, true).label;
}

const NO_DRAFTS: ToolDraft[] = [];

/** The calls this chat's model has written or is writing, which have not started. */
export const draftsOf = (threadId: string | null | undefined): ToolDraft[] => (threadId && toolDrafts.value[threadId]) || NO_DRAFTS;

/** The one it is writing now, or undefined when it writes none. */
export const draftOf = (threadId: string | null | undefined): ToolDraft | undefined => draftsOf(threadId).at(-1);
