import { placeOf } from './state/library';
import { openPanes } from './state/pane-workspace';
import type { SideChatSource, SubmitResult } from '@mempengy/shared/ipc';
import type { Attachment } from '@mempengy/shared/attachments';
import { batch, signal } from '@preact/signals-react';
import type { AgentEvent, AskAnswer, Decision } from '@mempengy/shared/events';
import { foldItem, type ChatDelta } from '@mempengy/shared/session';
import { activeId, notice, refreshThreads, selectThread } from './state';
import { artifactTick, flushEditors } from './components/editor-state';
import { chatSlots } from './chat-slots';
import { loadJobs, onJobEvent } from './jobs';
import { addWritten, openTab } from './tabs';
import { isPaneShown, setPane } from './layout';
import { putState, stateOf, STREAMED_EVENTS } from './state/chat-states';

export { loadedStateOf, stateOf, states, statusOf } from './state/chat-states';
import { categoryOf } from '@mempengy/shared/policy';
import { emptyQueue, type Queue } from '@mempengy/shared/queue';
import { api, invokeAtPlace } from './api';
import { announceSend } from './chat-sends';
import { onConnectionChange } from './transport/connection-changes';
import {
  addPendingBubble,
  clearAwaitingRun,
  clearPendingBubbles,
  consumePendingBubbles,
  followSubmission,
  isPreparingSession,
  losePreparations,
  pendingBubblesOf,
  removePendingBubble,
  type PendingBubble
} from './session-progress';
import { clearToolDrafts, setWorkspaceStarting, updateWorkspaceProgress, setModelStatus, startDraftedCall, updateToolDraft } from './tool-drafts';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '@mempengy/themes/active';

/** The last delta applied to each chat's copy. Absent: no snapshot yet. */
const seqs = new Map<string, number>();
/** Chats whose snapshot is on its way, and the deltas that arrived meanwhile. */
const inflight = new Map<string, Promise<void>>();
const held = new Map<string, ChatDelta[]>();

/** Bumped when files may have changed on disk, so the Files tab refetches. */
export const filesTick = signal(0);

/** A section the agent is writing right now, shown in the editor before the tool call finishes. */
export const liveSections = signal<Record<string, { artifactId?: number; heading: string; markdown: string }>>({});

/** Fetch the chat's current state and carry on from there. Used for a first look, and whenever the copy cannot be trusted (a delta was missed). */
function sync(id: string, early: ChatDelta[] = []): Promise<void> {
  held.set(id, [...(held.get(id) ?? []), ...early]);
  const running = inflight.get(id);
  if (running) {
    return running;
  }

  const attach = (async () => {
    try {
      const snap = await api.chat.snapshot(id);
      const previousUsers = stateOf(id).blocks.filter((block) => block.kind === 'user');
      const nextUsers = snap.state.blocks.filter((block) => block.kind === 'user');
      seqs.set(id, snap.seq);
      batch(() => {
        if (nextUsers.length > previousUsers.length) {
          const addedIds = nextUsers.slice(previousUsers.length).map((block) => block.id);
          consumePendingBubbles(id, addedIds.length, addedIds, snap.state.status === 'idle');
        }

        if (snap.state.status !== 'idle') {
          clearAwaitingRun(id);
        }

        if (snap.state.status === 'stopped' || snap.state.status === 'error') {
          clearPendingBubbles(id);
        }

        putState(id, snap.state);
      });
      const later = (held.get(id) ?? []).filter((delta) => delta.seq > snap.seq).sort((left, right) => left.seq - right.seq);
      inflight.delete(id);
      held.delete(id);
      for (const delta of later) {
        onDelta(delta);
      }
    } finally {
      inflight.delete(id);
      held.delete(id);
    }
  })();
  inflight.set(id, attach);

  return attach;
}

