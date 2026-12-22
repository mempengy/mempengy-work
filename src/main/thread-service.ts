import type { Attachment } from '../shared/attachments';
import type { RewindPreview, SideChatSource, ThreadRow } from '../shared/ipc';
import type { NetworkApprovals } from './agent/network-approvals';
import type { AgentService } from './agent/service';
import type { ArtifactStore } from './artifacts';
import type { CommentStore } from './comments';
import type { ThreadStore } from './db';
import type { TranscriptStore } from './transcript-store';
import type { ChangeTracker } from './change-tracker';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { SessionStore } from './sessions';
import type { SnapshotStore } from './snapshots';
import type { ThreadHooks } from './thread-hooks';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { turnsByFolder } from './snapshots';
import { copy as catalog } from '../themes/active';

export interface ThreadDeps {
  threads: Pick<ThreadStore, 'get' | 'clone' | 'delete' | 'markSideChat' | 'sideChats'>;
  transcripts: Pick<TranscriptStore, 'userRow' | 'truncateFromItem' | 'turnsFrom' | 'copy' | 'trailingCompactionCut'>;
  sessions: Pick<SessionStore, 'rewound' | 'drop'>;
  agent: Pick<AgentService, 'stop' | 'forget' | 'rewindTo' | 'forkThread'> & Partial<Pick<AgentService, 'checkpointBeforeCompact'>>;
  jobs: Pick<JobManager, 'killThread'>;
  networkApprovals: Pick<NetworkApprovals, 'forget'>;
  tracker: Pick<ChangeTracker, 'forget'>;
  projects: Pick<ProjectStore, 'forgetThread' | 'rootOf'>;
  snapshots: Pick<SnapshotStore, 'preview' | 'revert'>;
  artifacts: Pick<ArtifactStore, 'copyThread'>;
  comments: Pick<CommentStore, 'copyThread'>;
  /** Closes the chat's browser tabs. The browser may not exist yet. */
  closeBrowserTabs: (threadId: string) => void;
  /** Removes shown pictures and pages no chat refers to any more. */
  pruneShown?: () => void;
  /** The features that keep something for a chat, told in order. */
  hooks?: readonly ThreadHooks[];
}

/** What a user message's position in a chat turns into: where to cut the saved transcript, and the agent state to cut it at. */
interface Cut {
  row?: { id: number; text: string; attachments?: Attachment[] };
  beforeItemId?: number;
  upToCheckpointId?: string | null;
}

/** What to say when a message cannot be used as a starting point. */
interface Wording {
  missing: string;
  noCheckpoint: string;
}

/** Creating, rewinding, forking and deleting chats: the steps that touch the transcript, the agent's saved state and everything that belongs to the chat. */
export class ThreadService {
  // oxlint-disable-next-line id-length -- the thread service tests read this field as `d`
  constructor(private d: ThreadDeps) {}

  /** Removes a chat, its side chats, and everything that belonged to them. */
  async delete(id: string) {
    for (const { thread } of this.d.threads.sideChats(id)) {
      await this.delete(thread.id);
    }

    // Before the chats it owns go: a feature that has them working must stop them first.
    await this.tellHooks('onDelete', id);
    for (const owned of (this.d.hooks ?? []).flatMap((hooks) => hooks.ownedChats?.(id) ?? [])) {
      await this.delete(owned);
    }

    const { agent, jobs, networkApprovals, tracker, projects, sessions, threads } = this.d;
    agent.stop(id);
    jobs.killThread(id);
    await agent.forget(id);
    networkApprovals.forget(id);
    tracker.forget(id);
    projects.forgetThread(id);
    this.d.closeBrowserTabs(id);
    sessions.drop(id);
    threads.delete(id);
    await this.tellHooks('onDeleted', id);
    this.d.pruneShown?.();
  }

  /** A feature that fails keeps neither the others nor the deletion from going on. */
  private async tellHooks(event: 'onDelete' | 'onDeleted', id: string) {
    for (const hooks of this.d.hooks ?? []) {
      try {
        await hooks[event]?.(id);
      } catch (e) {
        console.error(`[threads] ${event} failed`, e);
      }
    }
  }

  /** The files a rewind to this message would put back: only those the chat changed from there on. */
  async rewindPreview(id: string, userIndex: number): Promise<RewindPreview> {
    const turns = this.d.transcripts.turnsFrom(id, userIndex);
    if (!turns[0]?.start && !Object.keys(turns[0]?.folders ?? {}).length) {
      return { recorded: false, files: [] };
    }

    const main = this.d.projects.rootOf(id);
    const files: RewindPreview['files'] = [];
    const skipped: string[] = [];
    for (const [folder, list] of turnsByFolder(main, turns)) {
      if (folder !== main && !existsSync(folder)) {
        skipped.push(folder);
        continue;
      }

      for (const file of await this.d.snapshots.preview(folder, list)) {
        files.push({ path: folder === main ? file.path : join(folder, file.path), status: file.status });
      }
    }

    return { recorded: true, files, ...(skipped.length ? { skipped } : {}) };
  }

