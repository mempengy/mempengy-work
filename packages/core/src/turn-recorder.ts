import { join } from 'node:path';
import type { AgentEvent, RunOptions, TurnChanges } from '@mempengy/shared/events';
import type { ThreadStore } from './threads';
import type { ProjectStore } from './projects';
import type { SessionStore } from './sessions';
import type { SnapshotStore, TurnRecord, TurnTrees } from './snapshots';
import type { TranscriptStore } from './transcript-store';
import { worthShowing } from './turn-changes';

export interface TurnRecorderDeps {
  threads: Pick<ThreadStore, 'get'>;
  transcripts: Pick<TranscriptStore, 'setTurnTrees' | 'turnOf' | 'latestUserItem'>;
  projects: Pick<ProjectStore, 'rootOf' | 'projectOf'>;
  sessions: Pick<SessionStore, 'emit'>;
  snapshots: Pick<SnapshotStore, 'track' | 'diff'>;
}

/** What the folders of a chat looked like at one moment: the main one, and each added one that could be read. */
export interface FolderTrees {
  root: string;
  tree: string | null;
  folders: Record<string, string>;
}

/** A turn that just ended: its message, what was saved with it, and where its changes are measured from. */
interface ClosedTurn {
  itemId: number;
  last: TurnRecord;
  trees: TurnRecord;
}

const mapValues = <Value, Result>(record: Record<string, Value>, convert: (value: Value, key: string) => Result): Record<string, Result> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, convert(value, key)]));

const ifAny = <Value>(folders: Record<string, Value>) => (Object.keys(folders).length ? { folders } : {});

/**
 * Saves how the folders looked at the start and the end of each message of a turn, so its changes can be shown and undone, and shows
 * them when the turn is over. Nothing here may disturb a run: what cannot be recorded is logged and left out.
 */
export class TurnRecorder {
  /**
   * The user messages of each chat's running turn: the one that started it, whose changes the turn shows, and the latest,
   * which the turn's end is saved with. They differ once a message has joined mid-run.
   */
  private turns = new Map<string, { first: number; last: number; since?: TurnRecord }>();

  constructor(
    private deps: TurnRecorderDeps,
    /** A chat that works in another chat's folder: what it changes is shown with that chat's turn, so nothing is recorded for it. */
    private sharesFolder: (threadId: string) => boolean
  ) {}

  /** A message started a turn. */
  begin(threadId: string, itemId: number) {
    this.turns.set(threadId, { first: itemId, last: itemId });
  }

  /**
   * A turn no message started. It is saved with the latest message, so a rewind to that one still covers it, and its changes are
   * measured from now.
   */
  async beginUnprompted(threadId: string, { workspace, folders, readOnlyFolders }: Pick<RunOptions, 'workspace' | 'folders' | 'readOnlyFolders'>) {
    const itemId = await this.deps.transcripts.latestUserItem(threadId);
    if (itemId == null) {
      return;
    }

    const { root, tree, folders: trees } = await this.capture(threadId, workspace, readOnlyFolders ? [] : (folders ?? []));
    const since = { start: tree, end: null, root, folders: mapValues(trees, (start) => ({ start, end: null })) };
    this.turns.set(threadId, { first: itemId, last: itemId, since });
  }

  /** What the folders look like before the agent touches them. */
  async recordStart(threadId: string, itemId: number, { workspace, folders, readOnlyFolders }: Pick<RunOptions, 'workspace' | 'folders' | 'readOnlyFolders'>) {
    await this.saveStart(itemId, await this.capture(threadId, workspace, readOnlyFolders ? [] : (folders ?? [])));
  }

  /** What a chat's folders look like now. */
  async capture(threadId: string, root: string, folders: string[]): Promise<FolderTrees> {
    const captured: FolderTrees = { root, tree: null, folders: {} };
    if (this.sharesFolder(threadId)) {
      return captured;
    }

    captured.tree = await this.track(root);
    for (const folder of folders) {
      const tree = await this.track(folder);
      if (tree) {
        captured.folders[folder] = tree;
      }
    }

    return captured;
  }

  /** A message joined the turn mid-run, with the folders as they were then: what came before it ends there, and a rewind to it can go back there. */
  async joinMessage(threadId: string, itemId: number, captured: FolderTrees) {
    const turn = this.turns.get(threadId);
    this.turns.set(threadId, { first: turn?.first ?? itemId, last: itemId, since: turn?.since });
    if (this.sharesFolder(threadId)) {
      return;
    }

    if (turn) {
      await this.endSegment(turn.last, captured);
    }

    await this.saveStart(itemId, captured);
  }