/** A change to a chat, from the main process. Applied in order; if one is missing, the chat is fetched again. */
export function onDelta(delta: ChatDelta) {
  if (delta.item.kind === 'event' && delta.item.event.type === 'run_interrupted') {
    setWorkspaceStarting(delta.threadId, null);
    clearPendingBubbles(delta.threadId);

    return void sync(delta.threadId);
  }

  if (delta.transient) {
    return showTransient(delta);
  }

  if (inflight.has(delta.threadId)) {
    return void held.get(delta.threadId)?.push(delta);
  }

  const last = seqs.get(delta.threadId);
  if (last === undefined || delta.seq > last + 1) {
    return void sync(delta.threadId, [delta]);
  } // a chat not seen yet (its run is under way), or one we missed part of

  if (delta.seq <= last) {
    return;
  } // already in the snapshot

  seqs.set(delta.threadId, delta.seq);
  const id = delta.threadId;
  const nextState = foldItem(stateOf(id), delta.item, delta.at);
  batch(() => {
    if (delta.item.kind === 'user') {
      settleUserDelta(id, nextState);
    }

    if (delta.item.kind === 'event') {
      react(id, delta.item.event);
    }

    putState(id, nextState, delta.item.kind === 'event' && STREAMED_EVENTS.has(delta.item.event.type));
  });
  if (delta.item.kind === 'event' && (delta.item.event.type === 'run_end' || delta.item.event.type === 'error')) {
    void refreshThreads(placeOf(id));
  }
}

function settleUserDelta(id: string, nextState: ReturnType<typeof stateOf>) {
  const added = nextState.blocks.at(-1);
  consumePendingBubbles(id, 1, added?.kind === 'user' ? [added.id] : undefined, nextState.status === 'idle');
}

/** Things that are shown or acted on once and are not part of the transcript. */
function showTransient(delta: ChatDelta) {
  if (delta.item.kind === 'queue') {
    putState(delta.threadId, foldItem(stateOf(delta.threadId), delta.item, delta.at));

    return;
  }

  if (delta.item.kind !== 'event') {
    return;
  }

  const event = delta.item.event;
  if (event.type === 'title') {
    void refreshThreads(placeOf(delta.threadId));
  }

  chatSlots.onMoment?.(delta.threadId, event);
  if (event.type === 'model_status') {
    setModelStatus(delta.threadId, event);
    if (event.phase === 'sent' || event.phase === 'retry') {
      clearToolDrafts(delta.threadId);
    }
  }

  updateWorkspaceProgress(delta.threadId, event);

  if (event.type === 'tool_draft') {
    updateToolDraft(delta.threadId, { index: event.index, name: event.name, chars: event.chars, subject: event.subject });
  }

  if (event.type === 'artifact_draft') {
    liveSections.value = { ...liveSections.value, [delta.threadId]: event };
  }
}

/** Drops the lines that describe a call or a model request once it is over. */
function clearProgress(id: string, ev: AgentEvent) {
  const isRunOver = ev.type === 'run_end' || ev.type === 'error';
  if (ev.type === 'run_start' || isRunOver) {
    clearAwaitingRun(id);
  }

  if (ev.type === 'tool_start' && !ev.ns.length) {
    startDraftedCall(id, ev.call.name);
  }

  if (ev.type === 'tool_end' || isRunOver) {
    clearToolDrafts(id);
  }

  if (isRunOver) {
    setModelStatus(id, null);
    if ((ev.type === 'run_end' && ev.reason === 'stopped') || ev.type === 'error') {
      clearPendingBubbles(id);
    }
  }

  if ((ev.type === 'tool_end' || isRunOver) && liveSections.value[id]) {
    const { [id]: _, ...others } = liveSections.value;
    liveSections.value = others;
  }
}

/** Marks the file list and the artifact views stale after the events that can change them. */
function refreshViews(id: string, ev: AgentEvent) {
  // Approving the plan turns plan mode off in the main process, mid-run: fetch the chat list so the Plan toggle shows it at once, not at the end of the run.
  if (ev.type === 'tool_end' && ev.name === 'exit_plan') {
    void refreshThreads(placeOf(id));
  }

  if (ev.type === 'tool_end' || ev.type === 'run_end') {
    filesTick.value++;
  }

  if ((ev.type === 'tool_end' && categoryOf(ev.name) === 'artifact') || ev.type === 'run_end' || ev.type === 'artifact_changed') {
    artifactTick.value++;
  }
}

/** Opens what an event asks to be seen in the right pane. */
function revealInPane(id: string, ev: AgentEvent) {
  // A Word file the agent just wrote to the workspace opens in the pane. (Office artifacts open through the document list.)
  const written = ev.type === 'tool_end' && !ev.error ? ev.files?.find((file) => file.endsWith('.docx')) : undefined;
  if (written && addWritten(id, [{ kind: 'workspaceFile', id: written }], isPaneShown(id))) {
    setPane(id, true);
  }
}

