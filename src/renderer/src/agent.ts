import type { HuddleInfo, SideChatSource } from '../../shared/ipc';
import type { Attachment } from '../../shared/attachments';
import { signal } from '@preact/signals';
import type { AgentEvent, AskAnswer, Decision } from '../../shared/events';
import { foldItem, type ChatDelta } from '../../shared/session';
import { activeId, materializeDraftThread, notice, refreshThreads, selectThread } from './state';
import { releasePending } from './attachments';
import { artifactTick, flushEditors } from './components/editor-state';
import { huddle, replying } from './huddle/state';
import { loadHuddle, loadMemberNames } from './huddle/api';
import { onBrowserEvent } from './browser';
import { loadJobs, onJobEvent } from './jobs';
import { openTab } from './tabs';
import { setPane } from './layout';
import { emptyState, type TState } from '../../shared/transcript';
import { categoryOf } from '../../shared/policy';
import { MAX_QUEUED, emptyQueue, type Queue } from '../../shared/queue';
import { api } from './api';
import { setModelStatus, setToolDraft } from './tool-drafts';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../themes/active';

/**
 * Per-thread transcript state. The main process owns it: this is a copy, made from a snapshot and kept current by the
 * deltas that follow. It can be thrown away at any time (a reload does) and fetched again.
 */
export const states = signal<Record<string, TState>>({});

const put = (id: string, next: TState) => (states.value = { ...states.value, [id]: next });

export const stateOf = (id: string | null) => (id && states.value[id]) || emptyState();

/** The last delta applied to each chat's copy. Absent: no snapshot yet. */
const seqs = new Map<string, number>();
/** Chats whose snapshot is on its way, and the deltas that arrived meanwhile. */
const inflight = new Map<string, Promise<void>>();
const held = new Map<string, ChatDelta[]>();

/** Bumped when files may have changed on disk, so the Files tab refetches. */
export const filesTick = signal(0);

/** A section the agent is writing right now, shown in the editor before the tool call finishes. */
export const draft = signal<{ threadId: string; artifactId?: number; heading: string; markdown: string } | null>(null);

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
      seqs.set(id, snap.seq);
      put(id, snap.state);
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
  if (delta.item.kind === 'event') {
    react(id, delta.item.event);
  }

  put(id, foldItem(stateOf(id), delta.item, delta.at));
  if (delta.item.kind === 'event' && (delta.item.event.type === 'run_end' || delta.item.event.type === 'error')) {
    void refreshThreads();
  }
}

/** The roster changed. */
function onHuddleState(id: string, huddleState: HuddleInfo | null) {
  if (activeId.value !== id) {
    return;
  } // another chat is open: its roster is loaded when it opens

  huddle.value = huddleState;
  void refreshThreads(); // starting a huddle turns huddle mode off
  void loadMemberNames(id);
}

/** Things that are shown or acted on once and are not part of the transcript. */
function showTransient(delta: ChatDelta) {
  if (delta.item.kind !== 'event') {
    return;
  }

  const ev = delta.item.event;
  if (ev.type === 'title') {
    void refreshThreads();
  }

  if (ev.type === 'huddle_state') {
    onHuddleState(delta.threadId, ev.huddle);
  }

  if (ev.type === 'huddle_replying' && activeId.value === delta.threadId) {
    replying.value = ev.names;
  }

  if (ev.type === 'model_status') {
    setModelStatus(delta.threadId, ev);
  }

  if (ev.type === 'tool_draft') {
    setToolDraft(delta.threadId, { name: ev.name, chars: ev.chars });
  }

  if (ev.type === 'artifact_draft') {
    draft.value = { threadId: delta.threadId, ...ev };
  }
}

/** Drops the lines that describe a call or a model request once it is over. */
function clearProgress(id: string, ev: AgentEvent) {
  const isRunOver = ev.type === 'run_end' || ev.type === 'error';
  if (ev.type === 'tool_start' || ev.type === 'tool_end' || isRunOver) {
    setToolDraft(id, null);
  }

  if (isRunOver) {
    setModelStatus(id, null);
  }

  if (ev.type === 'tool_end' || isRunOver) {
    draft.value = null;
  }
}

