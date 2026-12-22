import type { DatabaseSync } from 'node:sqlite';
import { and, asc, desc, eq, notInArray } from 'drizzle-orm';
import { orm } from './migrations';
import { artifactVersions, artifacts, comments } from './schema';
import type { Artifact, ArtifactKind, ArtifactSummary, ArtifactVersion, Authorship, OfficeFormat } from '../shared/ipc';
import { memberIdOf, toActor, type Actor } from '../shared/actor';

/**
 * Who a write is by, and (later) the text it was based on. Every agent write takes one; the default is the persona.
 * `author` is who a new artifact is by when that is not the one writing it. `reauthor` sets it on an existing artifact too,
 * for a create that fills an empty placeholder.
 */
export interface WriteOpts {
  actor?: Actor;
  baseVersion?: number;
  author?: Actor;
  reauthor?: boolean;
}

/** The people an artifact can be by, as the app knows them. */
export interface People {
  /** The persona's or a huddle member's name; undefined when there is no such member. */
  nameOf: (actor: Actor) => string | undefined;
  /** The persona or a member of this chat, by name. */
  find: (threadId: string, name: string) => Actor | undefined;
  /** The names `find` accepts in this chat. */
  names: (threadId: string) => string[];
}

const KEEP_VERSIONS = 50;
/** Office files are whole copies, not text, so fewer are kept. */
const KEEP_OFFICE_VERSIONS = 15;

/** Same ceiling as opening a file from the workspace. */
export const MAX_OFFICE_BYTES = 30 * 1024 * 1024;

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */
import { pendingCount } from '../shared/outline';
import { mergeMarkdown } from '../shared/block-merge';
import { copy } from '../themes/active';

export const headingOf = (md: string) => md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim();

const toKind = (k: unknown): ArtifactKind => (k === 'flow' || k === 'a2ui' || k === 'html' || k === 'office' ? k : 'doc');
const toFormat = (f: unknown): OfficeFormat | undefined => (f === 'xlsx' || f === 'pptx' ? f : undefined);

/** `bytes` stays out of this: the file travels on its own so listing and reading never haul megabytes around. */
type AuthorColumns = Pick<typeof artifacts.$inferSelect, 'actor' | 'createdAt' | 'author' | 'authorName' | 'editor' | 'editorName'>;

const authorship = (r: AuthorColumns): Authorship => ({
  createdAt: r.createdAt,
  author: r.author ? toActor(r.author) : null,
  editor: toActor(r.editor ?? r.actor),
  ...(r.authorName ? { authorName: r.authorName } : {}),
  ...(r.editorName ? { editorName: r.editorName } : {})
});

const toArtifact = (
  r: Pick<typeof artifacts.$inferSelect, 'id' | 'kind' | 'format' | 'title' | 'markdown' | 'version' | 'updatedAt'> & AuthorColumns
): Artifact => {
  const kind = toKind(r.kind);

  return {
    id: r.id,
    kind,
    title: r.title,
    markdown: r.markdown,
    version: r.version,
    updatedAt: r.updatedAt,
    actor: toActor(r.actor),
    ...authorship(r),
    ...(kind === 'office' ? { format: toFormat(r.format) } : {})
  };
};

const META = {
  id: artifacts.id,
  threadId: artifacts.threadId,
  kind: artifacts.kind,
  format: artifacts.format,
  title: artifacts.title,
  markdown: artifacts.markdown,
  version: artifacts.version,
  updatedAt: artifacts.updatedAt,
  userEdited: artifacts.userEdited,
  actor: artifacts.actor,
  createdAt: artifacts.createdAt,
  author: artifacts.author,
  authorName: artifacts.authorName,
  editor: artifacts.editor,
  editorName: artifacts.editorName
};

