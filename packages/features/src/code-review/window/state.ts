import { signal } from '@preact/signals';
import { contribClient, ipcErrorMessage, notice, onContribEvent } from '@mempengy/feature-api/renderer';
import type {
  AuthFlowStart,
  CodeReviewConfigView,
  CommentThread,
  DiffLayout,
  LoadedReview,
  PrivateNote,
  ReviewRun,
  ReviewSkillItem,
  ReviewSource
} from '@mempengy/shared/features/code-review/common/types';
import { codeReviewContract } from '@mempengy/shared/features/code-review/shared';
import { forgetAsyncLists } from './useAsyncList';

export const reviewApi = contribClient(codeReviewContract);

export const reviewConfig = signal<CodeReviewConfigView | null>(null);
export const activeReview = signal<LoadedReview | null>(null);
export const reviewLoading = signal(false);
/** The tabs on the home page: the merged inbox, then one per place a review can come from. */
export type HomeTab = 'inbox' | ReviewSource;

export const reviewSourceTab = signal<HomeTab>('inbox');
/** The repository folder reviews are read from locally: picked on the Local tab, and passed along when a remote review opens. */
export const reviewRepoFolder = signal('');
/** Which review is opening right now, so only its row shows a spinner. */
export const openingReviewKey = signal<string | null>(null);
export const availableSkills = signal<ReviewSkillItem[]>([]);

export interface LiveProgressState {
  runId: string;
  sessionId: string;
  analyzedFiles: number;
  totalFiles: number;
  currentFile?: string;
  phase: 'syncing' | 'starting' | 'checking' | 'synthesizing';
  findingIds: string[];
}

export const liveProgress = signal<LiveProgressState | null>(null);
/** The file the reader is at. A signal of its own so a scroll that crosses into the next file redraws the side panel, not the diff. */
export const activeFilePath = signal<string | null>(null);
/** The element the diff scrolls in, for cards that wait until they are near it to draw their lines. */
export const diffScrollRoot = signal<HTMLElement | null>(null);
export const streamingNoteDeltas = signal<Record<string, string>>({});
export const activeAuthFlow = signal<{ provider: 'github' | 'gitlab'; serverId?: string; flow: AuthFlowStart } | null>(null);
export const authFlowError = signal<string | null>(null);

/** Draft reply box promoted from a standalone AI finding or opened via '+' on a line, keyed by id so it is undoable via Cancel. */
export interface PendingDraftBox {
  id: string;
  filePath: string;
  side: 'old' | 'new';
  line: number;
  fromNoteId?: string;
  initialBody: string;
  initialMode: 'public' | 'private';
}

export const pendingDraftBoxes = signal<PendingDraftBox[]>([]);
export const closingDraftIds = signal<ReadonlySet<string>>(new Set());
const DRAFT_CLOSE_MS = 200;

/** An answer the agent is working on, so the place it will appear can show that it is coming. */
export interface PendingAnswer {
  /** Where the answer lands: `thread:<id>` for a thread, `note:<id>` for the replies under a finding. */
  key: string;
  sessionId: string;
  runId?: string;
  /** The note being written, known once its first words arrive. */
  noteId?: string;
}

export const pendingAnswers = signal<PendingAnswer[]>([]);
const ANSWER_GIVE_UP_MS = 120_000;

function removePendingAnswers(matches: (answer: PendingAnswer) => boolean): void {
  const next = pendingAnswers.value.filter((answer) => !matches(answer));
  if (next.length !== pendingAnswers.value.length) {
    pendingAnswers.value = next;
  }
}

const lastErrorAt = new Map<string, number>();
const ERROR_RACE_MS = 2000;

export function addPendingAnswer(answer: PendingAnswer): void {
  // A run that fails at once, such as with no model set up, reports its error before the reply to the question gets back here.
  if (Date.now() - (lastErrorAt.get(answer.sessionId) ?? 0) < ERROR_RACE_MS) {
    return;
  }

  pendingAnswers.value = [...pendingAnswers.value.filter((entry) => entry.key !== answer.key), answer];
  // If the answer never comes and no error does either, the indicator must not stay forever.
  setTimeout(() => removePendingAnswers((entry) => entry === answer), ANSWER_GIVE_UP_MS);
}

const draftBodies = new Map<string, string>();

export function rememberDraftBody(id: string, body: string): void {
  draftBodies.set(id, body);
}

export function forgetDraftBody(id: string): void {
  draftBodies.delete(id);
}

/** Asks a collapsed file card to open, so a jump to a finding inside a viewed file lands on something visible. */
export const revealRequest = signal<{ filePath: string; token: number } | null>(null);