/** What the rest of the interface does when a chat event goes by. */
function react(id: string, ev: AgentEvent) {
  clearProgress(id, ev);
  refreshViews(id, ev);
  revealInPane(id, ev);
  chatSlots.onEvent?.(id, ev);
}

// ---- Messages typed while the agent is busy. The main process keeps them, hands them to the run between steps, and sends what is left when it ends. ----
export const queueOf = (id: string | null): Queue => stateOf(id).queue ?? emptyQueue();

export async function sendNow(id: string | null, qid: string) {
  if (!id) {
    return;
  }

  const queued = queueOf(id).items.find((item) => item.id === qid);
  if (isPreparingSession(id)) {
    const bubble = queued ? addPendingBubble(id, { text: queued.text, attachments: queued.attachments, at: Date.now(), fromQueueId: qid }) : undefined;
    announceSend(id);
    try {
      const outcome = await api.queue.sendNow(id, qid);
      if (outcome !== 'sent' && bubble) {
        removePendingBubble(id, bubble.id);
      }

      if (outcome === 'missingModel') {
        notice.value = copy.chat.composer.needModelTitle;
      }

      return outcome;
    } catch (error) {
      if (bubble) {
        removePendingBubble(id, bubble.id);
      }

      throw error;
    }
  }

  const status = stateOf(id).status;
  if (status !== 'running' && status !== 'approval') {
    announceSend(id);
    const result: { outcome: 'sent' | 'missingModel' | 'missingMessage' } = { outcome: 'missingMessage' };
    const pending = queued ? { text: queued.text, attachments: queued.attachments, at: Date.now(), fromQueueId: qid } : undefined;
    await followSubmission(
      id,
      async () => {
        result.outcome = await api.queue.sendNow(id, qid);

        return result.outcome === 'sent' ? 'sent' : 'notSent';
      },
      pending
    );
    if (result.outcome === 'missingModel') {
      notice.value = copy.chat.composer.needModelTitle;
    }

    return result.outcome;
  }

  const outcome = await api.queue.sendNow(id, qid);
  if (outcome === 'missingModel') {
    notice.value = copy.chat.composer.needModelTitle;
  } else if (outcome === 'sent') {
    announceSend(id);
  }

  return outcome;
}

export const unqueue = (id: string | null, qid: string) => id && api.queue.remove(id, qid);
export const clearQueued = (id: string | null) => id && api.queue.clear(id);

export function resumeQueue(id: string | null) {
  if (!id) {
    return;
  }

  announceSend(id);

  return api.queue.resume(id);
}

export function connectAgent() {
  const offAgent = window.pengy?.on('chat:delta', onDelta);
  const offJobs = window.pengy?.on('jobs:event', onJobEvent);
  const attachCloud = (placeId: string) => {
    for (const pane of openPanes.peek()) {
      if (pane.threadId && placeOf(pane.threadId) === placeId) {
        void sync(pane.threadId).catch(() => undefined);
      }
    }

    void invokeAtPlace(placeId, 'chat:attach')
      .then((result) => {
        for (const chat of result) {
          void sync(chat.threadId);
        }
      })
      .catch(() => undefined);
  };

  const offPlaces = window.pengy?.on('places:status', ({ placeId, status }) => {
    if (status === 'connected') {
      attachCloud(placeId);
    } else {
      losePreparations((threadId) => placeOf(threadId) === placeId);
    }
  });
  if (window.pengy?.surface === 'electron') {
    void api.places
      .list()
      .then((hosts) => hosts.forEach((host) => attachCloud(host.id)))
      .catch(() => undefined);
  }

  const reattach = () => {
    void api.chat.attach().then((live) => live.forEach((chat) => void sync(chat.threadId)));
    if (activeId.value) {
      void sync(activeId.value);
    }
  };

  // Listening first, then attaching: runs already under way (the page was reloaded) are loaded and carry on live.
  void api.chat.attach().then((live) => live.forEach((chat) => void ensureLoaded(chat.threadId)));
  const offConnection = onConnectionChange({ onLost: () => losePreparations(), onRestored: reattach });

  return () => {
    offConnection();
    offAgent?.();
    offPlaces?.();

    return offJobs?.();
  };
}

export async function ensureLoaded(id: string) {
  if (inflight.has(id)) {
    return inflight.get(id);
  }

  if (seqs.has(id)) {
    return;
  }

  void loadJobs(id);
  await sync(id);
}

