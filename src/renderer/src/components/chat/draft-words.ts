import { isShellTool } from '@/tool-kinds';
import { toolDrafts, type ToolDraft } from '@/tool-drafts';
import { categoryOf } from '../../../../shared/policy';
import { copy } from '../../../../themes/active';
import { toolMeta } from './tool-words';

/** What the interface says while the model writes a tool call. */

/** Shorter documents are written before a count would tell the user anything. */
const LONG_TEXT_CHARS = 1500;
const CHARS_PER_WORD = 6;
/** The count is a guess from the size of the call, so it moves in steps. */
const WORD_STEP = 50;

const isDocument = (name: string) => categoryOf(name) === 'artifact' || name === 'write_docx';

function draftedWords({ name, chars }: Pick<ToolDraft, 'name' | 'chars'>): string | undefined {
  if (!isDocument(name) || chars < LONG_TEXT_CHARS) {
    return undefined;
  }

  return copy.chat.drafts.words(Math.round(chars / CHARS_PER_WORD / WORD_STEP) * WORD_STEP);
}

function draftVerb({ name, subject }: Pick<ToolDraft, 'name' | 'subject'>): string {
  if (name === 'huddle_start') {
    return copy.chat.drafts.plan;
  }

  // The command does not run until it is whole, and perhaps approved.
  return isShellTool(name) ? copy.chat.drafts.command : toolMeta(name, subject ?? {}, true).label;
}

const NO_DRAFTS: ToolDraft[] = [];

/** The calls this chat's model has written or is writing, which have not started. */
export const draftsOf = (threadId: string | null | undefined): ToolDraft[] => (threadId && toolDrafts.value[threadId]) || NO_DRAFTS;

/** The one it is writing now, or undefined when it writes none. */
export const draftOf = (threadId: string | null | undefined): ToolDraft | undefined => draftsOf(threadId).at(-1);

/** "Hatching Security Reviewer", or "Editing the document · about 400 words". */
export function draftLabel(draft: Omit<ToolDraft, 'index'>): string {
  const words = draftedWords(draft);

  return words ? `${draftVerb(draft)} · ${words}` : draftVerb(draft);
}