export function requestFileReveal(filePath: string): void {
  revealRequest.value = { filePath, token: Date.now() };
}

const queuedDeltas: Record<string, string> = {};
let isFlushScheduled = false;

/** Tokens arrive many times a second. They are joined and shown once per frame, so a long answer is not drawn a hundred times a second. */
function queueNoteDelta(noteId: string, delta: string): void {
  queuedDeltas[noteId] = (queuedDeltas[noteId] ?? '') + delta;
  if (isFlushScheduled) {
    return;
  }

  isFlushScheduled = true;
  requestAnimationFrame(() => {
    isFlushScheduled = false;
    const next = { ...streamingNoteDeltas.value };
    for (const [id, text] of Object.entries(queuedDeltas)) {
      next[id] = (next[id] ?? '') + text;
      delete queuedDeltas[id];
    }

    streamingNoteDeltas.value = next;
  });
}

let isConnected = false;

export function isCodeReviewBusy(): boolean {
  return liveProgress.value !== null;
}

export function ensureReviewEventsConnected(): void {
  if (isConnected) {
    return;
  }

  isConnected = true;

  onContribEvent(codeReviewContract, 'authState', (event) => {
    // Who is signed in changed, so what was listed for them is no longer right.
    forgetAsyncLists();
    if (event.error) {
      authFlowError.value = event.error;
    } else if (event.status.isConnected) {
      activeAuthFlow.value = null;
      authFlowError.value = null;
    }

    void refreshConfig();
  });

  onContribEvent(codeReviewContract, 'noteChunk', (event) => {
    pendingAnswers.value = pendingAnswers.value.map((answer) =>
      answer.runId === event.runId && !answer.noteId ? { ...answer, noteId: event.noteId } : answer
    );
    queueNoteDelta(event.noteId, event.delta);
  });

  onContribEvent(codeReviewContract, 'noteDone', (event) => {
    removePendingAnswers((answer) => answer.runId === event.runId);
    delete queuedDeltas[event.note.id];
    const nextDeltas = { ...streamingNoteDeltas.value };
    delete nextDeltas[event.note.id];
    streamingNoteDeltas.value = nextDeltas;

    const current = activeReview.value;
    if (!current || current.session.id !== event.sessionId) {
      return;
    }

    const exists = current.privateNotes.some((note) => note.id === event.note.id);
    const nextNotes = exists ? current.privateNotes.map((note) => (note.id === event.note.id ? event.note : note)) : [...current.privateNotes, event.note];
    activeReview.value = { ...current, privateNotes: nextNotes };
  });

  onContribEvent(codeReviewContract, 'localCommentAdded', (event) => {
    removePendingAnswers((answer) => answer.key === `thread:${event.threadId}`);
    const current = activeReview.value;
    if (!current || current.session.id !== event.sessionId) {
      return;
    }

    const nextThreads = current.threads.map((thread) => (thread.id === event.threadId ? event.thread : thread));
    activeReview.value = { ...current, threads: nextThreads };
  });

  onContribEvent(codeReviewContract, 'reviewProgress', (event) => {
    const prev = liveProgress.value;
    liveProgress.value = {
      runId: event.runId,
      sessionId: event.sessionId,
      analyzedFiles: event.analyzedFiles,
      totalFiles: event.totalFiles,
      currentFile: event.currentFile,
      phase: event.phase,
      findingIds: prev && prev.runId === event.runId ? prev.findingIds : []
    };
  });

  onContribEvent(codeReviewContract, 'reviewFinding', (event) => {
    const current = activeReview.value;
    if (current && current.session.id === event.sessionId) {
      activeReview.value = { ...current, privateNotes: [...current.privateNotes, event.note] };
    }

    const prog = liveProgress.value;
    if (prog && prog.runId === event.runId) {
      liveProgress.value = { ...prog, findingIds: [...prog.findingIds, event.note.id] };
    }
  });

  onContribEvent(codeReviewContract, 'reviewDone', (event) => {
    if (liveProgress.value?.runId === event.runId) {
      liveProgress.value = null;
    }

    const current = activeReview.value;
    if (current && current.session.id === event.sessionId) {
      activeReview.value = { ...current, latestRun: event.run };
    }
  });

  onContribEvent(codeReviewContract, 'runError', (event) => {
    lastErrorAt.set(event.sessionId, Date.now());
    removePendingAnswers((answer) => answer.runId === event.runId || (answer.runId === undefined && answer.sessionId === event.sessionId));
    if (liveProgress.value?.runId === event.runId) {
      liveProgress.value = null;
    }

    notice.value = event.message;
  });

  onContribEvent(codeReviewContract, 'reviewLinked', (event) => {
    const current = activeReview.value;
    if (current && current.session.id === event.previousSessionId) {
      activeReview.value = event.review;
    }
  });

  onContribEvent(codeReviewContract, 'reviewPullHint', (event) => {
    const current = activeReview.value;
    if (current && current.session.id === event.sessionId) {
      activeReview.value = { ...current, linkedPullHint: event.hint };
    }
  });
}

