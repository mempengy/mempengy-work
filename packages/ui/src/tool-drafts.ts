import type { AgentEvent } from '@mempengy/shared/events';
import { signal } from '@preact/signals-react';

/** A call the model is writing, or has written and not run yet. */
export interface ToolDraft {
  /** Its place in the model's message. */
  index: number;
  name: string;
  chars: number;
  /** The arguments that say what the call is about, such as a file or a title, once they are whole. */
  subject?: Record<string, string>;
}

/** The tool calls of the message each chat's model is writing. None of them runs, or has a block, until the message is whole. */
export const toolDrafts = signal<Record<string, ToolDraft[]>>({});

function setDrafts(threadId: string, drafts: ToolDraft[]) {
  const { [threadId]: current, ...others } = toolDrafts.value;
  if (current || drafts.length) {
    toolDrafts.value = drafts.length ? { ...others, [threadId]: drafts } : others;
  }
}

/** A call has just begun or has grown. One that begins takes the place of any at or after it, left by a message that was cut off. */
export function updateToolDraft(threadId: string, draft: ToolDraft) {
  const drafts = toolDrafts.value[threadId] ?? [];
  const isKept = (other: ToolDraft) => (draft.chars === 0 ? other.index < draft.index : other.index !== draft.index);
  setDrafts(
    threadId,
    [...drafts.filter(isKept), draft].sort((left, right) => left.index - right.index)
  );
}

/** A call has started, so its block stands for it now. */
export function startDraftedCall(threadId: string, name: string) {
  const drafts = toolDrafts.value[threadId] ?? [];
  const started = drafts.find((draft) => draft.name === name);
  setDrafts(
    threadId,
    drafts.filter((draft) => draft !== started)
  );
}

export const clearToolDrafts = (threadId: string) => setDrafts(threadId, []);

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

/** A computer being started for a chat's call, so the person sees a wait that would otherwise look like a hang. Gone once it has started or failed. */
export const workspaceStarting = signal<Record<string, { at: number; phase?: 'session' | 'project' | 'restoring' | 'failed'; name?: string }>>({});

export function updateWorkspaceProgress(threadId: string, event: AgentEvent) {
  if (event.type === 'workspace_status') {
    if (event.phase === 'starting' || event.phase === 'ready') {
      setWorkspaceStarting(threadId, event.phase === 'starting' ? event.at : null);
    } else {
      showPreparation(threadId, event.phase, event.at, event.detail);
    }
  }

  if (event.type === 'run_end' || event.type === 'error') {
    setWorkspaceStarting(threadId, null);
  }
}

export function showPreparation(threadId: string, phase: 'session' | 'project' | 'restoring' | 'failed', at: number, name?: string) {
  const previous = workspaceStarting.value[threadId];
  const startedAt = previous && previous.phase !== 'failed' ? previous.at : at;
  workspaceStarting.value = { ...workspaceStarting.value, [threadId]: { at: startedAt, phase, name } };
}

export function setWorkspaceStarting(threadId: string, at: number | null) {
  const isStarting = threadId in workspaceStarting.value;
  if (at === null && !isStarting) {
    return;
  }

  const next = { ...workspaceStarting.value };
  if (at === null) {
    delete next[threadId];
  } else {
    next[threadId] = { at };
  }

  workspaceStarting.value = next;
}
