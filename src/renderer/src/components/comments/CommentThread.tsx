import { Check, Clock, LoaderCircle, Reply, Sparkles, Trash2, Undo2 } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import type { Comment } from '../../../../shared/ipc';
import { isAwaitingReview, replyStart, splitMentions } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { memberLook } from '../../actors/looks';
import { actorName, notice } from '../../state';
import { Button } from '../ui/button';
import { MentionField } from './MentionField';
import { askStatuses, type AskStatus } from './ask-status';
import { useMentionNames } from './use-mentions';
import { focusedComment } from './store';

const when = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type EntryProps = {
  comment: Comment;
  names: string[];
  statuses: AskStatus[];
  onReply: () => void;
};

/** One comment or reply: who wrote it, its words with the mentions marked, and what those it asked are doing. */
function CommentEntry({ comment, names, statuses, onReply }: EntryProps) {
  return (
    <div class="mb-1.5">
      <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span
          class={cn('flex items-center gap-1 font-medium', comment.author === 'persona' ? 'text-primary' : 'text-foreground')}
          style={comment.author.startsWith('member:') ? { color: memberLook(comment.author).color } : undefined}
        >
          {comment.author === 'persona' && <Sparkles size={11} aria-hidden />}
          {comment.author.startsWith('member:') && (
            <MemberAvatar
              initials={memberLook(comment.author).initials}
              color={memberLook(comment.author).color}
              size={16}
              avatar={memberLook(comment.author).avatar}
            />
          )}
          {actorName(comment.author)}
        </span>
        <span>{when(comment.createdAt)}</span>
      </div>
      <div class="select-text whitespace-pre-wrap text-[13px]">
        {splitMentions(comment.body, names).map((piece, i) =>
          piece.isMention ? (
            <span key={i} class="rounded-sm bg-primary/10 px-0.5 font-medium text-primary">
              {piece.text}
            </span>
          ) : (
            piece.text
          )
        )}
      </div>
      <button
        type="button"
        class="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        onClick={(e) => {
          e.stopPropagation();
          onReply();
        }}
      >
        <Reply size={11} aria-hidden />
        {copy.editor.comments.replyAction}
      </button>
      {statuses.map((status) => (
        <div key={status.text} class="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground" aria-live="polite">
          {status.isQueued ? <Clock size={11} aria-hidden /> : <LoaderCircle size={11} class="animate-spin" aria-hidden />}
          {status.text}
        </div>
      ))}
    </div>
  );
}

type ReplyBoxProps = {
  id: string | null;
  parent: number;
  /** What the box starts with: the mention of who is being replied to. */
  start: string;
  onClose: () => void;
  onSent: () => Promise<void>;
};

function ReplyBox({ id, parent, start, onClose, onSent }: ReplyBoxProps) {
  const [draft, setDraft] = useState(start);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.setSelectionRange(start.length, start.length);
  }, [start]);
  const send = async () => {
    if (!id || !draft.trim()) {
      return;
    }

    try {
      await api.comments.reply(id, parent, draft.trim());
    } catch (e) {
      notice.value = e instanceof Error ? e.message : String(e);

      return;
    }

    onClose();
    await onSent();
  };

  return (
    <div class="mt-1.5" onClick={(e) => e.stopPropagation()}>
      <MentionField text={draft} field={field} onText={setDraft} onSend={() => void send()} onCancel={onClose} />
      <div class="mt-1.5 flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {copy.common.cancel}
        </Button>
        <Button size="sm" disabled={!draft.trim()} onClick={() => void send()}>
          {copy.editor.comments.replyAction}
        </Button>
      </div>
    </div>
  );
}

/** Resolve or reopen a thread, or delete it. */
function ThreadActions({ id, thread, onDone }: { id: string | null; thread: Comment; onDone: () => Promise<void> }) {
  return (
    <div class="mt-1 flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
      <Button
        variant="ghost"
        size="sm"
        onClick={async () => {
          await api.comments.resolve(id!, thread.id, !thread.resolved);

          return onDone();
        }}
      >
        {thread.resolved ? (
          <>
            <Undo2 size={12} />
            {copy.editor.comments.reopen}
          </>
        ) : (
          <>
            <Check size={12} />
            {copy.editor.comments.resolve}
          </>
        )}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={async () => {
          await api.comments.delete(id!, thread.id);

          return onDone();
        }}
      >
        <Trash2 size={12} />
      </Button>
    </div>
  );
}

type Props = {
  id: string | null;
  thread: Comment;
  replies: Comment[];
  /** Whether the quoted passage is still in the document. */
  isFound: boolean;
  onJump: (comment: Comment) => void;
  onChange: () => Promise<void>;
};

/** A comment on a passage, with its replies. */
export function CommentThread({ id, thread, replies, isFound, onJump, onChange }: Props) {
  const names = useMentionNames();
  const statuses = askStatuses(id, thread, replies, names);
  const [replyingTo, setReplyingTo] = useState<Comment | null>(null);

  return (
    <div
      class={cn('rounded-lg border bg-card p-2 transition-colors', focusedComment.value === thread.id && 'border-primary/60', thread.resolved && 'opacity-60')}
      onClick={() => onJump(thread)}
    >
      <div class={cn('mb-1.5 line-clamp-2 border-l-2 pl-2 text-[11px] text-muted-foreground', isFound ? 'border-warning' : 'border-border line-through')}>
        {thread.quote}
      </div>
      {isAwaitingReview(thread, replies) && (
        <div class="mb-1.5 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{copy.editor.comments.readyForReview}</div>
      )}
      {[thread, ...replies].map((comment) => (
        <CommentEntry key={comment.id} comment={comment} names={names} statuses={statuses.get(comment.id) ?? []} onReply={() => setReplyingTo(comment)} />
      ))}
      {replyingTo && (
        <ReplyBox
          key={replyingTo.id}
          id={id}
          parent={thread.id}
          start={replyStart({ isUser: replyingTo.author === 'user', name: actorName(replyingTo.author) })}
          onClose={() => setReplyingTo(null)}
          onSent={onChange}
        />
      )}
      <ThreadActions id={id} thread={thread} onDone={onChange} />
    </div>
  );
}
