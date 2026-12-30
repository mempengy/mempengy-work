import { agentIdOf, type Actor } from '@mempengy/shared/actor';
import { headingOf as blockHeading, type Identified } from '@mempengy/shared/block-ids';
import { splitBlocks } from '@mempengy/shared/block-merge';
import type { BlockWrite } from '@mempengy/shared/block-write';
import type { CursorBlock } from '@mempengy/shared/cursor-block';
import { decodeReferences, retitle } from '@mempengy/shared/doc-title';
import type { ThreadMode } from '@mempengy/shared/events';
import type { Artifact, ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion, FileFormat } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { AnchorFollower } from './anchor-follow';
import { reconcileWrite } from './artifact-reconcile';
import { checkBytes, headingOf, MIME_OF_FORMAT, nameAfterEdit, toBytes, type ArtifactLocks, type People, type WriteOpts } from './artifact-rows';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';
import type { LostComment } from './comment-follow';
import { CursorHolds } from './cursor-hold';
import type { ArtifactChange, ArtifactData, NewFile, StoredArtifact } from './data/types';
import { applyBlockWrites, blocksOfPieces, renderBlocks } from './doc-blocks';

export { headingOf, MAX_OFFICE_BYTES, type People, type WriteOpts } from './artifact-rows';

/** The blocks of a document before a change and after it. */
export interface ChangedBlocks {
  before: Identified[];
  after: Identified[];
}

/** A change that was saved: the artifact as it was, as it is now, and the open comments whose words it took away. */
export interface Committed {
  before: StoredArtifact;
  saved: { artifact: StoredArtifact; lost: LostComment[] } | null;
}

/** Saves that may be overtaken by another save before this one gives up. */
const SAVE_ATTEMPTS = 50;

/** A file as it is stored under a title. */
const toFile = (bytes: Uint8Array, format: string | undefined, title: string): NewFile => ({
  bytes,
  filename: `${title}.${format ?? 'bin'}`,
  contentType: (format && MIME_OF_FORMAT[format]) || 'application/octet-stream'
});

