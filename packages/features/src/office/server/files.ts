import { NO_BLOCK, type Artifact, type Actor } from '@mempengy/shared/feature-api/shared';
import { type ArtifactStore, inFolders, ClaimGuard, type ClaimAccess, type Part, threadOf, type ToolConfig } from '@mempengy/feature-api/main';
import type { OfficeFormat } from '@mempengy/shared/features/office/common/format';
import { officeLinkMarker, type CellWrite, type SlideSpot } from '@mempengy/shared/features/office/common/live';
import type { OfficeLive } from './live';
import type { Redo } from '@mempengy/shared/features/office/common/engine/pptx-replace';
import {
  blankOffice,
  explain,
  firstSheet,
  redoSlide,
  slideContents,
  textOf,
  withDocument,
  withReplica,
  type DeckSlide,
  type Doc
} from '@mempengy/shared/features/office/common/engine/office';
import { isCellWriteIn, rangePartOf } from './claim-rules';

type OfficeArtifact = Artifact & { format: OfficeFormat };
type Edit = (doc: Doc, artifact: Artifact) => Promise<string[]> | string[];
type Writes = { sheet?: string; cells: CellWrite[] };
type OpenEditor = Awaited<ReturnType<OfficeLive['begin']>> | undefined;

interface OpenFile {
  artifact: OfficeArtifact;
  bytes: Uint8Array;
  open: OpenEditor;
}

interface Edited {
  out: Uint8Array;
  notes: string[];
  /** What an open editor merges to show a deck change. */
  update?: Uint8Array;
  at?: SlideSpot;
  /** The sheet that was written to. */
  sheet?: string;
}

interface SlideRequest {
  taskId: string;
  id: number | undefined;
  slide: number;
  spec: DeckSlide;
  cfg: ToolConfig;
  redo: Redo;
}

/** What a change to a file touches, as claims name it, and what its maker then holds. */
interface Touched {
  isTouched: (part: string) => boolean;
  parts: Part[];
}

function touchedCells(sheet: string, { cells }: Writes): Touched {
  const range = rangePartOf(sheet, cells);

  return { isTouched: (part) => isCellWriteIn(part, sheet, cells), parts: range ? [{ part: range, blockId: NO_BLOCK }] : [] };
}

/** By slide. A slide added or removed moves the ones after it, so those count as changed, and nothing is taken. */
async function touchedSlides(before: Uint8Array, after: Uint8Array): Promise<Touched> {
  const [old, now] = await Promise.all([slideContents(before), slideContents(after)]);
  const changed = Array.from({ length: Math.max(old.length, now.length) }, (_, i) => i)
    .filter((i) => old[i] !== now[i])
    .map((i) => `slide:${i + 1}`);

  return {
    isTouched: (part) => changed.length > 0 && (part === 'page' || changed.includes(part)),
    parts: old.length === now.length ? changed.map((part) => ({ part, blockId: NO_BLOCK })) : []
  };
}

const CHANGED_MEANWHILE = 'The file changed while this edit was prepared. Read it again with office_outline and retry.';

/** Runs the edit on the open editor's replica when there is one, so what the user typed is part of the result. */
async function applyEdit(file: OpenFile, fn: Edit, writes: Writes | undefined): Promise<Edited> {
  const { artifact, bytes, open } = file;
  let sheet = writes?.sheet;
  if (artifact.format === 'pptx' && open?.seed && open.state) {
    const { out, update, at, result } = await withReplica(open.seed, open.state, (doc) => fn(doc, artifact));

    return { out, update, at, notes: result, sheet };
  }

  const { out, notes } = await withDocument(bytes, artifact.format, async (doc) => {
    if (writes) {
      sheet ??= firstSheet(doc);
    }

    const notes = await fn(doc, artifact);

    return { out: await doc.export(), notes };
  });

  return { out, notes, sheet };
}

/** Who is calling, and what others hold. */
export interface Callers {
  actorOf?: (threadId: string) => Actor;
  claims?: ClaimAccess;
}

/** The chat's Excel and PowerPoint files, as the tools read and change them. */
export class OfficeFiles {
  /**
   * Writes to one file run one after another, so two edits started together both land: each reads the file as the last one left it.
   * A failed write does not hold up the next one.
   */
  private readonly queues = new Map<number, Promise<unknown>>();

  readonly guard: ClaimGuard;
  private readonly actorOf: (threadId: string) => Actor;

  constructor(
    readonly store: ArtifactStore,
    private readonly resourceThreadId: (threadId: string) => string,
    private readonly live: OfficeLive | undefined,
    { actorOf = () => 'persona', claims }: Callers = {}
  ) {
    this.actorOf = actorOf;
    this.guard = new ClaimGuard(claims, { resourceThreadId, actorOf }, (threadId, artifactId) => store.listBlocks(threadId, artifactId));
  }

