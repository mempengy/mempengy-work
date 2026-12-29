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
import type { SnapshotStore, TurnRecord } from './snapshots';
import type { ThreadHooks } from './thread-hooks';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { turnsByFolder } from './snapshots';
import { createSideChat, cutAt, cutRecords, REWIND_WORDING, type Cut } from './thread-records';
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

    return hasSnapshots(turns) ? this.previewTurns(id, turns) : { recorded: false, files: [] };
  }

  /** The second half of a preview: the turns are read already, the files are here. */
  async previewTurns(id: string, turns: TurnRecord[]): Promise<RewindPreview> {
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
    const { agent, sessions } = this.d;
    agent.stop(id);
    const cut = await cutAt(this.d, id, userIndex, REWIND_WORDING());
    // Files first: if they cannot be put back, nothing else has changed yet.
    if (restoreFiles) {
      await this.restoreFiles(id, userIndex);
    }

    await cutRecords(this.d, id, cut);
    agent.forget(id);
    await sessions.rewound(id);
    for (const hooks of this.d.hooks ?? []) {
      hooks.onRewound?.(id, userIndex - 1);
    }

    return { text: cut.row!.text, attachments: cut.row!.attachments };
  }

  /** A copy of the chat: all of it, or up to just before the given user message. */
  async fork(id: string, userIndex?: number): Promise<ThreadRow> {
    const cut: Cut =
      userIndex === undefined
        ? ((await this.d.transcripts.trailingCompactionCut(id)) ?? {})
        : await cutAt(this.d, id, userIndex, { missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noForkPoint });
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
  createSideChat(id: string, userIndex: number | undefined, source: SideChatSource): Promise<ThreadRow> {
    return createSideChat(this.d, id, userIndex, source);
  }
}

/** Whether a turn from here on kept a picture of any folder, so that there is something to preview. */
export const hasSnapshots = (turns: TurnRecord[]): boolean => !!turns[0]?.start || !!Object.keys(turns[0]?.folders ?? {}).length;