/** An artifact as callers take it: a document with its blocks. */
export function toWholeArtifact({ artifact, blocks }: StoredArtifact): Artifact {
  return artifact.kind === 'doc' ? { ...artifact, blocks: blocks.map(({ id, text, tight }) => ({ id, text, tight })) } : artifact;
}

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore {
  /** Set by the app: told after each change to a chat's documents or files, with the chat, the artifact, its new version and who changed it. */
  onChange?: (threadId: string, artifactId: number, version: number, actor: Actor) => void;

  /** Set by the app: the parts agents hold. Without it nothing is held. */
  locks?: ArtifactLocks;

  /** Set by the app: who else than the user and the persona can be an author. */
  people?: People;

  /** Set by the app: keeps a file's comments on the places they point at. */
  anchors?: AnchorFollower;

  /** The block of each document the user is typing in. */
  private readonly cursors: CursorHolds;

  private readonly writeChains = new Map<number, Promise<unknown>>();

  constructor(
    private readonly kept: ArtifactData,
    now: () => number = Date.now
  ) {
    this.cursors = new CursorHolds(now);
  }

  // Reads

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

  /** A document by id, or, with no id, the one touched most recently. */
  async get(threadId: string, docId?: number): Promise<Artifact | null> {
    const stored = await this.stored(threadId, docId);

    return stored ? toWholeArtifact(stored) : null;
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  async resolve(threadId: string, docId?: number): Promise<Artifact | null> {
    if (docId) {
      return this.need(threadId, docId);
    }

    const existing = await this.list(threadId);

    return existing.length > 0 ? this.need(threadId, docId) : null;
  }

  /** `base`, or `base 2`, `base 3`… when a file of that kind already has the name, since a create with an existing title would replace it. */
  async freeTitle(threadId: string, base: string, kind: ArtifactKind, format?: FileFormat): Promise<string> {
    const existing = await this.list(threadId);
    const taken = new Set(existing.filter((document) => document.kind === kind && document.format === format).map((document) => document.title.toLowerCase()));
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

  /** Who a create call says the artifact is by: "user", the persona or a member of the chat. Undefined when it does not say. */
  authorNamed(threadId: string, name: string | undefined): Actor | undefined {
    const trimmedName = name?.trim();
    if (!trimmedName) {
      return undefined;
    }

    if (trimmedName.toLowerCase() === 'user') {
      return 'user';
    }

    const found = this.people?.find(threadId, trimmedName);
    if (found) {
      return found;
    }

    const others = (this.people?.names(threadId) ?? []).map((takenName) => `"${takenName}"`);
    throw new Error(`There is no one called "${trimmedName}" in this chat. Set author to ${['"user"', ...others].join(', ')}, or leave it out.`);
  }

  // Block writes

  /**
   * The user's edit as operations on blocks, by the IDs the editor and the store share. The user is never refused: a block that is gone
   * is skipped, and one the editor made is added. Only the first edit after an agent write snapshots, as with `save`.
   */
  async saveBlocks(threadId: string, docId: number, operations: BlockWrite[]): Promise<Artifact | null> {
    if (!operations.length) {
      return this.get(threadId, docId);
    }

    return this.serialWrite(docId, async () => {
      const committed = await this.commit(threadId, docId, ({ artifact, blocks: before, isUserEdited }) => {
        if (artifact.kind !== 'doc') {
          return null;
        }

        const revision = artifact.revision + 1;
        const blocks = applyBlockWrites(before, operations, { revision, isLenient: true });

        return {
          set: { title: nameAfterEdit(artifact, renderBlocks(blocks)), revision, ...this.edited('user'), isUserEdited: true, actor: 'user' },
          blocks,
          isSnapshot: !isUserEdited
        };
      });
      if (!committed?.saved) {
        return null;
      }

      await this.keepUp(threadId, committed);
      this.changed(threadId, docId, committed.before.artifact.version, 'user');

      return toWholeArtifact(committed.saved.artifact);
    });
  }

  /**
   * An agent's change as operations on blocks, by ID, written as one new version. A block another actor holds, or the user is typing in,
   * refuses the whole write, as does a block that changed after `baseRevision`. Other blocks may have changed freely.
   */
  async applyBlocks(threadId: string, docId: number | undefined, operations: BlockWrite[], opts: WriteOpts = {}): Promise<Artifact> {
    const { artifact } = await this.needStored(threadId, docId);

    return this.serialWrite(artifact.id, async () => {
      const committed = await this.commit(threadId, artifact.id, async (current) => {
        const { artifact: fresh, blocks: before } = current;
        if (fresh.kind !== 'doc') {
          throw new Error(`#${fresh.id} is not a document, so it has no blocks.`);
        }

        if (opts.baseRevision !== undefined && opts.baseRevision > fresh.revision) {
          throw new Error(`Revision ${opts.baseRevision} of #${fresh.id} does not exist; it is at revision ${fresh.revision}. Call artifact_read.`);
        }

        const next = { version: fresh.version + 1, revision: fresh.revision + 1, actor: opts.actor ?? 'persona' };
        const blocks = applyBlockWrites(before, operations, { baseRevision: opts.baseRevision, revision: next.revision });
        const text = renderBlocks(blocks);
        await this.assertFree(fresh, text, opts, { blocks: { before, after: blocks } });

        return {
          set: { ...next, ...this.edited(next.actor), ...this.reauthored(opts), title: nameAfterEdit(fresh, text), isUserEdited: false },
          blocks,
          isSnapshot: true
        };
      });

      return this.written(threadId, artifact.id, committed, opts);
    });
  }

  // Document & file writes

  /**
   * Agent create. A title that matches an existing artifact of the same kind (ignoring case) replaces that one, so rewriting
   * does not leave duplicates; a new title or a different kind starts a new artifact.
   */
  async create(threadId: string, title: string, markdown: string, { kind = 'doc', ...opts }: { kind?: ArtifactKind } & WriteOpts = {}): Promise<Artifact> {
    if (kind === 'file') {
      throw new Error('Office files are made with createFile.');
    }

    const name = decodeReferences(title).trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || copy.system.artifacts.untitled;
    const existing = await this.list(threadId);
    const same = existing.find((document) => document.kind === kind && document.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.write(threadId, same.id, { title: same.title, markdown, kind, ...opts });
    }

    // A document's text comes in once, as the blocks it is made of; what is stored of it is what those blocks render to.
    const blocks = kind === 'doc' ? blocksOfPieces(splitBlocks(markdown), 1) : [];
    const created = await this.kept.create(threadId, { title: name, kind, markdown, blocks, ...this.born(opts) });
    this.changed(threadId, created.artifact.id, 1, created.artifact.actor);

    return toWholeArtifact(created);
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  async write(
    threadId: string,
    docId: number | undefined,
    { title, markdown, kind, ...opts }: { title?: string; markdown: string; kind?: ArtifactKind } & WriteOpts
  ): Promise<Artifact> {
    const { artifact } = await this.needStored(threadId, docId);
    if (artifact.kind === 'file' || kind === 'file') {
      throw new Error(`#${artifact.id} is an Office file; its text cannot be rewritten as markdown.`);
    }

    if (artifact.kind === 'doc' && (kind ?? 'doc') === 'doc') {
      return this.replaceDocument(threadId, artifact.id, { markdown, title }, opts);
    }

    return this.rewrite(
      threadId,
      artifact.id,
      async (current) => ({
        text: opts.baseVersion === undefined ? markdown : await reconcileWrite(this.kept, threadId, current, { base: opts.baseVersion, incoming: markdown }),
        title,
        kind
      }),
      opts
    );
  }

  /** Agent edit: replaces exact pieces of text as one new version, or changes nothing. Throws a message the model can act on. */
  async edit(threadId: string, docId: number | undefined, { edits, ...opts }: { edits: TextEdit[] } & WriteOpts): Promise<Artifact> {
    const { artifact } = await this.needStored(threadId, docId);
    if (artifact.kind === 'file') {
      throw new Error(`#${artifact.id} is an Office file. Change it with the Office tools, not artifact_edit.`);
    }

    if (artifact.kind === 'doc') {
      throw new Error(`#${artifact.id} is a document: change it with artifact_block, by block ID.`);
    }

    return this.rewrite(threadId, artifact.id, async (current) => ({ text: applyTextEdits(current.artifact.markdown, edits) }), opts);
  }

  /**
   * User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the
   * history. `base` is the text the editor last saw: when it is not what is stored, nothing is written and the stored artifact comes back.
   * A document is saved by `saveBlocks`, and a file by `saveBytes`.
   */
  async save(threadId: string, docId: number, edited: string, base?: string): Promise<Artifact | null> {
    const committed = await this.commit(threadId, docId, ({ artifact, isUserEdited }) => {
      if (artifact.kind === 'file' || (base !== undefined && base !== artifact.markdown) || edited === artifact.markdown) {
        return null;
      }

      if (artifact.kind === 'doc') {
        throw new Error(`#${artifact.id} is a document: it is saved as operations on its blocks.`);
      }

      return {
        set: { markdown: edited, revision: artifact.revision + 1, ...this.edited('user'), isUserEdited: true, actor: 'user' },
        isSnapshot: !isUserEdited
      };
    });
    if (!committed || committed.before.artifact.kind === 'file') {
      return null;
    }

    if (!committed.saved) {
      return toWholeArtifact(committed.before);
    }

    this.changed(threadId, docId, committed.before.artifact.version, 'user');

    return toWholeArtifact(committed.saved.artifact);
  }

  /**
   * Agent create of a Word, Excel or PowerPoint file. `markdown` is its text rendering (the engine's export), kept for search and for
   * reading without opening the file. Like `create`, a title that already exists for an office file replaces it as a new version.
   */
  async createFile(
    threadId: string,
    title: string,
    { format, bytes, markdown, ...opts }: { format: FileFormat; bytes: Uint8Array; markdown: string } & WriteOpts
  ): Promise<Artifact> {
    checkBytes(bytes);
    const name = decodeReferences(title).trim() || copy.system.artifacts.untitled;
    const existing = await this.list(threadId);
    const same = existing.find((document) => document.kind === 'file' && document.format === format && document.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.writeOffice(threadId, same.id, { bytes, markdown, ...opts });
    }

    const file = toFile(bytes, format, name);
    const created = await this.kept.create(threadId, { title: name, kind: 'file', format, markdown, blocks: [], file, ...this.born(opts) });
    this.changed(threadId, created.artifact.id, 1, created.artifact.actor);

    return toWholeArtifact(created);
  }

  /**
   * The user renames an artifact. Names need not be unique: artifacts are told apart by id. A Markdown document is named by its title,
   * so that line is renamed with it.
   */
  async rename(threadId: string, docId: number, title: string, opts: WriteOpts = {}): Promise<Artifact> {
    const { artifact } = await this.needStored(threadId, docId);
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) {
      throw new Error(copy.system.artifacts.needName);
    }

    if (name.length > 120) {
      throw new Error(copy.system.artifacts.nameTooLong);
    }

    const committed = await this.commit(threadId, artifact.id, async (current) => {
      const revision = current.artifact.revision + 1;
      const set = { title: name, revision, ...this.edited(opts.actor ?? 'persona') };
      if (current.artifact.kind !== 'doc') {
        await this.assertFree(current.artifact, current.artifact.markdown, opts, { isRename: true });

        return { set };
      }

      const blocks = retitleBlocks(current, name, revision);
      await this.assertFree(current.artifact, renderBlocks(blocks), opts, { isRename: true, blocks: { before: current.blocks, after: blocks } });

      return { set, blocks };
    });
    if (committed) {
      await this.keepUp(threadId, committed, opts);
    }

    return this.need(threadId, docId);
  }

  /** The user deletes an artifact, with its history and comments. The agent cannot do this. */
  async remove(threadId: string, docId: number): Promise<void> {
    const { artifact } = await this.needStored(threadId, docId);
    await this.kept.remove(threadId, artifact.id);
  }

  /** Agent write to an Office file: replaces the file and records the old one as a version. */
  async writeOffice(
    threadId: string,
    docId: number | undefined,
    { bytes, markdown, title, ...opts }: { bytes: Uint8Array; markdown: string; title?: string } & WriteOpts
  ): Promise<Artifact> {
    checkBytes(bytes);
    const { artifact } = await this.needStored(threadId, docId);
    if (artifact.kind !== 'file') {
      throw new Error(`#${artifact.id} is not an Office file.`);
    }

    let before: Uint8Array | null = null;
    const committed = await this.commit(threadId, artifact.id, async ({ artifact: current }) => {
      before = await this.bytesToFollow(threadId, current);
      const next = { title: decodeReferences(title ?? '').trim() || current.title, version: current.version + 1, actor: opts.actor ?? 'persona' };

      return {
        set: { ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown, isUserEdited: false },
        file: toFile(bytes, current.format, next.title),
        isSnapshot: true
      };
    });
    this.followAnchors(threadId, artifact, before, bytes);

    return this.written(threadId, artifact.id, committed, opts);
  }

  /**
   * User edit from the Office editor: updates in place. Like `save`, only the first edit after an agent write snapshots.
   * The editor also saves after merging an agent's change; `byUser` false keeps that change credited to the agent.
   */
  async saveBytes(
    threadId: string,
    docId: number,
    { bytes, markdown, byUser = true }: { bytes: Uint8Array; markdown?: string; byUser?: boolean }
  ): Promise<void> {
    checkBytes(bytes);
    let before: Uint8Array | null = null;
    const committed = await this.commit(threadId, docId, async ({ artifact, isUserEdited }) => {
      if (artifact.kind !== 'file') {
        return null;
      }

      before = await this.bytesToFollow(threadId, artifact);
      const content = { set: markdown === undefined ? {} : { markdown }, file: toFile(bytes, artifact.format, artifact.title) };

      return byUser
        ? { ...content, set: { ...content.set, ...this.edited('user'), isUserEdited: true, actor: 'user' as const }, isSnapshot: !isUserEdited }
        : content;
    });
    if (!committed?.saved) {
      return;
    }

    this.followAnchors(threadId, committed.before.artifact, before, bytes);
    if (byUser) {
      this.changed(threadId, docId, committed.before.artifact.version, 'user');
    }
  }

  /** Restoring is itself a write, so it can be undone. */
  async restore(threadId: string, docId: number, versionId: number, opts: WriteOpts = {}): Promise<Artifact | null> {
    const version = await this.kept.version(threadId, docId, versionId);
    if (!version) {
      return this.get(threadId, docId);
    }

    const current = await this.get(threadId, docId);
    if (current?.kind === 'file') {
      const bytes = version.hasFile ? await this.getBytes(threadId, docId, versionId) : null;

      return bytes ? this.writeOffice(threadId, docId, { bytes, markdown: version.markdown, title: version.title, ...opts }) : current;
    }

    if (current?.kind === 'doc') {
      // The version's own blocks come back with the IDs they had, so what hangs on them (locks, comments) is on the same blocks again.
      return this.swapBlocks(threadId, docId, () => ({ pieces: version.blocks, title: version.title }), opts);
    }

    return this.write(threadId, docId, { title: version.title, markdown: version.markdown, ...opts });
  }

  // Internals

  private stored(threadId: string, docId?: number): Promise<StoredArtifact | null> {
    return this.kept.read(threadId, docId || undefined);
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  private async need(threadId: string, docId?: number): Promise<Artifact> {
    return toWholeArtifact(await this.needStored(threadId, docId));
  }

  private async needStored(threadId: string, docId?: number): Promise<StoredArtifact> {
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

  /** An agent's change is refused when it touches the block being typed in, or what another agent holds. The user's never is. */
  private async assertFree(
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

  /** Serialize concurrent async writes to the same artifact so snapshot/block/assertFree never interleave. */
  private serialWrite<Result>(artifactId: number, fn: () => Promise<Result>): Promise<Result> {
    const prev = this.writeChains.get(artifactId) ?? Promise.resolve();
    const next = prev.then(fn, fn).finally(() => {
      if (this.writeChains.get(artifactId) === next) {
        this.writeChains.delete(artifactId);
      }
    });
    this.writeChains.set(artifactId, next);

    return next;
  }

  private nameFor(actor: Actor): string | null {
    return (agentIdOf(actor) && this.people?.nameOf(actor)) || null;
  }

  /** What says a change was made now, and by whom. */
  private edited(actor: Actor) {
    return { updatedAt: Date.now(), editor: actor, editorName: this.nameFor(actor) };
  }

  /** Who a new artifact is by. */
  private born(opts: WriteOpts) {
    const actor = opts.actor ?? 'persona';
    const author = opts.author ?? actor;

    return { actor, author, authorName: this.nameFor(author), ...this.edited(actor) };
  }

  private reauthored(opts: WriteOpts) {
    if (!opts.reauthor) {
      return {};
    }

    const author = opts.author ?? opts.actor ?? 'persona';

    return { author, authorName: this.nameFor(author) };
  }

  private changed(threadId: string, artifactId: number, version: number, actor: Actor) {
    this.onChange?.(threadId, artifactId, version, actor);
  }

  /**
   * Works out a change from the artifact as it is now and saves it, working it out again when someone else saved first. A plan
   * that returns null leaves the artifact as it is. Null when the chat has no such artifact.
   */
  private async commit(
    threadId: string,
    docId: number,
    plan: (current: StoredArtifact) => ArtifactChange | null | Promise<ArtifactChange | null>
  ): Promise<Committed | null> {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const before = await this.stored(threadId, docId);
      if (!before) {
        return null;
      }

      const change = await plan(before);
      if (!change) {
        return { before, saved: null };
      }

      const { version, revision } = before.artifact;
      const outcome = await this.kept.save(threadId, docId, { version, revision, fileKey: before.fileKey }, change);
      if (outcome.isSaved) {
        return { before, saved: outcome };
      }
    }

    throw new Error(`#${docId} kept changing while it was being saved. Read it again and make your change again.`);
  }

  /** Moves the parts agents hold with a document's blocks, and tells the writer of the comments that lost their words. */
  private async keepUp(threadId: string, { before, saved }: Committed, opts: WriteOpts = {}): Promise<void> {
    if (before.artifact.kind !== 'doc') {
      return;
    }

    await this.locks?.follow(threadId, before.artifact.id);
    if (saved?.lost.length) {
      opts.onLost?.(saved.lost);
    }
  }

  /** What follows an agent's write that made a new version. */
  private async written(threadId: string, docId: number, committed: Committed | null, opts: WriteOpts): Promise<Artifact> {
    if (!committed?.saved) {
      return this.need(threadId, docId);
    }

    await this.keepUp(threadId, committed, opts);
    const { artifact } = committed.saved.artifact;
    this.changed(threadId, docId, artifact.version, artifact.actor);

    return toWholeArtifact(committed.saved.artifact);
  }

  /**
   * Swaps every block of a document for new pieces, as one new version: a whole text written, or a version brought back (its pieces
   * carry the IDs they had). Pieces without an ID are new blocks. Nothing is matched with the old blocks, so holding any of them refuses it.
   */
  private async swapBlocks(
    threadId: string,
    docId: number,
    plan: (current: StoredArtifact) => { pieces: { id?: string; text: string; tight: boolean }[]; title?: string },
    opts: WriteOpts
  ): Promise<Artifact> {
    const committed = await this.commit(threadId, docId, async (current) => {
      const { artifact } = current;
      const { pieces, title } = plan(current);
      const next = { version: artifact.version + 1, revision: artifact.revision + 1, actor: opts.actor ?? 'persona' };
      const blocks = blocksOfPieces(pieces, next.revision);
      const text = renderBlocks(blocks);
      await this.assertFree(artifact, text, opts, {
        blocks: { before: current.blocks, after: pieces.map((piece, i) => ({ id: piece.id ?? `new:${i}`, text: piece.text })) }
      });

      return {
        set: { ...next, title: title ?? nameAfterEdit(artifact, text), ...this.edited(next.actor), ...this.reauthored(opts), isUserEdited: false },
        blocks,
        isSnapshot: true
      };
    });

    return this.written(threadId, docId, committed, opts);
  }

  /** A new version of an artifact's text, for one that is not a document or stops or starts being one. */
  private async rewrite(
    threadId: string,
    docId: number,
    plan: (current: StoredArtifact) => Promise<{ text: string; title?: string; kind?: ArtifactKind }>,
    options: WriteOpts
  ): Promise<Artifact> {
    const committed = await this.commit(threadId, docId, async (current) => {
      const { artifact } = current;
      const { text, title, kind = artifact.kind } = await plan(current);
      await this.assertFree(artifact, text, options);
      const actor = options.actor ?? 'persona';
      const revision = artifact.revision + 1;
      // A file of another kind becoming a document: its text is split into blocks, once.
      const pieces = kind === 'doc' ? splitBlocks(text) : [];
      const name = decodeReferences(title ?? '').trim() || (kind === 'doc' ? headingOf(text) : undefined) || artifact.title;

      return {
        set: {
          kind,
          title: name,
          version: artifact.version + 1,
          revision,
          actor,
          ...this.edited(actor),
          ...this.reauthored(options),
          ...(kind === 'doc' ? {} : { markdown: text }),
          isUserEdited: false
        },
        ...(kind === 'doc' || artifact.kind === 'doc' ? { blocks: blocksOfPieces(pieces, revision) } : {}),
        isSnapshot: true
      };
    });

    return this.written(threadId, docId, committed, options);
  }

  /**
   * A whole text written over a document. Its blocks are all new: nothing is matched with the old ones, so a lock or an open comment of
   * the old ones is gone with them. A write that says the version it was made on is refused when the document has moved on since.
   */
  private replaceDocument(threadId: string, docId: number, { markdown, title }: { markdown: string; title?: string }, opts: WriteOpts): Promise<Artifact> {
    const pieces = splitBlocks(markdown);

    return this.swapBlocks(
      threadId,
      docId,
      ({ artifact, isUserEdited }) => {
        const { baseVersion } = opts;
        if (baseVersion !== undefined && baseVersion > artifact.version) {
          throw new Error(`Version ${baseVersion} of #${artifact.id} does not exist; it is at version ${artifact.version}. Call artifact_read.`);
        }

        if (baseVersion !== undefined && (baseVersion < artifact.version || isUserEdited)) {
          throw new Error(
            `#${artifact.id} changed since you read it (you read version ${baseVersion}, it is now version ${artifact.version}${isUserEdited ? ", with the user's edits" : ''}). Call artifact_read and change it with artifact_edit or artifact_block, which keep what others wrote.`
          );
        }

        return { pieces, title: decodeReferences(title ?? '').trim() || headingOf(renderBlocks(pieces)) || artifact.title };
      },
      opts
    );
  }

  /** The file as it is, when its comments are to be moved by the write about to be made. */
  private async bytesToFollow(threadId: string, file: { id: number; format?: FileFormat }): Promise<Uint8Array | null> {
    return file.format && this.anchors?.canFollow(file.format) ? this.getBytes(threadId, file.id) : null;
  }

  private followAnchors(threadId: string, file: { id: number; format?: FileFormat }, before: Uint8Array | null, after: Uint8Array) {
    if (before && file.format) {
      this.anchors?.follow({ threadId, docId: file.id, format: file.format, before, after });
    }
  }
}

/** A document is named by its first block, a level one heading: renaming it changes that block, or adds one. It is no new version. */
function retitleBlocks({ blocks }: StoredArtifact, name: string, revision: number) {
  const [first] = blocks;
  const isTitled = Boolean(first && blockHeading(first.text)?.level === 1);
  const titled = retitle(isTitled ? first.text : '', name).trim();
  const operations: BlockWrite[] = isTitled ? [{ kind: 'update', id: first.id, text: titled }] : [{ kind: 'insert', after: null, text: titled, tight: false }];

  return applyBlockWrites(blocks, operations, { revision, isLenient: true });
}