/** A request the interface makes in the user's name, to the open chat. What the user writes in the composer goes through `submitMessage`. */
export async function sendMessage(text: string) {
  if (activeId.value) {
    await sendThreadMessage(activeId.value, text);
  }
}

/** What the user wrote to a chat. The main process decides who gets it and when. */
export async function submitMessage(id: string, text: string, attachments: Attachment[] = [], existingBubble?: PendingBubble): Promise<SubmitResult> {
  announceSend(id);
  try {
    await flushEditors(); // whoever reads it must see what the user just typed in a document
  } catch (error) {
    if (existingBubble) {
      removePendingBubble(id, existingBubble.id);
    }

    throw error;
  }

  const status = stateOf(id).status;
  const isStartingOrBusy = isPreparingSession(id) || status === 'running' || status === 'approval';
  if (isStartingOrBusy && existingBubble) {
    removePendingBubble(id, existingBubble.id);
  }

  const outcome = isStartingOrBusy
    ? await api.chat.submit(id, text, attachments)
    : await followSubmission(id, () => api.chat.submit(id, text, attachments), existingBubble ?? { text, attachments, at: Date.now() });
  void refreshThreads(placeOf(id)); // first message renames the thread

  return outcome;
}

/** Retries the pending user message whose session failed to start. */
export async function retryPendingSubmission(id: string | null): Promise<boolean> {
  if (!id) {
    return false;
  }

  const [first] = pendingBubblesOf(id);
  if (!first) {
    return false;
  }

  removePendingBubble(id, first.id);
  if (first.fromQueueId) {
    await sendNow(id, first.fromQueueId);

    return true;
  }

  await submitMessage(id, first.text, first.attachments);

  return true;
}

export async function sendThreadMessage(id: string, text: string, attachments: Attachment[] = []) {
  if (!text.trim() && !attachments.length) {
    return;
  }

  announceSend(id);
  await flushEditors(); // the agent must see what the user just typed
  await api.agent.send(id, text.trim(), attachments); // the chat shows the message once the main process confirms it
  void refreshThreads(placeOf(id)); // first message renames the thread
}

/** Stop the run. At an approval prompt the run is paused, so reject the pending calls and stop before it goes on. */
export async function stopRun(id: string | null) {
  if (!id) {
    return;
  }

  clearPendingBubbles(id);
  chatSlots.onStop?.(id);

  return stopThread(id);
}

/** The main process lets go of anything the run is waiting on, then stops it. */
export const stopThread = (id: string) => api.agent.stop(id);

export async function answerThreadQuestions(threadId: string | null, callId: string, answers: AskAnswer[] | null) {
  if (threadId) {
    await api.agent.answer(threadId, callId, answers);
  }
}

export async function decideThread(threadId: string | null, decisions: Decision[]) {
  if (threadId) {
    await api.agent.resume(threadId, decisions);
  }
}

export async function createSideChat(parentId: string, source: SideChatSource, userIndex?: number) {
  try {
    if (['running', 'approval'].includes(stateOf(parentId).status)) {
      throw new Error(copy.app.sideChatWait);
    }

    await flushEditors();
    const child = await api.threads.createSideChat(parentId, userIndex, source);
    await refreshThreads(placeOf(parentId));
    await ensureLoaded(child.id);
    openTab(parentId, { kind: 'sideChats' }, false);
    openTab(parentId, { kind: 'sideChat', id: child.id, title: child.title });
    setPane(parentId, true);

    return child;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return null;
  }
}

/** Fetch a thread's state again, replacing the copy. */
export const reloadThread = (id: string) => sync(id);

/** Rewind a thread to right before the given user message (0-based), returning its text and attachments for editing. */
export async function rewindTo(threadId: string, userIndex: number, restoreFiles = false): Promise<{ text: string; attachments?: Attachment[] } | null> {
  try {
    const result = await api.threads.rewind(threadId, userIndex, restoreFiles);
    await reloadThread(threadId);
    chatSlots.onRewound?.(threadId);
    void refreshThreads(placeOf(threadId));
    filesTick.value++;

    return result;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return null;
  }
}

/** Fork a conversation (either the whole thread or up to the end of a specific user turn) and switch to it. */
export async function forkThread(threadId: string, userIndex?: number) {
  try {
    const forked = await api.threads.fork(threadId, userIndex);
    await refreshThreads(placeOf(threadId));
    await selectThread(forked.id);

    return forked;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return null;
  }
}
