import { Check, ChevronDown, MessageSquare, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ipcErrorMessage, notice, personaName } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { hasPersonaMention, stripPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import type { CommentThread, PrivateNote, ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { lineAnswerKey as lineKey } from './lineAttachments';
import { PendingAnswerBubble } from './PendingAnswerBubble';
import { PrivateAiMessages } from './PrivateAiMessages';
import { remoteLabelOf } from './remote-label';
import { ReviewComposer, type ComposerMode } from './ReviewComposer';
import {
  addPendingAnswer,
  appendPrivateNote,
  closePendingDraftBox,
  closingDraftIds,
  forgetDraftBody,
  rememberDraftBody,
  removeCommentFromState,
  removePrivateNote,
  replaceThread,
  requestClosePendingDraftBox,
  reviewApi,
  type PendingDraftBox
} from './state';
import { ThreadCommentRow } from './ThreadCommentRow';

/** The row a resolved thread folds into. */
function ResolvedThreadRow({ thread, onShow }: { thread: CommentThread; onShow: () => void }) {
  return (
    <div id={`thread-${thread.id}`} className="border-y bg-background px-4 py-1.5 font-sans">
      <button
        type="button"
        data-cr-card
        onClick={onShow}
        className="group flex w-full max-w-4xl items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
      >
        <Check size={13} className="shrink-0 text-success" />
        <span className="tabular-nums">{copy.thread.resolvedSummary(thread.lineStart, thread.comments.length)}</span>
        <span className="inline-flex items-center gap-0.5 font-medium text-foreground/70 group-hover:text-foreground">
          {copy.thread.show}
          <ChevronDown size={12} />
        </span>
      </button>
    </div>
  );
}

/** The thread's top bar: where it lives, how long it is, and Resolve, or Reopen once it is resolved. */
function ThreadHeader({
  thread,
  isRemote,
  remoteName,
  isBusy,
  onResolve,
  onHide
}: {
  thread: CommentThread;
  isRemote: boolean;
  remoteName: string;
  isBusy: boolean;
  onResolve: (resolved: boolean) => void;
  onHide: () => void;
}) {
  return (
    <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-[13px]">
      <MessageSquare size={13} className="text-muted-foreground" />
      <span className="font-medium">{isRemote ? copy.thread.onRemote(remoteName) : copy.thread.localComment}</span>
      <span className="text-xs tabular-nums text-muted-foreground">{`${copy.thread.line(thread.lineStart)} · ${copy.thread.commentCount(thread.comments.length)}`}</span>
      {thread.isResolved && <Badge variant="success">{copy.thread.resolved}</Badge>}
      <span className="flex-1" />
      {thread.isResolved ? (
        <>
          <Button variant="ghost" size="sm" onClick={() => onHide()}>
            {copy.thread.hide}
          </Button>
          <Button variant="outline" size="sm" disabled={isBusy} onClick={() => onResolve(false)}>
            <RotateCcw size={12} />
            {copy.thread.reopen}
          </Button>
        </>
      ) : (
        <Button variant="outline" size="sm" disabled={isBusy} onClick={() => onResolve(true)}>
          <Check size={12} />
          {copy.thread.resolve}
        </Button>
      )}
    </div>
  );
}

export function CommentThreadCard({
  sessionId,
  source,
  thread,
  privateNotes,
  showPrivateNotes
}: {
  sessionId: string;
  source: ReviewSource;
  thread: CommentThread;
  privateNotes: PrivateNote[];
  showPrivateNotes: boolean;
}) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const persona = personaName();
  const [mode, setMode] = useState<ComposerMode>('public');
  const [draftPublic, setDraftPublic] = useState('');
  const [draftPrivate, setDraftPrivate] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isResolvedShown, setIsResolvedShown] = useState(false);

  if (thread.isResolved && !isResolvedShown) {
    return <ResolvedThreadRow thread={thread} onShow={() => setIsResolvedShown(true)} />;
  }

  const isPrivate = isRemote && mode === 'private';

  const setResolved = (resolved: boolean) =>
    void reviewApi
      .setThreadResolved({ sessionId, threadId: thread.id, resolved })
      .then((updated) => {
        if (resolved) {
          setIsResolvedShown(false);
        }

        replaceThread(updated);
      })
      .catch((e) => (notice.value = ipcErrorMessage(e)));

  const moveToPrivate = () => {
    setDraftPrivate(stripPersonaMention(draftPublic, persona));
    setDraftPublic('');
    setMode('private');
  };

  const handleSubmit = async () => {
    const trimmed = (isPrivate ? draftPrivate : draftPublic).trim();
    if (!trimmed) {
      return;
    }

    setIsBusy(true);
    try {
      if (isPrivate) {
        const { runId, userNote } = await reviewApi.askPrivateNote({
          sessionId,
          remoteThreadId: thread.id,
          filePath: thread.filePath,
          side: thread.side,
          line: thread.lineStart,
          question: trimmed
        });
        appendPrivateNote(userNote);
        addPendingAnswer({ key: `thread:${thread.id}`, sessionId, runId });
        setDraftPrivate('');
      } else {
        replaceThread(await reviewApi.replyComment({ sessionId, threadId: thread.id, body: trimmed }));
        if (!isRemote && hasPersonaMention(trimmed, persona)) {
          addPendingAnswer({ key: `thread:${thread.id}`, sessionId });
        }

        setDraftPublic('');
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    setIsBusy(true);
    try {
      const result = await reviewApi.deleteComment({ sessionId, threadId: thread.id, commentId });
      removeCommentFromState(thread.id, commentId, result.threadDeleted);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  const dismissNote = (note: PrivateNote) => {
    void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
    removePrivateNote(note.id);
  };

  const useAsReply = (note: PrivateNote, text: string) => {
    setDraftPublic(note.suggestedReply || text);
    setMode('public');
  };

  return (
    <div id={`thread-${thread.id}`} className="scroll-mt-16 border-y bg-background px-4 py-3 font-sans">
      <div data-cr-card className="max-w-4xl overflow-hidden rounded-xl border bg-card shadow-card">
        <ThreadHeader
          thread={thread}
          isRemote={isRemote}
          remoteName={remoteName}
          isBusy={isBusy}
          onResolve={setResolved}
          onHide={() => setIsResolvedShown(false)}
        />

        <div className="divide-y">
          {thread.comments.map((comment) => (
            <ThreadCommentRow
              key={comment.id}
              comment={comment}
              canDelete={comment.isOwn || !isRemote}
              isBusy={isBusy}
              onDelete={() => void handleDelete(comment.id)}
            />
          ))}
        </div>

        <PendingAnswerBubble answerKey={`thread:${thread.id}`} />

        {isRemote && showPrivateNotes && privateNotes.length > 0 && (
          <PrivateAiMessages notes={privateNotes} remoteName={remoteName} onUseAsReply={useAsReply} onDismiss={dismissNote} />
        )}

        {!thread.isResolved && (
          <div className="border-t">
            <ReviewComposer
              isFlat
              isRemote={isRemote}
              remoteName={remoteName}
              persona={persona}
              mode={mode}
              onModeChange={setMode}
              value={isPrivate ? draftPrivate : draftPublic}
              onValueChange={isPrivate ? setDraftPrivate : setDraftPublic}
              onSubmit={() => void handleSubmit()}
              submitLabel={isRemote ? copy.thread.reply : copy.thread.saveComment}
              onMoveToPrivate={moveToPrivate}
              isBusy={isBusy}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** A new comment on a line, from the + in the gutter or from "Edit & post" on a finding. Unfolds smoothly downward from the line. */
export function PendingDraftCard({ sessionId, source, box }: { sessionId: string; source: ReviewSource; box: PendingDraftBox }) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const persona = personaName();
  const [mode, setMode] = useState<ComposerMode>(box.initialMode);
  const [body, setBody] = useState(box.initialBody);
  const [isBusy, setIsBusy] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const isPrivate = isRemote && mode === 'private';

  const isClosing = closingDraftIds.value.has(box.id);
  const isVisible = isOpen && !isClosing;

  // Mount closed on frame 1 so the grid row expands smoothly downward from the line instead of teleporting code below.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setIsOpen(true));

    return () => cancelAnimationFrame(frame);
  }, []);

  // The + on the line asks whether this box is still empty, so it has to be told what is in it.
  useEffect(() => {
    rememberDraftBody(box.id, body);
  }, [box.id, body]);
  useEffect(() => () => forgetDraftBody(box.id), [box.id]);

  const closeAnimated = () => requestClosePendingDraftBox(box.id);

  const moveToPrivate = () => {
    setBody(stripPersonaMention(body, persona));
    setMode('private');
  };

  const handleSubmit = async () => {
    const trimmed = body.trim();
    if (!trimmed) {
      return;
    }

    setIsBusy(true);
    try {
      if (isPrivate) {
        const { runId, userNote } = await reviewApi.askPrivateNote({ sessionId, filePath: box.filePath, side: box.side, line: box.line, question: trimmed });
        appendPrivateNote(userNote);
        addPendingAnswer({ key: lineKey(box.filePath, box.side, box.line), sessionId, runId });
      } else {
        const created = await reviewApi.createComment({ sessionId, filePath: box.filePath, side: box.side, lineStart: box.line, body: trimmed });
        replaceThread(created);
        if (!isRemote && hasPersonaMention(trimmed, persona)) {
          addPendingAnswer({ key: `thread:${created.id}`, sessionId });
        }
      }

      closePendingDraftBox(box.id);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      className="grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease)]"
      style={{ gridTemplateRows: isVisible ? '1fr' : '0fr', opacity: isVisible ? 1 : 0 }}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="border-y bg-background px-4 py-3 font-sans">
          <div className="max-w-4xl">
            <ReviewComposer
              isRemote={isRemote}
              remoteName={remoteName}
              persona={persona}
              mode={mode}
              onModeChange={setMode}
              value={body}
              onValueChange={setBody}
              onSubmit={() => void handleSubmit()}
              submitLabel={isRemote ? copy.thread.postToRemote(remoteName) : copy.thread.saveComment}
              onCancel={closeAnimated}
              onMoveToPrivate={moveToPrivate}
              isBusy={isBusy}
              rows={3}
              autoFocus
            />
          </div>
        </div>
      </div>
    </div>
  );
}
