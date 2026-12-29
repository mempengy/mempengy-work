import type { FileAnchor } from '@mempengy/shared/ipc';
import { anchorAtFile, canFollowAnchors, followAnchorsOfFile } from './file-engine';
import type { ArtifactStore } from './artifacts';
import type { CommentData } from './data/types';
import type { LostComment } from './comment-follow';

/** The anchor for a place the user picked in a file, read from the file as it is stored. */
export async function anchorFor(
  files: Pick<ArtifactStore, 'get' | 'getBytes'>,
  threadId: string,
  docId: number,
  spot: unknown
): Promise<{ anchor: FileAnchor; quote: string } | undefined> {
  const format = (await files.get(threadId, docId))?.format;
  const bytes = format ? await files.getBytes(threadId, docId) : null;

  return format && bytes ? anchorAtFile(format, bytes, spot) : undefined;
}

/** A file as it was and as it is now written. */
export interface FileWrite {
  threadId: string;
  docId: number;
  format: string;
  before: Uint8Array;
  after: Uint8Array;
}

/**
 * Keeps each comment of a file on its place when the file changes, whoever changed it. Reading a file takes a moment, so the writes
 * of one file are followed one after another, and `settled` waits for them. Where a comment points is the file engine's to say.
 */
export class AnchorFollower {
  private queues = new Map<string, Promise<void>>();
  /** Open comments that lost their target and have not been reported yet. */
  private lost = new Map<string, LostComment[]>();

  constructor(
    private readonly comments: Pick<CommentData, 'list' | 'setPin'>,
    private readonly onMoved: (threadId: string, docId: number) => void
  ) {}

  /** Whether comments on files of the format are kept in place. */
  canFollow = (format: string): boolean => canFollowAnchors(format);

  follow(write: FileWrite): void {
    const key = `${write.threadId}:${write.docId}`;
    const next = (this.queues.get(key) ?? Promise.resolve())
      .then(() => this.move(write, key))
      // A failure with the comments never fails the write, which has been made.
      .catch((e) => console.error('Could not move the comments with the file', e));
    this.queues.set(key, next);
  }

  /** A comment's anchor and what its passage is called, once the writes so far are followed. Null for a comment with no anchor. */
  async anchorOf(threadId: string, docId: number, commentId: number): Promise<{ anchor: FileAnchor; quote: string } | null> {
    const comment = (await this.threads({ threadId, docId })).find((candidate) => candidate.id === commentId);

    return comment?.pin ? { anchor: comment.pin, quote: comment.quote } : null;
  }

  /** Once every write so far is followed: the comments that lost their target since the last call. */
  async settled(threadId: string, docId: number): Promise<LostComment[]> {
    const key = `${threadId}:${docId}`;
    await this.queues.get(key);
    const lost = this.lost.get(key) ?? [];
    this.lost.delete(key);

    return lost;
  }

  private threads = async ({ threadId, docId }: Pick<FileWrite, 'threadId' | 'docId'>) =>
    (await this.comments.list(threadId, docId)).filter((comment) => comment.parentId === null);

  private async move(write: FileWrite, key: string) {
    const threads = await this.threads(write);
    if (!threads.length) {
      return;
    }

    const followed = await followAnchorsOfFile(
      write.format,
      write.before,
      write.after,
      threads.map((comment) => ({ anchor: comment.pin, quote: comment.quote }))
    );
    let isMoved = false;
    for (let i = 0; i < threads.length; i++) {
      const comment = threads[i];
      const next = followed[i];
      if (!next || (next.quote === comment.quote && JSON.stringify(next.anchor) === JSON.stringify(comment.pin))) {
        continue;
      }

      if (next.isNewlyLost && !comment.resolved) {
        this.lost.set(key, [...(this.lost.get(key) ?? []), { id: comment.id, quote: next.quote }]);
      }

      await this.comments.setPin(write.threadId, comment.id, next.anchor, next.quote);
      isMoved = true;
    }

    if (isMoved) {
      this.onMoved(write.threadId, write.docId);
    }
  }
}
