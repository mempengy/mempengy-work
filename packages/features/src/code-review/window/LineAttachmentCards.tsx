import type { PrivateNote, ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { CommentThreadCard, PendingDraftCard } from './CommentThreadCard';
import { lineAnswerKey, type LineAttachments } from './lineAttachments';
import { PendingAnswerBubble } from './PendingAnswerBubble';
import { StandaloneNoteCard } from './StandaloneNoteCard';

/** The comment threads, findings and drafts that sit under one line of the diff. */
export function LineAttachmentCards({
  sessionId,
  filePath,
  source,
  attachments,
  privateNotes,
  showPrivateNotes
}: {
  sessionId: string;
  filePath: string;
  source: ReviewSource;
  attachments: LineAttachments;
  privateNotes: PrivateNote[];
  showPrivateNotes: boolean;
}) {
  return (
    <>
      {attachments.threads.map((thread) => (
        <CommentThreadCard
          key={thread.id}
          sessionId={sessionId}
          source={source}
          thread={thread}
          privateNotes={privateNotes.filter((note) => note.remoteThreadId === thread.id)}
          showPrivateNotes={showPrivateNotes}
        />
      ))}
      {attachments.notes.map((note) => (
        <StandaloneNoteCard
          key={note.id}
          sessionId={sessionId}
          source={source}
          note={note}
          replies={privateNotes.filter((reply) => reply.parentNoteId === note.id)}
        />
      ))}
      {attachments.drafts.map((box) => (
        <PendingDraftCard key={box.id} sessionId={sessionId} source={source} box={box} />
      ))}
      <PendingAnswerBubble answerKey={lineAnswerKey(filePath, attachments.side, attachments.line)} />
    </>
  );
}