export async function refreshConfig(): Promise<CodeReviewConfigView | null> {
  try {
    const config = await reviewApi.getConfig();
    reviewConfig.value = config;

    return config;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return null;
  }
}

export async function updateReviewPreferences(patch: {
  diffLayout?: DiffLayout;
  showPrivateNotes?: boolean;
  reviewModel?: string | null;
  reviewSkillIds?: string[];
}): Promise<void> {
  try {
    reviewConfig.value = await reviewApi.setPreferences(patch);
  } catch (e) {
    notice.value = ipcErrorMessage(e);
  }
}

export async function loadReviewSkills(repoPath?: string | null): Promise<void> {
  try {
    availableSkills.value = (await reviewApi.listSkills(repoPath ?? null)) ?? [];
  } catch {
    availableSkills.value = [];
  }
}

export function replaceThread(updated: CommentThread): void {
  const current = activeReview.value;
  if (!current) {
    return;
  }

  const exists = current.threads.some((thread) => thread.id === updated.id);
  activeReview.value = {
    ...current,
    threads: exists ? current.threads.map((thread) => (thread.id === updated.id ? updated : thread)) : [...current.threads, updated]
  };
}

export function removeCommentFromState(threadId: string, commentId: string, threadDeleted: boolean): void {
  const current = activeReview.value;
  if (!current) {
    return;
  }

  const nextThreads = threadDeleted
    ? current.threads.filter((thread) => thread.id !== threadId)
    : current.threads.map((thread) =>
        thread.id === threadId ? { ...thread, comments: thread.comments.filter((comment) => comment.id !== commentId) } : thread
      );
  activeReview.value = { ...current, threads: nextThreads };
}

export function appendPrivateNote(note: PrivateNote): void {
  const current = activeReview.value;
  if (!current) {
    return;
  }

  activeReview.value = { ...current, privateNotes: [...current.privateNotes, note] };
}

export function removePrivateNote(noteId: string): void {
  const current = activeReview.value;
  if (!current) {
    return;
  }

  activeReview.value = { ...current, privateNotes: current.privateNotes.filter((note) => note.id !== noteId) };
}

export function removePrivateNotes(noteIds: ReadonlySet<string>): void {
  const current = activeReview.value;
  if (!current || noteIds.size === 0) {
    return;
  }

  activeReview.value = { ...current, privateNotes: current.privateNotes.filter((note) => !noteIds.has(note.id)) };
}

export function setLatestRun(run: ReviewRun | null): void {
  const current = activeReview.value;
  if (!current) {
    return;
  }

  activeReview.value = { ...current, latestRun: run };
}

export function openPendingDraftBox(box: PendingDraftBox): void {
  const existing = pendingDraftBoxes.value.find(
    (entry) =>
      (box.fromNoteId && entry.fromNoteId === box.fromNoteId) ||
      (!box.fromNoteId && entry.filePath === box.filePath && entry.side === box.side && entry.line === box.line)
  );
  if (existing) {
    return;
  }

  pendingDraftBoxes.value = [...pendingDraftBoxes.value, box];
}

/** The + on a line: opens a comment box there, or closes it again (with animation) when it is still empty. A box with words in it is kept. */
export function toggleLineDraft(box: PendingDraftBox): void {
  const existing = pendingDraftBoxes
    .peek()
    .find((entry) => !entry.fromNoteId && entry.filePath === box.filePath && entry.side === box.side && entry.line === box.line);
  if (!existing) {
    openPendingDraftBox(box);
  } else if (!(draftBodies.get(existing.id) ?? '').trim()) {
    requestClosePendingDraftBox(existing.id);
  }
}

export function requestClosePendingDraftBox(id: string): void {
  if (closingDraftIds.peek().has(id)) {
    return;
  }

  const nextClosing = new Set(closingDraftIds.peek());
  nextClosing.add(id);
  closingDraftIds.value = nextClosing;
  setTimeout(() => closePendingDraftBox(id), DRAFT_CLOSE_MS);
}

export function closePendingDraftBox(id: string): void {
  pendingDraftBoxes.value = pendingDraftBoxes.value.filter((entry) => entry.id !== id);
  if (closingDraftIds.peek().has(id)) {
    const nextClosing = new Set(closingDraftIds.peek());
    nextClosing.delete(id);
    closingDraftIds.value = nextClosing;
  }
}
