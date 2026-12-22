import { signal } from '@preact/signals';
import { copy } from '../../themes/active';

/** The tool call each chat's model is writing right now, before it starts. A long one takes minutes and has no block until it is whole. */
export const toolDrafts = signal<Record<string, { name: string; chars: number }>>({});

export function setToolDraft(threadId: string, draft: { name: string; chars: number } | null) {
  const cur = toolDrafts.value;
  if (!draft && !(threadId in cur)) {
    return;
  }

  const next = { ...cur };
  if (draft) {
    next[threadId] = draft;
  } else {
    delete next[threadId];
  }

  toolDrafts.value = next;
}

const size = (chars: number) => (chars >= 1000 ? copy.chat.drafts.kChars((chars / 1000).toFixed(1)) : copy.chat.drafts.chars(chars));

/** What the thinking row says while these tools are being written, where "Writing <tool name>" would read oddly. */
const DRAFT_VERBS: Record<string, string> = { huddle_hatch: copy.chat.tools.huddle_hatch.doing, huddle_start: copy.chat.drafts.plan };

/** "Writing artifact edit · 12.4k characters" for the thinking row, or null when nothing is being written. */
export function draftLabel(threadId: string | null): string | null {
  const drafts = threadId ? toolDrafts.value[threadId] : undefined;
  if (!drafts) {
    return null;
  }

  return `${DRAFT_VERBS[drafts.name] ?? copy.chat.drafts.writing(drafts.name.replace(/_/g, ' '))}${drafts.chars > 0 ? ` · ${size(drafts.chars)}` : ''}`;
}

/** Where each chat's current model call is, from the provider layer. Tells a slow first token from a retry or an error. */
export type ModelStatus = { phase: 'sent' | 'streaming' | 'retry' | 'failed' | 'done'; detail?: string; at: number };
export const modelStatus = signal<Record<string, ModelStatus>>({});

export function setModelStatus(threadId: string, st: ModelStatus | null) {
  if (!st && !(threadId in modelStatus.value)) {
    return;
  }

  const next = { ...modelStatus.value };
  if (st) {
    next[threadId] = st;
  } else {
    delete next[threadId];
  }

  modelStatus.value = next;
}
