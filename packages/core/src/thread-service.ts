import type { Attachment } from '@mempengy/shared/attachments';
import type { RewindPreview, SideChatSource, ThreadRow } from '@mempengy/shared/ipc';
import type { NetworkApprovals } from './agent/network-approvals';
import type { AgentService } from './agent/service';
import type { ThreadStore } from './threads';
import type { TranscriptStore } from './transcript-store';
import type { WorkspaceTracker } from './workspace';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { SessionStore } from './sessions';
import type { SnapshotStore } from './snapshots';
import type { ThreadHooks } from './thread-hooks';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { turnsByFolder } from './snapshots';
import { copy as catalog } from '@mempengy/themes/active';

export interface ThreadDeps {
  threads: Pick<ThreadStore, 'get' | 'fork' | 'rewind' | 'delete' | 'sideChats'>;
  transcripts: Pick<TranscriptStore, 'userRow' | 'turnsFrom' | 'trailingCompactionCut' | 'flush' | 'forget'>;
  sessions: Pick<SessionStore, 'flush' | 'rewound' | 'drop'>;
  agent: Pick<AgentService, 'stop' | 'forget'> & Partial<Pick<AgentService, 'checkpointBeforeCompact'>>;
  jobs: Pick<JobManager, 'killThread'>;
  networkApprovals: Pick<NetworkApprovals, 'forget'>;
  tracker: Pick<WorkspaceTracker, 'forget'>;
  projects: Pick<ProjectStore, 'forgetThread' | 'rootOf'>;
  snapshots: Pick<SnapshotStore, 'preview' | 'revert'>;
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
    for (const { thread } of await this.d.threads.sideChats(id)) {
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
    agent.forget(id);
    networkApprovals.forget(id);
    await tracker.forget(id);
    await projects.forgetThread(id);
    sessions.drop(id);
    // What a stopped run is still saving reaches the data before the chat goes, not after.
    await sessions.flush(id);
    await threads.delete(id);
    await this.tellHooks('onDeleted', id);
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
    const turns = await this.d.transcripts.turnsFrom(id, userIndex);
    if (!turns[0]?.start && !Object.keys(turns[0]?.folders ?? {}).length) {
      return { recorded: false, files: [] };
    }

    const main = await this.d.projects.rootOf(id);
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
    const main = await this.d.projects.rootOf(id);
    for (const [folder, list] of turnsByFolder(main, await this.d.transcripts.turnsFrom(id, userIndex))) {
      if (folder === main || existsSync(folder)) {
        await this.d.snapshots.revert(folder, list);
      }
    }
  }

  /** Goes back to just before the given user message, which is returned for editing. With `restoreFiles`, the files the chat changed since are put back too. */
  async rewind(id: string, userIndex: number, restoreFiles = false): Promise<{ text: string; attachments?: Attachment[] }> {
    const { agent, threads, transcripts, sessions } = this.d;
    agent.stop(id);
    const cut = await this.cutAt(id, userIndex, { missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noRewindPoint });
    const row = cut.row!;
    // Files first: if they cannot be put back, nothing else has changed yet.
    if (restoreFiles) {
      await this.restoreFiles(id, userIndex);
    }

    // What is still on its way to the chat would otherwise land after the cut.
    transcripts.forget(id);
    await sessions.flush(id);
    await threads.rewind(id, { itemId: row.id, upToCheckpointId: cut.upToCheckpointId ?? null });
    agent.forget(id);
    await sessions.rewound(id);
    for (const hooks of this.d.hooks ?? []) {
      hooks.onRewound?.(id, userIndex - 1);
    }

    return { text: row.text, attachments: row.attachments };
  }

  /** A copy of the chat: all of it, or up to just before the given user message. */
  async fork(id: string, userIndex?: number): Promise<ThreadRow> {
    const cut: Cut =
      userIndex === undefined
        ? ((await this.d.transcripts.trailingCompactionCut(id)) ?? {})
        : await this.cutAt(id, userIndex, { missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noForkPoint });
    const upToCheckpointId =
      cut.beforeItemId !== undefined && cut.upToCheckpointId === undefined && this.d.agent.checkpointBeforeCompact
        ? await this.d.agent.checkpointBeforeCompact(id)
        : cut.upToCheckpointId;
    const { threads, transcripts } = this.d;
    await transcripts.flush(id);
    const {
      chat: forked,
      documents,
      comments
    } = await threads.fork(id, {
      items: { beforeItemId: cut.beforeItemId },
      upToCheckpointId,
      hasDocuments: true
    });
    const copiedChats: string[] = [];
    const copyChat = async (chatId: string, title: string) => {
      await transcripts.flush(chatId);
      const { chat } = await threads.fork(chatId, { title, parentId: forked.id, items: {} });
      copiedChats.push(chat.id);

      return chat.id;
    };

    try {
      for (const hooks of this.d.hooks ?? []) {
        await hooks.onFork?.({ from: id, to: forked.id, documents: new Map(documents), comments: new Map(comments), copyChat });
      }
    } catch (err) {
      for (const copied of copiedChats) {
        await threads.delete(copied);
      }

      await threads.delete(forked.id);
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
      userIndex === undefined
        ? {}
        : await this.cutAt(id, userIndex, { missing: catalog.system.chats.pointGone, noCheckpoint: catalog.system.chats.noSidePoint });
    if (!(await this.d.threads.get(id))) {
      throw new Error(catalog.system.chats.conversationNotFound);
    }

    const { chat } = await this.d.threads.fork(id, {
      title: catalog.system.chats.sideTitle(clean.label.slice(0, 42)),
      titleSource: 'provisional',
      upToCheckpointId: cut.upToCheckpointId,
      sideSource: clean
    });

    return chat;
  }

  /** The 0-based user message, as a place to cut the transcript and the saved agent state. The first message has no checkpoint: cutting there empties the chat. */
  private async cutAt(id: string, userIndex: number, say: Wording): Promise<Cut> {
    const row = await this.d.transcripts.userRow(id, userIndex);
    if (!row) {
      throw new Error(say.missing);
    }

    if (userIndex > 0 && row.checkpointId === undefined) {
      throw new Error(say.noCheckpoint);
    }

    return { row, beforeItemId: row.id, upToCheckpointId: userIndex === 0 ? null : (row.checkpointId ?? null) };
  }
}