  readonly taskOf = (cfg: Parameters<typeof threadOf>[0]) => threadOf(cfg, this.resourceThreadId);

  /** The actor of a call: the chat that is working, as in artifactTools. */
  readonly actorFor = (cfg: ToolConfig) => this.actorOf(threadOf(cfg));

  private serial<TResult>(fileId: number, fn: () => Promise<TResult>): Promise<TResult> {
    const next = (this.queues.get(fileId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.queues.set(fileId, next);
    const done = () => {
      if (this.queues.get(fileId) === next) {
        this.queues.delete(fileId);
      }
    };

    next.then(done, done);

    return next;
  }

  /** The Office artifact a call refers to, and its file. */
  readonly target = async (taskId: string, id: number | undefined): Promise<{ artifact: OfficeArtifact; bytes: Uint8Array }> => {
    const all = (await this.store.list(taskId)).filter((doc) => doc.kind === 'file');
    const onlyId = all.length === 1 ? all[0].id : undefined;
    const chosenId = id || onlyId;
    const artifact = chosenId ? await this.store.get(taskId, chosenId) : null;
    if (!artifact || artifact.kind !== 'file' || !artifact.format) {
      if (id) {
        throw new Error(`#${id} is not an Excel or PowerPoint file in this chat. Use artifact_list.`);
      }

      if (!all.length) {
        throw new Error('There is no Office file in this chat yet. Create one with office_create.');
      }

      throw new Error(`This chat has several Office files, so pass artifact_id: ${all.map((doc) => `#${doc.id} "${doc.title}" (${doc.format})`).join(', ')}.`);
    }

    const bytes = await this.store.getBytes(taskId, artifact.id);
    if (!bytes) {
      throw new Error(`#${artifact.id} has no file stored.`);
    }

    return { artifact: artifact as OfficeArtifact, bytes };
  };

  /** Nothing waits between this read and the write that follows, so the file's version cannot change in between. */
  private async assertUnchanged(taskId: string, artifact: OfficeArtifact): Promise<void> {
    const now = await this.store.get(taskId, artifact.id);
    if (!now || now.version !== artifact.version) {
      throw new Error(CHANGED_MEANWHILE);
    }
  }

  /**
   * Opens the file, lets `fn` change it, and stores the result as a new version. Nothing is stored if `fn` throws.
   * A file the user has open also gets the change merged into its editor. For Excel that takes `writes`, the cells written.
   */
  readonly change = async (taskId: string, id: number | undefined, fn: Edit, how: { writes?: Writes; cfg: ToolConfig }) =>
    this.serial((await this.target(taskId, id)).artifact.id, async () => {
      // Saves what the user typed before the file is read.
      const open = await this.live?.begin((await this.target(taskId, id)).artifact.id);
      const { artifact, bytes } = await this.target(taskId, id);
      try {
        const edited = await applyEdit({ artifact, bytes, open }, fn, how.writes);
        const text = await textOf(edited.out, artifact.format);
        const touched = await this.touchedBy(how, { artifact, bytes, open }, edited);
        this.assertUnchanged(taskId, artifact);
        const next = await this.writeClaimed(how.cfg, { taskId, artifactId: artifact.id, bytes: edited.out, markdown: text }, touched);
        await this.showInEditor(next, edited, open, how.writes);

        return [
          `Updated #${next.id} "${next.title}" to version ${next.version}.`,
          ...edited.notes,
          ...(await this.lostPins(taskId, next.id)),
          `Link it in chat with ${officeLinkMarker(next.id, next.title)} on its own line.`
        ].join('\n');
      } catch (e) {
        throw explain(e);
      }
    });

  /** What the change touched, when anything claimed or to be claimed depends on it. */
  private async touchedBy(how: { writes?: Writes; cfg: ToolConfig }, file: OpenFile, edited: Edited): Promise<Touched | undefined> {
    const { artifact, bytes, open } = file;
    if (!(await this.guard.isTracking(how.cfg, artifact.id))) {
      return undefined;
    }

    if (how.writes) {
      return touchedCells(edited.sheet!, how.writes);
    }

    // An open deck is compared as its editor holds it, which may spell what did not change another way than the stored file.
    const replica = open?.seed && open.state ? await withReplica(open.seed, open.state, () => null) : undefined;
    const before = replica?.out ?? bytes;

    return touchedSlides(before, edited.out);
  }

  /** Stores a new version of a file, unless it would change what another agent holds. */
  private async writeClaimed(
    cfg: ToolConfig,
    write: { taskId: string; artifactId: number; bytes: Uint8Array; markdown: string },
    touched: Touched | undefined
  ) {
    const { taskId, artifactId, bytes, markdown } = write;
    if (touched) {
      await this.guard.assertFree(cfg, artifactId, touched.isTouched);
    }

    const next = await this.store.writeOffice(taskId, artifactId, { bytes, markdown, actor: this.actorFor(cfg) });
    if (touched) {
      await this.guard.take(cfg, next.id, touched.parts);
    }

    return next;
  }

  /** If the editor cannot take the change, its pane reopens the stored file instead. */
  private async showInEditor(next: { id: number; version: number }, edited: Edited, open: OpenEditor, writes: Writes | undefined) {
    if (!open) {
      return;
    }

    if (edited.update) {
      await this.live!.apply(next.id, next.version, { format: 'pptx', update: edited.update, at: edited.at });
    } else if (writes && edited.sheet) {
      await this.live!.apply(next.id, next.version, { format: 'xlsx', sheet: edited.sheet, cells: writes.cells });
    }
  }

  /** Renders one slide again. An open editor cannot merge a rebuilt slide, so the file is stored and the pane reopens it. */
  readonly replaceOne = async (request: SlideRequest) => {
    const { taskId, id } = request;

    return this.serial((await this.target(taskId, id)).artifact.id, async () => {
      // Saves what the user typed before the file is read.
      const open = await this.live?.begin((await this.target(taskId, id)).artifact.id);
      const { artifact, bytes } = await this.target(taskId, id);
      if (artifact.format !== 'pptx') {
        throw new Error('office_pptx_replace_slide works on PowerPoint files only.');
      }

      try {
        return await this.redo(request, artifact, bytes, open);
      } catch (e) {
        throw explain(e);
      }
    });
  };

  private async redo(request: SlideRequest, artifact: OfficeArtifact, bytes: Uint8Array, open: OpenEditor): Promise<string> {
    const { taskId, slide, spec, cfg, redo } = request;
    let current = bytes;
    if (open?.seed && open.state) {
      const replica = await withReplica(open.seed, open.state, () => null);
      current = replica.out;
    }

    const redone = await redoSlide(current, slide, spec, { resolveImage: (path) => inFolders(cfg, path), redo });
    const text = await textOf(redone.bytes, 'pptx');
    const touched = (await this.guard.isTracking(cfg, artifact.id)) ? await touchedSlides(current, redone.bytes) : undefined;
    this.assertUnchanged(taskId, artifact);
    const next = await this.writeClaimed(cfg, { taskId, artifactId: artifact.id, bytes: redone.bytes, markdown: text }, touched);
    const lint = redone.warnings.length ? [`Layout problems to fix:\n- ${redone.warnings.join('\n- ')}`] : [];

    return [
      `${redo.insert ? 'Inserted' : 'Replaced'} slide ${slide} of #${next.id} "${next.title}" (theme ${redone.theme}), now version ${next.version}.`,
      ...lint,
      ...(await this.lostPins(taskId, next.id)),
      `Link it in chat with ${officeLinkMarker(next.id, next.title)} on its own line.`
    ].join('\n');
  }

  /** Says which comments a change took the target from: the writer knows what became of it. */
  private async lostPins(taskId: string, id: number): Promise<string[]> {
    const lost = (await this.store.anchors?.settled(taskId, id)) ?? [];

    return lost.length
      ? [
          `Your change removed what ${lost.length === 1 ? 'comment' : 'comments'} ${lost.map((comment) => `#${comment.id} (${comment.quote})`).join(', ')} pointed at. For each one that still applies, say in a reply with artifact_comment_reply where it went or why it no longer applies.`
        ]
      : [];
  }

  /** A file the user just started, with nothing in it yet. */
  readonly isBlankFile = async (taskId: string, id: number, format: OfficeFormat) => {
    const stored = (await this.store.get(taskId, id))?.markdown.trim();
    const blank = await textOf(await blankOffice(format), format);

    return stored === blank.trim();
  };

  /** Reads from the file without changing it. */
  readonly read = async <TResult>(cfg: ToolConfig, id: number | undefined, fn: (doc: Doc, artifact: Artifact) => TResult | Promise<TResult>) => {
    const { artifact, bytes } = await this.target(this.taskOf(cfg), id);
    await this.guard.renew(cfg, artifact.id);
    try {
      return await withDocument(bytes, artifact.format, (doc) => fn(doc, artifact));
    } catch (e) {
      throw explain(e);
    }
  };
}
