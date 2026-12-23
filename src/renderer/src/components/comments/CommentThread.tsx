import { Check, Send, Sparkles, Trash2, Undo2 } from 'lucide-preact';
import { useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { memberLook } from '../../actors/looks';
import { actorName } from '../../state';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { focusedComment } from './store';

const when = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** One comment or reply, with who wrote it. */
function CommentEntry({ comment }: { comment: Comment }) {
  return (
    <div class="mb-1.5">
      <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span
          class={cn('flex items-center gap-1 font-medium', comment.author !== 'user' && comment.author === 'persona' ? 'text-primary' : 'text-foreground')}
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
      <div class="select-text whitespace-pre-wrap text-[13px]">{comment.body}</div>
    </div>
  );
}

function Reply({ id, parent, onDone }: { id: string | null; parent: number; onDone: () => void }) {
  const [draft, setDraft] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const go = async () => {
    if (!id || !draft.trim()) {
      return;
    }

    await api.comments.reply(id, parent, draft.trim());
    setDraft('');
    onDone();
  };

  return (
    <div class="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <Input
        ref={ref}
        value={draft}
        placeholder={copy.editor.comments.reply}
        class="h-7 min-w-0 flex-1 bg-background px-2 text-xs"
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && void go()}
      />
      <Button variant="ghost" size="icon" disabled={!draft.trim()} onClick={() => void go()}>
        <Send size={12} />
      </Button>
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

/** The user's thread, still open, that someone else has answered last: it is waiting for the user to look. */
const isAwaitingReview = (thread: Comment, replies: Comment[]) => {
  const last = replies[replies.length - 1];

  return !thread.resolved && thread.author === 'user' && !!last && last.author !== 'user';
};

/** A comment on a passage, with its replies. */
export function CommentThread({ id, thread, replies, isFound, onJump, onChange }: Props) {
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
        <CommentEntry key={comment.id} comment={comment} />
      ))}
      <Reply id={id} parent={thread.id} onDone={onChange} />
      <ThreadActions id={id} thread={thread} onDone={onChange} />
    </div>
  );
}
