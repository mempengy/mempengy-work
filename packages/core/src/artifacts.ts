import type { Artifact, ArtifactKind, FileFormat } from '@mempengy/shared/ipc';
import type { Actor } from '@mempengy/shared/actor';
import { splitBlocks } from '@mempengy/shared/block-merge';
import { headingOf as blockHeading } from '@mempengy/shared/block-ids';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { decodeReferences, retitle } from '@mempengy/shared/doc-title';
import { copy } from '@mempengy/themes/active';
import { toWholeArtifact } from './artifact-reads';
import { ArtifactWriter } from './artifact-writer';
import { reconcileWrite } from './artifact-reconcile';
import { checkBytes, headingOf, MIME_OF_FORMAT, type WriteOpts } from './artifact-rows';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';
import type { NewFile, StoredArtifact } from './data/types';
import { applyBlockWrites, blocksOfPieces, renderBlocks } from './doc-blocks';

export { headingOf, MAX_OFFICE_BYTES, type People, type WriteOpts } from './artifact-rows';

/** A file as it is stored under a title. */
const toFile = (bytes: Uint8Array, format: string | undefined, title: string): NewFile => ({
  bytes,
  filename: `${title}.${format ?? 'bin'}`,
  contentType: (format && MIME_OF_FORMAT[format]) || 'application/octet-stream'
});

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore extends ArtifactWriter {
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

  /**
   * Agent create. A title that matches an existing artifact of the same kind (ignoring case) replaces that one, so rewriting
   * does not leave duplicates; a new title or a different kind starts a new artifact.
   */
  async create(threadId: string, title: string, markdown: string, { kind = 'doc', ...opts }: { kind?: ArtifactKind } & WriteOpts = {}): Promise<Artifact> {
    if (kind === 'file') {
      throw new Error('Office files are made with createFile.');
    }

    const name = decodeReferences(title).trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || copy.system.artifacts.untitled;
    const same = (await this.list(threadId)).find((document) => document.kind === kind && document.title.toLowerCase() === name.toLowerCase());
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
    const same = (await this.list(threadId)).find(
      (document) => document.kind === 'file' && document.format === format && document.title.toLowerCase() === name.toLowerCase()
    );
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

  /** The file as it is, when its comments are to be moved by the write about to be made. */
  private async bytesToFollow(threadId: string, file: { id: number; format?: FileFormat }): Promise<Uint8Array | null> {
    return file.format && this.anchors?.canFollow(file.format) ? this.getBytes(threadId, file.id) : null;
  }

  private followAnchors(threadId: string, file: { id: number; format?: FileFormat }, before: Uint8Array | null, after: Uint8Array) {
    if (before && file.format) {
      this.anchors?.follow({ threadId, docId: file.id, format: file.format, before, after });
    }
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

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  async copyThread(fromThreadId: string, toThreadId: string): Promise<Map<number, number>> {
    return new Map(await this.kept.copyThread(fromThreadId, toThreadId));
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
