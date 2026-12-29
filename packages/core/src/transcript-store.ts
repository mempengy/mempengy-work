// The working side of a chat's transcript: what is said is put together here and saved through the data operations.
import { provisionalTitle } from '@mempengy/shared/title';
import type { AgentEvent } from '@mempengy/shared/events';
import type { Attachment } from '@mempengy/shared/attachments';
import type { ContentHit, ThreadItem } from '@mempengy/shared/ipc';
import type { ThreadStore } from './db';
import type { SavedUserMessage, ScopedContentHit, TranscriptData, TranscriptSearch } from './data/types';
import { currentAudience, runAsOwner, runUnscoped } from './ownership';
import type { TurnRecord } from './snapshots';

/** What was said in each chat, user messages and agent events in order: appending, reading back, searching, and cutting or copying at an earlier message. */
export class TranscriptStore {
  /** Runs of tokens and of reasoning, joined here and saved as one item when something else follows. */
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string; startedAt: number; ownerId?: string }>();

  constructor(
    private readonly transcripts: TranscriptData,
    private readonly threads: Pick<ThreadStore, 'setProvisionalTitle' | 'touch'>
  ) {}

  async appendUser(
    threadId: string,
    text: string,
    {
      attachments = [],
      checkpointId,
      quiet = false,
      replyTo,
      focusHatId
    }: { attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {}
  ): Promise<number> {
    await this.flush(threadId);
    const payload: SavedUserMessage = { text };
    if (focusHatId) {
      payload.focusHatId = focusHatId;
    }

    if (quiet) {
      payload.quiet = true;
    }

    if (replyTo) {
      payload.replyTo = replyTo;
    }

    if (attachments.length) {
      payload.attachments = attachments;
    }

    if (checkpointId !== undefined) {
      payload.checkpointId = checkpointId;
    }

    const id = await this.insert(threadId, 'user', payload);
    // First message names the thread.
    await this.threads.setProvisionalTitle(threadId, provisionalTitle(text, attachments[0]?.name));
    await this.threads.touch(threadId);

    return id;
  }

  /**
   * Remember what the folder looked like when this message was sent (`start`) or when its turn ended (`end`). Kept on the
   * message itself, so a rewind or a fork takes them along with it.
   */
  setTurnTrees(itemId: number, trees: Partial<TurnRecord>): Promise<void> {
    return this.transcripts.setTurnTrees(itemId, trees);
  }

  /** What the folder looked like around one turn, or null when that message is gone. */
  turnOf(itemId: number): Promise<TurnRecord | null> {
    return this.transcripts.turnOf(itemId);
  }

  /** The newest user message of a chat, which a turn that outlived the app belongs to. */
  latestUserItem(threadId: string): Promise<number | null> {
    return this.transcripts.latestUserItem(threadId);
  }

  /** What the folder looked like around every turn from the given user message (0-based) on. */
  async turnsFrom(threadId: string, userIndex: number): Promise<(TurnRecord & { id: number })[]> {
    await this.flush(threadId);

    return this.transcripts.turnsFrom(threadId, userIndex);
  }

  /**
   * If the chat ends with one or more manual compactions (no user message, text or tool work after them),
   * returns the cut just before the earliest of them so a fork keeps the uncompacted conversation.
   */
  async trailingCompactionCut(threadId: string): Promise<{ beforeItemId: number; upToCheckpointId?: string | null } | null> {
    await this.flush(threadId);

    return this.transcripts.trailingCompactionCut(threadId);
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  userRow(threadId: string, userIndex: number): Promise<{ id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null> {
    return this.transcripts.userRow(threadId, userIndex);
  }

  /** The expert the user was talking to once the Nth user message (0-based) was sent: null when that message went to nobody in particular, or there is no such message. */
  focusAfter(threadId: string, userIndex: number): Promise<string | null> {
    return this.transcripts.focusAfter(threadId, userIndex);
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  async truncateFromItem(threadId: string, itemId: number): Promise<void> {
    this.pending.delete(threadId);
    await this.transcripts.truncateFromItem(threadId, itemId);
    await this.threads.touch(threadId);
  }

  /** Whether a saved transcript contains this text (an id), so a fork can tell which huddles it still has. */
  async transcriptHas(threadId: string, text: string): Promise<boolean> {
    await this.flush(threadId);

    return this.transcripts.has(threadId, text);
  }

  /** Swaps ids in a copied transcript for the ids of their copies (a huddle's marker points at the huddle it opened). */
  renameInTranscript(threadId: string, renames: Map<string, string>): Promise<void> {
    return this.transcripts.rename(threadId, [...renames]);
  }

  async appendEvent(threadId: string, e: AgentEvent): Promise<void> {
    if (e.type === 'token' || e.type === 'thought') {
      const pending = this.pending.get(threadId);
      if (pending && pending.type === e.type && pending.ns.join('/') === e.ns.join('/') && pending.task === e.task) {
        pending.text += e.text;
      } else {
        await this.flush(threadId);
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text, startedAt: Date.now(), ownerId: currentAudience()?.ownerId });
      }

      return;
    }

    await this.flush(threadId);
    await this.insert(threadId, 'event', e);
    await this.threads.touch(threadId);
  }

  async load(threadId: string): Promise<ThreadItem[]> {
    await this.flush(threadId);

    return this.transcripts.load(threadId);
  }

  /**
   * Chats whose log says a run started and never ended: the app quit or crashed mid-run. A run that stopped to ask the user
   * ends with `run_end` too (reason "interrupted"), so those are not listed.
   */
  orphanedRuns(): Promise<string[]> {
    return this.transcripts.orphanedRuns();
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  async search(query: string, limit = 20): Promise<ContentHit[]> {
    await this.flushAll();

    return this.transcripts.search(query, limit);
  }

  /** Searches chat transcripts with optional scope filters for project, workspace, parent thread, or a single thread. */
  async searchScoped(query: string, search: TranscriptSearch = {}): Promise<ScopedContentHit[]> {
    await this.flushAll();

    return this.transcripts.searchScoped(query, search);
  }

  /** Whether any saved transcript still refers to this shown item. */
  mentions(shownId: string): Promise<boolean> {
    return this.transcripts.mentions(shownId);
  }

  /** Copies what was said in one chat into another: all of it, or what came before the item `beforeItemId`. */
  async copy(fromThreadId: string, toThreadId: string, beforeItemId?: number): Promise<void> {
    await this.flush(fromThreadId);
    await this.transcripts.copy(fromThreadId, toThreadId, beforeItemId);
  }

  /** The chat is being deleted: what was still waiting to be saved for it is not. */
  forget(threadId: string) {
    this.pending.delete(threadId);
  }

  private async flush(threadId: string): Promise<void> {
    const pending = this.pending.get(threadId);
    if (!pending) {
      return;
    }

    this.pending.delete(threadId);
    const { startedAt, ownerId, ...event } = pending;
    const save = () => this.insert(threadId, 'event', event satisfies AgentEvent, startedAt);
    // What waits belongs to whoever it was said for, not to whoever asks for it to be saved: shutdown, say, is nobody.
    await (ownerId ? runAsOwner(ownerId, save) : save());
  }

  async flushAll(): Promise<void> {
    for (const id of [...this.pending.keys()]) {
      // With no owner known, the save may be of any user's chat.
      await (this.pending.get(id)?.ownerId ? this.flush(id) : runUnscoped(() => this.flush(id)));
    }
  }

  private insert(threadId: string, kind: 'user' | 'event', payload: unknown, at = Date.now()): Promise<number> {
    return this.transcripts.append(threadId, { kind, json: JSON.stringify(payload), at });
  }
}
