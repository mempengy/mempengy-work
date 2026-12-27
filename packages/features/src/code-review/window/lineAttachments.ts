import type { CommentThread, DiffLine, DiffSide, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import type { PendingDraftBox } from './state';

/** What hangs under one line of the diff: comment threads, AI findings and drafts being written. */
export interface LineAttachments {
  side: DiffSide;
  line: number;
  threads: CommentThread[];
  notes: PrivateNote[];
  drafts: PendingDraftBox[];
}

export type AttachmentIndex = Map<string, LineAttachments>;

export const NO_ATTACHMENTS: AttachmentIndex = new Map();

export function lineKey(side: DiffSide, line: number): string {
  return `${side}:${line}`;
}

/** The side and number a line is commented on: the old side for a removed line, the new side for the rest. */
export function anchorOf(entry: DiffLine): { side: DiffSide; line: number } | null {
  const side: DiffSide = entry.kind === 'del' ? 'old' : 'new';
  const line = side === 'old' ? entry.oldLine : entry.newLine;

  return line === null ? null : { side, line };
}

function slotFor(index: AttachmentIndex, side: DiffSide, line: number): LineAttachments {
  const key = lineKey(side, line);
  let slot = index.get(key);
  if (!slot) {
    slot = { side, line, threads: [], notes: [], drafts: [] };
    index.set(key, slot);
  }

  return slot;
}

/** Sorts a file's threads, findings and drafts by the line they belong to, so a row finds its own without scanning them all. */
export function indexAttachments(
  threads: readonly CommentThread[],
  notes: readonly PrivateNote[],
  drafts: readonly PendingDraftBox[],
  showPrivateNotes: boolean
): AttachmentIndex {
  if (threads.length === 0 && drafts.length === 0 && (!showPrivateNotes || notes.length === 0)) {
    return NO_ATTACHMENTS;
  }

  const index: AttachmentIndex = new Map();
  for (const thread of threads) {
    slotFor(index, thread.side, thread.lineStart).threads.push(thread);
  }

  if (showPrivateNotes) {
    for (const note of notes) {
      if (note.remoteThreadId === null && note.parentNoteId === null) {
        slotFor(index, note.side, note.line).notes.push(note);
      }
    }
  }

  for (const box of drafts) {
    slotFor(index, box.side, box.line).drafts.push(box);
  }

  return index;
}

/** Where the agent's answer to a question asked on a line, with no thread, will appear. */
export function lineAnswerKey(filePath: string, side: DiffSide, line: number): string {
  return `line:${filePath}:${side}:${line}`;
}