/** Marks the file list and the artifact views stale after the events that can change them. */
function refreshViews(ev: AgentEvent) {
  // Approving the plan turns plan mode off in the main process, mid-run: fetch the chat list so the Plan toggle shows it at once, not at the end of the run.
  if (ev.type === 'tool_end' && ev.name === 'exit_plan') {
    void refreshThreads();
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
  // A huddle just started: its experts open in the right pane, so the user sees them join.
  if (ev.type === 'huddle_marker' && ev.at === 'start') {
    openTab(id, { kind: 'experts' });
    setPane(id, true);
  }

  // A Word file the agent just wrote to the workspace opens in the pane. (Office artifacts open through the document list.)
  const written = ev.type === 'tool_end' && !ev.error ? ev.files?.find((file) => file.endsWith('.docx')) : undefined;
  if (written) {
    openTab(id, { kind: 'file', id: written });
    setPane(id, true);
  }
}

/** What the rest of the interface does when a chat event goes by. */
function react(id: string, ev: AgentEvent) {
  clearProgress(id, ev);
  refreshViews(ev);
  revealInPane(id, ev);
}

// ---- Messages typed while the agent is busy. The main process keeps them, hands them to the run between steps, and sends what is left when it ends. ----
export const queueOf = (id: string | null): Queue => stateOf(id).queue ?? emptyQueue();

/** Queue a message for the active chat. Returns false when the queue is full. */
export function queueMessage(text: string, attachments: Attachment[] = []): boolean {
  const id = activeId.value;
  if (!id || (!text.trim() && !attachments.length)) {
    return true;
  }

  if (queueOf(id).items.length >= MAX_QUEUED) {
    return false;
  }

  void queueMessageTo(id, text, attachments);

  return true;
}
/** Queue a message for any chat. False when the queue is full. */
export async function queueMessageTo(id: string, text: string, attachments: Attachment[] = []) {
  await flushEditors(); // the run reads it at its next step

  return api.queue.add(id, text.trim(), attachments);
}
export const sendNow = (qid: string) => activeId.value && api.queue.sendNow(activeId.value, qid);
export const unqueue = (qid: string) => activeId.value && api.queue.remove(activeId.value, qid);
export const clearQueued = () => activeId.value && api.queue.clear(activeId.value);
export const resumeQueue = () => activeId.value && api.queue.resume(activeId.value);

export function connectAgent() {
  const offAgent = window.pengy?.on('chat:delta', onDelta);
  const offBrowser = window.pengy?.on('browser:event', onBrowserEvent);
  const offJobs = window.pengy?.on('jobs:event', onJobEvent);
  // Listening first, then attaching: runs already under way (the page was reloaded) are loaded and carry on live.
  void api.chat.attach().then((live) => live.forEach((chat) => void ensureLoaded(chat.threadId)));

  return () => {
    offAgent?.();
    offBrowser?.();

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

export async function sendMessage(text: string, attachments: Attachment[] = []) {
  if (!text.trim() && !attachments.length) {
    return;
  }

  let id = activeId.value;
  if (!id) {
    const thread = await materializeDraftThread();
    if (!thread) {
      return;
    }

    releasePending('__draft__');
    id = thread.id;
  }

  return sendTo(id, text, attachments);
}

export async function sendThreadMessage(id: string, text: string, attachments: Attachment[] = []) {
  return sendTo(id, text, attachments);
}

async function sendTo(id: string, text: string, attachments: Attachment[] = []) {
  if (!text.trim() && !attachments.length) {
    return;
  }

  await flushEditors(); // the agent must see what the user just typed
  await api.agent.send(id, text.trim(), attachments); // the chat shows the message once the main process confirms it
  void refreshThreads(); // first message renames the thread
}

/** Stop the run. At an approval prompt the run is paused, so reject the pending calls and stop before it goes on. */
export async function stopRun() {
  const id = activeId.value;
  if (!id) {
    return;
  }

  // While a huddle runs, stopping it pauses the members too.
  if (huddle.value?.status === 'running') {
    void api.huddle.stop(id);
  }

  return stopThread(id);
}

/** The main process lets go of anything the run is waiting on, then stops it. */
export const stopThread = (id: string) => api.agent.stop(id);

export async function answerQuestions(callId: string, answers: AskAnswer[] | null) {
  if (activeId.value) {
    await api.agent.answer(activeId.value, callId, answers);
  }
}

export async function answerThreadQuestions(threadId: string, callId: string, answers: AskAnswer[] | null) {
  await api.agent.answer(threadId, callId, answers);
}

export async function decide(decisions: Decision[]) {
  if (activeId.value) {
    await api.agent.resume(activeId.value, decisions);
  }
}

export async function decideThread(threadId: string, decisions: Decision[]) {
  await api.agent.resume(threadId, decisions);
}

export async function createSideChat(parentId: string, source: SideChatSource, userIndex?: number) {
  try {
    if (['running', 'approval'].includes(stateOf(parentId).status)) {
      throw new Error(copy.app.sideChatWait);
    }

    await flushEditors();
    const child = await api.threads.createSideChat(parentId, userIndex, source);
    await refreshThreads();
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
    void loadHuddle(threadId); // who the chat is replying to goes back as it was
    void refreshThreads();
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
    await refreshThreads();
    await selectThread(forked.id);

    return forked;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return null;
  }
}