const toBytes = (b: Uint8Array | null | undefined): Uint8Array | null => (b ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null);

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore {
  private orm;
  /** Set by the app: told after each change to a chat's documents or files, with the chat, the artifact, its new version and who changed it. */
  onChange?: (threadId: string, artifactId: number, version: number, actor: Actor) => void;
  /** Set by the app: who else than the user and the persona can be an author. */
  people?: People;
  constructor(db: DatabaseSync) {
    this.orm = orm(db);
  }

  /** Who a create call says the artifact is by: "user", the persona or a member of the chat. Undefined when it does not say. */
  authorNamed(threadId: string, name: string | undefined): Actor | undefined {
    const n = name?.trim();
    if (!n) {
      return undefined;
    }

    if (n.toLowerCase() === 'user') {
      return 'user';
    }

    const found = this.people?.find(threadId, n);
    if (found) {
      return found;
    }

    const others = (this.people?.names(threadId) ?? []).map((x) => `"${x}"`);
    throw new Error(`There is no one called "${n}" in this chat. Set author to ${['"user"', ...others].join(', ')}, or leave it out.`);
  }

  private nameFor(actor: Actor): string | null {
    return (memberIdOf(actor) && this.people?.nameOf(actor)) || null;
  }

  /** The columns that say a change was made now, and by whom. */
  private edited(actor: Actor) {
    return { updatedAt: Date.now(), editor: actor, editorName: this.nameFor(actor) };
  }

  /** The columns of a new artifact. */
  private born(opts: WriteOpts) {
    const actor = opts.actor ?? 'persona';
    const author = opts.author ?? actor;
    const edited = this.edited(actor);

    return { actor, author, authorName: this.nameFor(author), createdAt: edited.updatedAt, ...edited };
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

  /** Every written document of every chat, for a copy the user can read. */
  allDocuments(): { id: number; title: string; markdown: string }[] {
    return this.orm
      .select({ id: artifacts.id, title: artifacts.title, markdown: artifacts.markdown })
      .from(artifacts)
      .where(eq(artifacts.kind, 'doc'))
      .orderBy(asc(artifacts.id))
      .all();
  }

  list(threadId: string): ArtifactSummary[] {
    const rows = this.orm
      .select({
        id: artifacts.id,
        kind: artifacts.kind,
        format: artifacts.format,
        title: artifacts.title,
        markdown: artifacts.markdown,
        version: artifacts.version,
        updatedAt: artifacts.updatedAt,
        actor: artifacts.actor,
        createdAt: artifacts.createdAt,
        author: artifacts.author,
        authorName: artifacts.authorName,
        editor: artifacts.editor,
        editorName: artifacts.editorName
      })
      .from(artifacts)
      .where(eq(artifacts.threadId, threadId))
      .orderBy(asc(artifacts.id))
      .all();

    return rows.map((r) => {
      const kind: ArtifactKind = toKind(r.kind);

      return {
        id: r.id,
        kind,
        title: r.title,
        version: r.version,
        updatedAt: r.updatedAt,
        actor: toActor(r.actor),
        ...authorship(r),
        ...(kind === 'office' ? { format: toFormat(r.format) } : {}),
        pending: kind === 'doc' ? pendingCount(r.markdown) : 0
      };
    });
  }

  /** A document by id, or, with no id, the one touched most recently. */
  get(threadId: string, docId?: number): Artifact | null {
    const q = this.orm.select(META).from(artifacts);
    const r = docId
      ? q.where(and(eq(artifacts.id, docId), eq(artifacts.threadId, threadId))).get()
      : q.where(eq(artifacts.threadId, threadId)).orderBy(desc(artifacts.updatedAt), desc(artifacts.id)).limit(1).get();

    return r ? toArtifact(r) : null;
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  private need(threadId: string, docId?: number): Artifact {
    const all = this.list(threadId);
    const names = all.map((d) => `#${d.id} "${d.title}"`).join(', ');
    if (docId) {
      const a = this.get(threadId, docId);
      if (a) {
        return a;
      }

      throw new Error(`There is no artifact #${docId} in this chat.${names ? ` Existing: ${names}.` : ' Call artifact_create first.'}`);
    }

    if (!all.length) {
      throw new Error('There is no artifact yet. Call artifact_create first.');
    }

    if (all.length > 1) {
      throw new Error(`This chat has several artifacts, so pass artifact_id. Existing: ${names}.`);
    }

    return this.get(threadId, all[0].id)!;
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  resolve(threadId: string, docId?: number): Artifact | null {
    return docId || this.list(threadId).length > 0 ? this.need(threadId, docId) : null;
  }

  /**
   * Agent create. A title that matches an existing artifact of the same kind (ignoring case) replaces that one, so rewriting
   * does not leave duplicates; a new title or a different kind starts a new artifact.
   */
  create(threadId: string, title: string, markdown: string, kind: ArtifactKind = 'doc', opts: WriteOpts = {}): Artifact {
    if (kind === 'office') {
      throw new Error('Office files are made with createOffice.');
    }

    const name = title.trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || copy.system.artifacts.untitled;
    const same = this.list(threadId).find((d) => d.kind === kind && d.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.write(threadId, same.id, same.title, markdown, kind, opts);
    }

    const born = this.born(opts);
    const r = this.orm
      .insert(artifacts)
      .values({ threadId, title: name, markdown, version: 1, kind, ...born })
      .returning({ id: artifacts.id })
      .get();
    this.changed(threadId, r.id, 1, born.actor);

    return this.need(threadId, r.id);
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  write(threadId: string, docId: number | undefined, title: string | undefined, markdown: string, kind?: ArtifactKind, opts: WriteOpts = {}): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind === 'office' || kind === 'office') {
      throw new Error(`#${cur.id} is an Office file; its text cannot be rewritten as markdown.`);
    }

    if (opts.baseVersion !== undefined) {
      markdown = this.reconcile(cur, opts.baseVersion, markdown);
    }

    this.snapshot(cur);
    const nextKind = kind ?? cur.kind;
    const next = {
      kind: nextKind,
      title: title?.trim() || (nextKind === 'doc' ? headingOf(markdown) : undefined) || cur.title,
      version: cur.version + 1,
      actor: opts.actor ?? 'persona'
    };
    this.orm
      .update(artifacts)
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown, userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /**
   * A write that says which version it was based on must not silently overwrite a newer one. A document merges the change with what is
   * stored now (the user's edits included), as far as the blocks allow. Anything else is refused, so the agent reads the text again.
   */
  private reconcile(cur: Artifact, base: number, incoming: string): string {
    if (base > cur.version) {
      throw new Error(`Version ${base} of #${cur.id} does not exist; it is at version ${cur.version}. Call artifact_read.`);
    }

    const userEdited = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 1;
    if (base === cur.version && !userEdited) {
      return incoming;
    }

    const baseRow = this.orm
      .select({ markdown: artifactVersions.markdown })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.docId, cur.id), eq(artifactVersions.version, base)))
      .orderBy(asc(artifactVersions.id))
      .limit(1)
      .get();
    if (base === cur.version && !baseRow) {
      return incoming;
    }

    if (cur.kind === 'doc' && baseRow) {
      return mergeMarkdown(baseRow.markdown, incoming, cur.markdown);
    }

    throw new Error(
      `#${cur.id} changed since you read it (you read version ${base}, it is now version ${cur.version}). Call artifact_read and make your change again on the current text.`
    );
  }

  /** Agent edit: replace one exact occurrence. Throws a message the model can act on. */
  edit(threadId: string, docId: number | undefined, oldText: string, newText: string, opts: WriteOpts = {}): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind === 'office') {
      throw new Error(`#${cur.id} is an Office file. Change it with the Office tools, not artifact_edit.`);
    }

    if (!oldText) {
      throw new Error('old_text must not be empty.');
    }

    const n = cur.markdown.split(oldText).length - 1;
    if (n === 0) {
      throw new Error('old_text was not found. Call artifact_read and copy the text exactly.');
    }

    if (n > 1) {
      throw new Error(`old_text matches ${n} places. Include more surrounding text so it is unique.`);
    }

    return this.write(
      threadId,
      cur.id,
      undefined,
      cur.markdown.replace(oldText, () => newText),
      undefined,
      opts
    );
  }

  /**
   * User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the history.
   * A document editor also gives `base`, its text when it was last in step with the store, and its changes since are merged into what
   * is stored now, so a save never undoes a write it has not seen. The other kinds cannot be merged: when `base` is not what is stored,
   * nothing is written and the stored artifact comes back, for the editor to ask the user.
   */
  save(threadId: string, docId: number, edited: string, base?: string): Artifact | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind === 'office') {
      return null;
    } // a file is saved with saveBytes

    if (cur.kind !== 'doc' && base !== undefined && base !== cur.markdown) {
      return cur;
    }

    const markdown = cur.kind === 'doc' && base !== undefined ? mergeMarkdown(base, edited, cur.markdown) : edited;
    if (markdown === cur.markdown) {
      return cur;
    }

    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0;
    if (fresh) {
      this.snapshot(cur);
    }

    const h = cur.kind === 'doc' ? headingOf(markdown) : undefined;
    this.orm
      .update(artifacts)
      .set({ markdown, title: h ?? cur.title, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, docId);
  }

  private checkBytes(bytes: Uint8Array) {
    if (!bytes.byteLength) {
      throw new Error(copy.system.files.empty);
    }

    if (bytes.byteLength > MAX_OFFICE_BYTES) {
      throw new Error(copy.system.files.tooLarge);
    }
  }

  /**
   * Agent create of a Word, Excel or PowerPoint file. `markdown` is its text rendering (the engine's export), kept for search and for
   * reading without opening the file. Like `create`, a title that already exists for an office file replaces it as a new version.
   */
  createOffice(threadId: string, title: string, format: OfficeFormat, bytes: Uint8Array, markdown: string, opts: WriteOpts = {}): Artifact {
    this.checkBytes(bytes);
    const name = title.trim() || copy.system.artifacts.untitled;
    const same = this.list(threadId).find((d) => d.kind === 'office' && d.format === format && d.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.writeOffice(threadId, same.id, bytes, markdown, undefined, opts);
    }

    const born = this.born(opts);
    const r = this.orm
      .insert(artifacts)
      .values({ threadId, title: name, markdown, version: 1, kind: 'office', format, bytes: Buffer.from(bytes), ...born })
      .returning({ id: artifacts.id })
      .get();
    this.changed(threadId, r.id, 1, born.actor);

    return this.need(threadId, r.id);
  }

  /**
   * The user renames an artifact. A name another artifact of the same kind already has is refused, since the agent's create replaces by
   * name and the two would be mixed up. A Markdown document is named by its first heading, so that heading is renamed with it.
   */
  rename(threadId: string, docId: number, title: string, opts: WriteOpts = {}): Artifact {
    const cur = this.need(threadId, docId);
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) {
      throw new Error(copy.system.artifacts.needName);
    }

    if (name.length > 120) {
      throw new Error(copy.system.artifacts.nameTooLong);
    }

    const clash = this.list(threadId).find(
      (d) => d.id !== cur.id && d.kind === cur.kind && d.format === cur.format && d.title.toLowerCase() === name.toLowerCase()
    );
    if (clash) {
      throw new Error(copy.system.artifacts.nameTaken(clash.title));
    }

    const heading = cur.kind === 'doc' ? headingOf(cur.markdown) : undefined;
    const markdown = heading ? cur.markdown.replace(/^(#\s+).+?(\s*#*\s*)$/m, (_m, a: string, z: string) => `${a}${name}${z}`) : cur.markdown;
    this.orm
      .update(artifacts)
      .set({ title: name, markdown, ...this.edited(opts.actor ?? 'persona') })
      .where(eq(artifacts.id, cur.id))
      .run();

    return this.need(threadId, docId);
  }

  /** The user deletes an artifact, with its history and comments. The agent cannot do this. */
  remove(threadId: string, docId: number): void {
    const cur = this.need(threadId, docId);
    this.orm
      .delete(comments)
      .where(and(eq(comments.threadId, threadId), eq(comments.docId, cur.id)))
      .run();
    this.orm.delete(artifacts).where(eq(artifacts.id, cur.id)).run(); // versions go with it
  }

  /** `base`, or `base 2`, `base 3`… when a file of that kind already has the name, since a create with an existing title would replace it. */
  freeTitle(threadId: string, base: string, kind: ArtifactKind, format?: OfficeFormat): string {
    const taken = new Set(
      this.list(threadId)
        .filter((d) => d.kind === kind && d.format === format)
        .map((d) => d.title.toLowerCase())
    );
    let n = 1;
    let name = base;
    while (taken.has(name.toLowerCase())) {
      name = `${base} ${++n}`;
    }

    return name;
  }

  /** Agent write to an Office file: replaces the file and records the old one as a version. */
  writeOffice(threadId: string, docId: number | undefined, bytes: Uint8Array, markdown: string, title?: string, opts: WriteOpts = {}): Artifact {
    this.checkBytes(bytes);
    const cur = this.need(threadId, docId);
    if (cur.kind !== 'office') {
      throw new Error(`#${cur.id} is not an Office file.`);
    }

    this.snapshot(cur);
    const next = { title: title?.trim() || cur.title, version: cur.version + 1, actor: opts.actor ?? 'persona' };
    this.orm
      .update(artifacts)
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown, bytes: Buffer.from(bytes), userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /**
   * User edit from the Office editor: updates in place. Like `save`, only the first edit after an agent write snapshots.
   * The editor also saves after merging an agent's change; `byUser` false keeps that change credited to the agent.
   */
  saveBytes(threadId: string, docId: number, bytes: Uint8Array, markdown?: string, byUser = true) {
    this.checkBytes(bytes);
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind !== 'office') {
      return;
    }

    const content = { bytes: Buffer.from(bytes), ...(markdown === undefined ? {} : { markdown }) };
    if (!byUser) {
      this.orm.update(artifacts).set(content).where(eq(artifacts.id, cur.id)).run();

      return;
    }

    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0;
    if (fresh) {
      this.snapshot(cur);
    }

    this.orm
      .update(artifacts)
      .set({ ...content, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, cur.version, 'user');
  }

  /** The file of an Office artifact, or of one of its saved versions. Null for other kinds or an id that is not this chat's. */
  getBytes(threadId: string, docId: number, versionId?: number): Uint8Array | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind !== 'office') {
      return null;
    }

    if (versionId) {
      return toBytes(
        this.orm
          .select({ bytes: artifactVersions.bytes })
          .from(artifactVersions)
          .where(and(eq(artifactVersions.id, versionId), eq(artifactVersions.docId, docId)))
          .get()?.bytes
      );
    }

    return toBytes(this.orm.select({ bytes: artifacts.bytes }).from(artifacts).where(eq(artifacts.id, docId)).get()?.bytes);
  }

  versions(threadId: string, docId: number): ArtifactVersion[] {
    if (!this.get(threadId, docId)) {
      return [];
    }

    return this.orm
      .select({
        id: artifactVersions.id,
        version: artifactVersions.version,
        title: artifactVersions.title,
        at: artifactVersions.at,
        actor: artifactVersions.actor
      })
      .from(artifactVersions)
      .where(eq(artifactVersions.docId, docId))
      .orderBy(desc(artifactVersions.id))
      .all()
      .map((v) => ({ ...v, actor: toActor(v.actor) }));
  }

  /** Restoring is itself a write, so it can be undone. */
  restore(threadId: string, docId: number, versionId: number, opts: WriteOpts = {}): Artifact | null {
    const r = this.orm
      .select({ title: artifactVersions.title, markdown: artifactVersions.markdown, bytes: artifactVersions.bytes })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.id, versionId), eq(artifactVersions.docId, docId)))
      .get();
    if (!r) {
      return this.get(threadId, docId);
    }

    const cur = this.get(threadId, docId);
    if (cur?.kind === 'office') {
      return r.bytes ? this.writeOffice(threadId, docId, r.bytes, r.markdown, r.title, opts) : cur;
    }

    return this.write(threadId, docId, r.title, r.markdown, undefined, opts);
  }

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  copyThread(fromThreadId: string, toThreadId: string): Map<number, number> {
    const docMap = new Map<number, number>();
    const docs = this.orm.select().from(artifacts).where(eq(artifacts.threadId, fromThreadId)).orderBy(asc(artifacts.id)).all();
    if (!docs.length) {
      return docMap;
    }

    this.orm.transaction((tx) => {
      for (const { id, ...d } of docs) {
        const newId = tx
          .insert(artifacts)
          .values({ ...d, threadId: toThreadId })
          .returning({ id: artifacts.id })
          .get().id;
        docMap.set(id, newId);
        const versions = tx.select().from(artifactVersions).where(eq(artifactVersions.docId, id)).orderBy(asc(artifactVersions.id)).all();
        if (versions.length) {
          tx.insert(artifactVersions)
            // oxlint-disable-next-line no-unused-vars -- `id` is dropped so that each copy gets its own
            .values(versions.map(({ id: _, ...v }) => ({ ...v, docId: newId })))
            .run();
        }
      }
    });

    return docMap;
  }

  private snapshot(a: Artifact) {
    const bytes = a.kind === 'office' ? (this.orm.select({ bytes: artifacts.bytes }).from(artifacts).where(eq(artifacts.id, a.id)).get()?.bytes ?? null) : null;
    this.orm
      .insert(artifactVersions)
      .values({ docId: a.id, version: a.version, title: a.title, markdown: a.markdown, bytes, at: Date.now(), actor: a.actor })
      .run();
    const keep = this.orm
      .select({ id: artifactVersions.id })
      .from(artifactVersions)
      .where(eq(artifactVersions.docId, a.id))
      .orderBy(desc(artifactVersions.id))
      .limit(a.kind === 'office' ? KEEP_OFFICE_VERSIONS : KEEP_VERSIONS);
    this.orm
      .delete(artifactVersions)
      .where(and(eq(artifactVersions.docId, a.id), notInArray(artifactVersions.id, keep)))
      .run();
  }
}