  /** Puts back, folder by folder, what the chat changed from this message on. A folder that no longer exists is left out. */
  private async restoreFiles(id: string, userIndex: number) {
    const main = this.d.projects.rootOf(id);
    for (const [folder, list] of turnsByFolder(main, this.d.transcripts.turnsFrom(id, userIndex))) {
      if (folder === main || existsSync(folder)) {
        await this.d.snapshots.revert(folder, list);
      }
    }
  }

  /** Goes back to just before the given user message, which is returned for editing. With `restoreFiles`, the files the chat changed since are put back too. */
  async rewind(id: string, userIndex: number, restoreFiles = false): Promise<{ text: string; attachments?: Attachment[] }> {
    const { agent, transcripts, sessions } = this.d;
    agent.stop(id);
    const cut = this.cutAt(id, userIndex, { missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noRewindPoint });
    const row = cut.row!;
    // Files first: if they cannot be put back, nothing else has changed yet.
    if (restoreFiles) {
      await this.restoreFiles(id, userIndex);
    }

    await agent.rewindTo(id, cut.upToCheckpointId ?? null);
    transcripts.truncateFromItem(id, row.id);
    sessions.rewound(id);
    for (const hooks of this.d.hooks ?? []) {
      hooks.onRewound?.(id, userIndex - 1);
    }

    return { text: row.text, attachments: row.attachments };
  }

  /** A copy of the chat: all of it, or up to just before the given user message. */
  async fork(id: string, userIndex?: number): Promise<ThreadRow> {
    const cut: Cut =
      userIndex === undefined
        ? (this.d.transcripts.trailingCompactionCut(id) ?? {})
        : this.cutAt(id, userIndex, { missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noForkPoint });
    const upToCheckpointId =
      cut.beforeItemId !== undefined && cut.upToCheckpointId === undefined && this.d.agent.checkpointBeforeCompact
        ? await this.d.agent.checkpointBeforeCompact(id)
        : cut.upToCheckpointId;
    const forked = this.d.threads.clone(id);
    const copiedChats: string[] = [];
    const copyChat = async (chatId: string, title: string) => {
      const copy = this.d.threads.clone(chatId, { title, parentId: forked.id });
      copiedChats.push(copy.id);
      this.d.transcripts.copy(chatId, copy.id);
      await this.d.agent.forkThread(chatId, copy.id);

      return copy.id;
    };

    try {
      this.d.transcripts.copy(id, forked.id, cut.beforeItemId);
      await this.d.agent.forkThread(id, forked.id, upToCheckpointId);
      const documents = this.d.artifacts.copyThread(id, forked.id);
      const comments = this.d.comments.copyThread(id, forked.id, documents);
      for (const hooks of this.d.hooks ?? []) {
        await hooks.onFork?.({ from: id, to: forked.id, documents, comments, copyChat });
      }
    } catch (err) {
      for (const copied of copiedChats) {
        await this.d.agent.forget(copied).catch(() => undefined);
        this.d.threads.delete(copied);
      }

      this.d.threads.delete(forked.id);
      throw err;
    }

    return forked;
  }

  /** A chat on the side, started from a point in this one, that shares its documents but not its future. */
  async createSideChat(id: string, userIndex: number | undefined, source: SideChatSource): Promise<ThreadRow> {
    const clean = {
      type: source.type,
      label: source.label.replace(/\s+/g, ' ').trim().slice(0, 180) || catalog.system.chats.conversation,
      quote: source.quote.trim().slice(0, 2000)
    };
    if (!['chat', 'doc', 'general'].includes(clean.type)) {
      throw new Error(catalog.system.chats.badSideSource);
    }

    const cut =
      userIndex === undefined ? {} : this.cutAt(id, userIndex, { missing: catalog.system.chats.pointGone, noCheckpoint: catalog.system.chats.noSidePoint });
    if (!this.d.threads.get(id)) {
      throw new Error(catalog.system.chats.conversationNotFound);
    }

    const forked = this.d.threads.clone(id, {
      title: catalog.system.chats.sideTitle(clean.label.slice(0, 42)),
      titleSource: 'provisional'
    });
    try {
      await this.d.agent.forkThread(id, forked.id, cut.upToCheckpointId);
      this.d.threads.markSideChat(forked.id, clean);
    } catch (err) {
      await this.d.agent.forget(forked.id);
      this.d.threads.delete(forked.id);
      throw err;
    }

    return forked;
  }

  /** The 0-based user message, as a place to cut the transcript and the saved agent state. The first message has no checkpoint: cutting there empties the chat. */
  private cutAt(id: string, userIndex: number, say: Wording): Cut {
    const row = this.d.transcripts.userRow(id, userIndex);
    if (!row) {
      throw new Error(say.missing);
    }

    if (userIndex > 0 && row.checkpointId === undefined) {
      throw new Error(say.noCheckpoint);
    }

    return { row, beforeItemId: row.id, upToCheckpointId: userIndex === 0 ? null : (row.checkpointId ?? null) };
  }
}
