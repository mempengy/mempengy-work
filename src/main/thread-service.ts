import type { Attachment } from '../shared/attachments';
import type { RewindPreview, SideChatSource, ThreadRow } from '../shared/ipc';
import type { NetworkApprovals } from './agent/network-approvals';
import type { AgentService } from './agent/service';
import type { ArtifactStore } from './artifacts';
import type { CommentStore } from './comments';
import type { ThreadStore } from './db';
import type { TranscriptStore } from './transcript-store';
import type { ChangeTracker } from './change-tracker';
import type { ChatHatStore } from './huddle/hat-store';
import type { HuddleStore } from './huddle/store';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { SessionStore } from './sessions';
import type { SnapshotStore } from './snapshots';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { turnsByFolder } from './snapshots';
import { copy as catalog } from '../themes/active';

export interface ThreadDeps {
  threads: Pick<ThreadStore, 'get' | 'clone' | 'delete' | 'markSideChat' | 'sideChats'>;
  transcripts: Pick<
    TranscriptStore,
    'focusAfter' | 'transcriptHas' | 'renameInTranscript' | 'userRow' | 'truncateFromItem' | 'turnsFrom' | 'copy' | 'trailingCompactionCut'
  >;
  sessions: Pick<SessionStore, 'rewound' | 'drop'>;
  agent: Pick<AgentService, 'stop' | 'forget' | 'rewindTo' | 'forkThread'> & Partial<Pick<AgentService, 'checkpointBeforeCompact'>>;
  jobs: Pick<JobManager, 'killThread'>;
  networkApprovals: Pick<NetworkApprovals, 'forget'>;
  tracker: Pick<ChangeTracker, 'forget'>;
  projects: Pick<ProjectStore, 'forgetThread' | 'rootOf'>;
  snapshots: Pick<SnapshotStore, 'preview' | 'revert'>;
  artifacts: Pick<ArtifactStore, 'copyThread'>;
  comments: Pick<CommentStore, 'copyThread'>;
  /** Where a chat's huddles and hatched experts are kept; a fork takes copies of both. */
  huddles?: Pick<HuddleStore, 'ofThread' | 'everyMember' | 'copyTo' | 'setFocus'>;
  chatHats?: Pick<ChatHatStore, 'copyThread'>;
  /** Closes the chat's browser tabs. The browser may not exist yet. */
  closeBrowserTabs: (threadId: string) => void;
  /** Removes shown pictures and pages no chat refers to any more. */
  pruneShown?: () => void;
  /** The chats of the huddle members this chat has had, removed ones too: their work logs go with it. */
  huddleChats?: (threadId: string) => string[];
  /** The chats of the background workers this chat started. They go with it. */
  workerChats?: (threadId: string) => string[];
  /** The chat is being removed: clean up anything outside the database that belongs to it (a worker's worktree). */
  onDelete?: (threadId: string) => Promise<void>;
  /** The chat is gone and nothing runs in it any more. */
  onDeleted?: (threadId: string) => Promise<void>;
  /** A fork is complete. */
  onForked?: (fromThreadId: string, toThreadId: string) => Promise<void>;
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

    for (const child of this.d.workerChats?.(id) ?? []) {
      await this.delete(child);
    }

    // Members' chats are kept out of lists only by their huddle records, which go with this chat: delete them while those still say what they are.
    for (const member of this.d.huddleChats?.(id) ?? []) {
      await this.delete(member);
    }

    await this.d.onDelete?.(id).catch(() => undefined);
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
    await this.d.onDeleted?.(id).catch(() => undefined);
    this.d.pruneShown?.();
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
    // Who the user was talking to is put back as it was after the message before this one.
    this.d.huddles?.setFocus(id, transcripts.focusAfter(id, userIndex - 1));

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
    const memberChats: string[] = [];
    try {
      this.d.transcripts.copy(id, forked.id, cut.beforeItemId);
      await this.d.agent.forkThread(id, forked.id, upToCheckpointId);
      const docMap = this.d.artifacts.copyThread(id, forked.id);
      const commentMap = this.d.comments.copyThread(id, forked.id, docMap);
      const hatMap = this.d.chatHats?.copyThread(id, forked.id) ?? new Map<string, string>();
      await this.copyHuddles(id, forked.id, { docMap, commentMap, hatMap }, memberChats);
      await this.d.onForked?.(id, forked.id);
    } catch (err) {
      for (const member of memberChats) {
        await this.d.agent.forget(member).catch(() => undefined);
        this.d.threads.delete(member);
      }

      this.d.threads.delete(forked.id);
      throw err;
    }

    return forked;
  }

  /**
   * The huddles the fork still has (those whose start is in the copied transcript) with their members: each member gets a copy of its
   * own chat and saved state, so the fork's experts know what the originals knew and the two chats never share a run.
   */
  private async copyHuddles(
    from: string,
    to: string,
    maps: { docMap: Map<number, number>; commentMap: Map<number, number>; hatMap: Map<string, string> },
    created: string[]
  ) {
    const { huddles, threads, transcripts, agent } = this.d;
    if (!huddles) {
      return;
    }

    const renames = new Map<string, string>();
    for (const huddle of huddles.ofThread(from)) {
      if (!transcripts.transcriptHas(to, huddle.id)) {
        continue;
      }

      const memberMap = new Map<string, string>();
      for (const member of huddles.everyMember(huddle.id)) {
        const copy = threads.clone(member.threadId, { title: member.name, parentId: to });
        created.push(copy.id);
        transcripts.copy(member.threadId, copy.id);
        await agent.forkThread(member.threadId, copy.id);
        memberMap.set(member.threadId, copy.id);
      }

      const copy = huddles.copyTo(huddle.id, to, { ...maps, memberMap });
      renames.set(huddle.id, copy.id);
      for (const [from, to] of memberMap) {
        renames.set(from, to);
      }
    }

    if (renames.size) {
      transcripts.renameInTranscript(to, renames);
    }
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
