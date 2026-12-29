import type { CursorBlock } from '@mempengy/shared/cursor-block';
import type { AnchorFollower } from './anchor-follow';
import { CursorHolds } from './cursor-hold';
import type { Identified } from '@mempengy/shared/block-ids';
import type { Artifact, ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion, FileFormat } from '@mempengy/shared/ipc';
import type { ThreadMode } from '@mempengy/shared/events';
import type { Actor } from '@mempengy/shared/actor';
import type { ArtifactData, StoredArtifact } from './data/types';
import { toBytes, type ArtifactLocks, type People, type WriteOpts } from './artifact-rows';

/** The blocks of a document before a change and after it. */
export interface ChangedBlocks {
  before: Identified[];
  after: Identified[];
}

/** Reading the documents of a chat, and keeping their history. */
export class ArtifactReader {
  /** Set by the app: told after each change to a chat's documents or files, with the chat, the artifact, its new version and who changed it. */
  onChange?: (threadId: string, artifactId: number, version: number, actor: Actor) => void;

  /** Set by the app: the parts agents hold. Without it nothing is held. */
  locks?: ArtifactLocks;

  /** Set by the app: who else than the user and the persona can be an author. */
  people?: People;

  /** Set by the app: keeps a file's comments on the places they point at. */
  anchors?: AnchorFollower;

  /** The block of each document the user is typing in. */
  protected readonly cursors: CursorHolds;

  constructor(
    protected readonly kept: ArtifactData,
    now: () => number = Date.now
  ) {
    this.cursors = new CursorHolds(now);
  }

  /** An agent's change is refused when it touches the block being typed in, or what another agent holds. The user's never is. */
  protected async assertFree(
    current: Artifact,
    after: string,
    { actor = 'persona' }: WriteOpts,
    change: { isRename?: boolean; blocks?: ChangedBlocks } = {}
  ): Promise<void> {
    if (actor === 'user') {
      return;
    }

    // A document's change says which blocks it goes from and to; the other kinds have no blocks.
    const named = change.blocks ?? { before: [], after: [] };
    this.cursors.assertFree(current.id, named.before, named.after);
    await this.locks?.assertFree({ artifactId: current.id, actor, before: current.markdown, after, blocks: named, isRename: change.isRename });
  }

  /** Where the user's cursor is in a document, so that an agent leaves that block alone; null when it has left. */
  async holdCursor(threadId: string, docId: number, cursor: CursorBlock | null): Promise<void> {
    const stored = await this.stored(threadId, docId);
    if (stored?.artifact.kind === 'doc') {
      this.cursors.set(docId, cursor, stored.blocks);
    }
  }

  /** Every written document of every chat, for a copy the user can read. */
  allDocuments(): Promise<{ id: number; title: string; markdown: string }[]> {
    return this.kept.allDocuments();
  }

  /** Artifacts of the mode's chats that match `query`, a match in the title ahead of one in the text. Hidden chats are left out. */
  search(query: string, mode: ThreadMode, limit = 8): Promise<ArtifactHit[]> {
    return this.kept.search(query, mode, limit);
  }

  list(threadId: string): Promise<ArtifactSummary[]> {
    return this.kept.list(threadId);
  }

  protected stored(threadId: string, docId?: number): Promise<StoredArtifact | null> {
    return this.kept.read(threadId, docId || undefined);
  }

  /** A document by id, or, with no id, the one touched most recently. */
  async get(threadId: string, docId?: number): Promise<Artifact | null> {
    const stored = await this.stored(threadId, docId);

    return stored ? toWholeArtifact(stored) : null;
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  protected async need(threadId: string, docId?: number): Promise<Artifact> {
    return toWholeArtifact(await this.needStored(threadId, docId));
  }

  protected async needStored(threadId: string, docId?: number): Promise<StoredArtifact> {
    const found = docId ? await this.stored(threadId, docId) : null;
    if (found) {
      return found;
    }

    const all = await this.list(threadId);
    const names = all.map((document) => `#${document.id} "${document.title}"`).join(', ');
    if (docId) {
      throw new Error(`There is no artifact #${docId} in this chat.${names ? ` Existing: ${names}.` : ' Call artifact_create first.'}`);
    }

    if (!all.length) {
      throw new Error('There is no artifact yet. Call artifact_create first.');
    }

    if (all.length > 1) {
      throw new Error(`This chat has several artifacts, so pass artifact_id. Existing: ${names}.`);
    }

    return (await this.stored(threadId, all[0].id))!;
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  async resolve(threadId: string, docId?: number): Promise<Artifact | null> {
    return docId || (await this.list(threadId)).length > 0 ? this.need(threadId, docId) : null;
  }

  /** `base`, or `base 2`, `base 3`… when a file of that kind already has the name, since a create with an existing title would replace it. */
  async freeTitle(threadId: string, base: string, kind: ArtifactKind, format?: FileFormat): Promise<string> {
    const taken = new Set(
      (await this.list(threadId)).filter((document) => document.kind === kind && document.format === format).map((document) => document.title.toLowerCase())
    );
    let suffixNumber = 1;
    let name = base;
    while (taken.has(name.toLowerCase())) {
      name = `${base} ${++suffixNumber}`;
    }

    return name;
  }

  /** The file of an Office artifact, or of one of its saved versions. Null for other kinds or an id that is not this chat's. */
  async getBytes(threadId: string, docId: number, versionId?: number): Promise<Uint8Array | null> {
    return toBytes(await this.kept.bytes(threadId, docId, versionId));
  }

  versions(threadId: string, docId: number): Promise<ArtifactVersion[]> {
    return this.kept.versions(threadId, docId);
  }

  /** The blocks of a document with their IDs, for an agent that changes them by ID. */
  async listBlocks(threadId: string, docId?: number): Promise<{ id: string; text: string; tight: boolean }[]> {
    const { blocks } = await this.needStored(threadId, docId);

    return blocks.map(({ id, text, tight }) => ({ id, text, tight }));
  }
}

/** An artifact as callers take it: a document with its blocks. */
export function toWholeArtifact({ artifact, blocks }: StoredArtifact): Artifact {
  return artifact.kind === 'doc' ? { ...artifact, blocks: blocks.map(({ id, text, tight }) => ({ id, text, tight })) } : artifact;
}
