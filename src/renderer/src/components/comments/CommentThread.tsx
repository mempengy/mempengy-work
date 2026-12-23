import { Check, Clock, LoaderCircle, MoreHorizontal, Sparkles, Trash2, Undo2 } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { memberLook } from '../../actors/looks';
import { actorName, notice } from '../../state';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { CommentBody } from './CommentBody';
import { MentionField } from './MentionField';
import { askStatuses, type AskStatus } from './ask-status';
import { useMentionNames } from './use-mentions';
import type { QuoteContext } from './ranges';
import { focusedComment } from './store';

const when = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type EntryProps = {
  comment: Comment;
  names: string[];
  statuses: AskStatus[];
};

/** One comment or reply: who wrote it, its words with the mentions marked, and what those it asked are doing. */
function CommentEntry({ comment, names, statuses }: EntryProps) {
  return (
    <div class="mb-4">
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
      <CommentBody body={comment.body} names={names} isMarkdown={comment.author !== 'user'} />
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
  onSent: () => Promise<void>;
};

/** One line until there is more to hold. Escape leaves it, and keeps what was typed. */
function ReplyBox({ id, parent, onSent }: ReplyBoxProps) {
  const [draft, setDraft] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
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

    setDraft('');
    await onSent();
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <MentionField
        text={draft}
        field={field}
        rows={1}
        sendLabel={copy.editor.comments.replyAction}
        onText={setDraft}
        onSend={() => void send()}
        onCancel={() => field.current?.blur()}
      />
    </div>
  );
}

/** Resolve or reopen a thread, or delete it from the menu. */
function ThreadActions({ id, thread, onDone }: { id: string | null; thread: Comment; onDone: () => Promise<void> }) {
  return (
    <div class="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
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
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon" title={copy.editor.comments.more} aria-label={copy.editor.comments.more}>
            <MoreHorizontal size={14} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end" class="min-w-36">
          <MenuItem
            class="rounded-md"
            onSelect={async () => {
              await api.comments.delete(id!, thread.id);
              await onDone();
            }}
          >
            <Trash2 size={13} />
            {copy.editor.comments.delete}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

type Props = {
  id: string | null;
  thread: Comment;
  replies: Comment[];
  /** Whether the quoted passage is still in the document. */
  isFound: boolean;
  /** The words on either side of the passage. */
  context?: QuoteContext;
  /** Given when the thread is all there is in a card beside its passage: no frame and no quote, and these go in its top row. */
  card?: { lead: ComponentChildren; trail: ComponentChildren };
  onJump: (comment: Comment) => void;
  onChange: () => Promise<void>;
};

/** A comment on a passage, with its replies. */
export function CommentThread({ id, thread, replies, isFound, context, card, onJump, onChange }: Props) {
  const names = useMentionNames();
  const statuses = askStatuses(id, thread, replies, names);

  return (
    <div
      class={cn(
        !card && 'rounded-lg border bg-card p-3 transition-colors',
        !card && focusedComment.value === thread.id && 'border-primary/60',
        thread.resolved && 'opacity-60'
      )}
      data-thread={thread.id}
      onClick={() => onJump(thread)}
    >
      <div class="mb-3 flex items-start gap-2">
        {card ? (
          <div class="flex min-w-0 flex-1 items-center gap-1 self-center text-[11px] text-muted-foreground">{card.lead}</div>
        ) : (
          <div
            class={cn(
              'mt-1 line-clamp-2 min-w-0 flex-1 border-l-2 pl-2 text-[11px] text-muted-foreground',
              isFound ? 'border-warning' : 'border-border line-through'
            )}
          >
            {context?.before}
            <span class={cn(isFound && 'rounded-sm bg-warning/20 text-foreground')}>{thread.quote}</span>
            {context?.after}
          </div>
        )}
        <ThreadActions id={id} thread={thread} onDone={onChange} />
        {card?.trail}
      </div>
      {[thread, ...replies].map((comment) => (
        <CommentEntry key={comment.id} comment={comment} names={names} statuses={statuses.get(comment.id) ?? []} />
      ))}
      <ReplyBox id={id} parent={thread.id} onSent={onChange} />
    </div>
  );
}