  /**
   * The run ended: save what the folder looks like now with the turn's latest message, and show what the turn changed. A run that stops
   * to ask the user is not the end of the turn.
   */
  async end(threadId: string, ev: AgentEvent) {
    if (ev.type === 'run_end' && ev.reason === 'interrupted') {
      return;
    }

    try {
      const turn = await this.takeTurn(threadId, ev);
      if (!turn) {
        return;
      }

      const root = turn.trees.root ?? (await this.deps.projects.rootOf(threadId));
      const captured = await this.capture(threadId, root, Object.keys(turn.trees.folders ?? {}));
      await this.saveEnd(turn, captured);
      await this.showChanges(threadId, turn.trees, captured);
    } catch (e) {
      // The folder or the chat may be gone: then there is nothing to show.
      console.warn('[turns] Could not record the end of a turn:', e);
    }
  }

  private async track(folder: string): Promise<string | null> {
    try {
      return await this.deps.snapshots.track(folder);
    } catch (e) {
      console.warn('[turns] Could not take a snapshot of a folder:', e);

      return null;
    }
  }

  private async saveStart(itemId: number, { root, tree, folders }: FolderTrees) {
    if (tree || Object.keys(folders).length) {
      await this.deps.transcripts.setTurnTrees(itemId, { start: tree, root, ...ifAny(mapValues(folders, (start) => ({ start, end: null }))) });
    }
  }

  private async endSegment(itemId: number, { tree, folders }: FolderTrees) {
    const before = await this.deps.transcripts.turnOf(itemId);
    if (before) {
      await this.deps.transcripts.setTurnTrees(itemId, {
        end: tree,
        ...ifAny(mapValues(before.folders ?? {}, ({ start }, folder) => ({ start, end: folders[folder] ?? null })))
      });
    }
  }

  private async saveEnd({ itemId, last, trees }: ClosedTurn, { tree, folders }: FolderTrees) {
    const ends = mapValues(folders, (end, folder) => ({ start: last.folders?.[folder]?.start ?? trees.folders![folder].start, end }));
    if (tree || Object.keys(ends).length) {
      await this.deps.transcripts.setTurnTrees(itemId, { ...(tree ? { end: tree } : {}), ...ifAny(ends) });
    }
  }

  /** The turn this run closes: the message that started it, and the trees its changes are measured from. */
  private async takeTurn(threadId: string, ev: AgentEvent): Promise<ClosedTurn | null> {
    const live = this.turns.get(threadId);
    if (this.sharesFolder(threadId)) {
      this.turns.delete(threadId);

      return null;
    }

    const itemId = live?.last ?? (ev.type === 'run_end' ? await this.deps.transcripts.latestUserItem(threadId) : null);
    if (itemId == null) {
      return null;
    }

    const last = await this.deps.transcripts.turnOf(itemId);
    if (!last || (!live && last.end)) {
      return null;
    } // gone (rewound), or an earlier turn that already ended

    this.turns.delete(threadId);
    // What the turn changed is measured from the message that started it.
    const trees = live?.since ?? ((live && live.first !== itemId && (await this.deps.transcripts.turnOf(live.first))) || last);

    return { itemId, last, trees };
  }

  private async showChanges(threadId: string, trees: TurnRecord, { root, tree, folders }: FolderTrees) {
    const changes: TurnChanges = { files: [], additions: 0, deletions: 0, truncated: false, start: trees.start ?? '', end: tree ?? '' };
    const mode = (await this.deps.threads.get(threadId))?.mode;
    let isRelevant = false;
    const collect = async (folder: string, { start, end }: TurnTrees, isAdded: boolean) => {
      if (!start || !end || start === end) {
        return;
      }

      const turnDiff = await this.deps.snapshots.diff(folder, start, end);
      isRelevant ||= worthShowing(mode, isAdded || !!(await this.deps.projects.projectOf(threadId))?.folderPath, turnDiff.files);
      changes.files.push(...(isAdded ? turnDiff.files.map((file) => ({ ...file, path: join(folder, file.path), start, end })) : turnDiff.files));
      changes.additions += turnDiff.additions;
      changes.deletions += turnDiff.deletions;
      changes.truncated ||= turnDiff.truncated;
    };

    await collect(root, { start: trees.start, end: tree }, false);
    for (const [folder, end] of Object.entries(folders)) {
      await collect(folder, { start: trees.folders?.[folder]?.start ?? null, end }, true);
    }

    if (changes.files.length && isRelevant) {
      this.deps.sessions.emit(threadId, { type: 'turn_changes', changes });
    }
  }
}
