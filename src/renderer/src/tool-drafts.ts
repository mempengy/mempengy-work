import { signal } from '@preact/signals';

/** `subject`: the arguments that say what the call is about, such as a file or a title, once they are whole. */
export interface ToolDraft {
  name: string;
  chars: number;
  subject?: Record<string, string>;
}

/** The tool call each chat's model is writing right now, before it starts. A long one takes minutes and has no block until it is whole. */
export const toolDrafts = signal<Record<string, ToolDraft>>({});

export function setToolDraft(threadId: string, draft: ToolDraft | null) {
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
