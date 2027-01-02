import { Check, MoreHorizontal, Sparkles, Trash2, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import type { Comment } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { agentLook } from '../../actors/looks';
import { ProfilePopover, profileForActor } from '../../actors/ProfilePopover';
import { actorName, notice } from '../../state';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { Clamp } from './Clamp';
import { CommentBody } from './CommentBody';
import { MentionField } from './MentionField';
import { ThreadActivity } from './ThreadActivity';
import { askStatuses } from './ask-status';
import { useMentionNames } from './use-mentions';
import type { QuoteContext } from './ranges';
import { useCommentsStore } from '@/components/pane-view';

const when = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const timeOnly = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function AuthorInline({ comment }: { comment: Comment }) {
  const look = comment.author.startsWith('agent:') ? agentLook(comment.author) : undefined;
  const profile = comment.author === 'user' ? undefined : profileForActor(comment.author);
  const name = actorName(comment.author);

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-[14px] text-muted-foreground">
      {look && (
        <ProfilePopover profile={profile} className="flex shrink-0 rounded-full">
          <MemberAvatar initials={look.initials} color={look.color} size={18} avatar={look.avatar} />
        </ProfilePopover>
      )}
      <ProfilePopover
        profile={profile}
        className={cn('flex min-w-0 items-center gap-1 font-medium', comment.author === 'persona' ? 'text-primary' : 'text-foreground')}
      >
        <span className="flex min-w-0 items-center gap-1" style={look ? { color: look.color } : undefined}>
          {comment.author === 'persona' && <Sparkles size={11} className="shrink-0" aria-hidden />}
          <span className="truncate" title={name}>
            {name}
          </span>
        </span>
      </ProfilePopover>
      <span className="shrink-0" title={when(comment.createdAt)}>
        · {timeOnly(comment.createdAt)}
      </span>
    </div>
  );
}

type EntryProps = {
  comment: Comment;
  names: string[];
  /** Given for a reply: the first comment goes only with its thread. */
  onDelete?: () => Promise<void>;
  /** The thread's buttons float over the right end of this header. */
  isUnderActions?: boolean;
  /** Used in the floating popover where the first comment's author is already in the header row. */
  hideHeader?: boolean;
  /** Compact inline author + time row with a subtle top divider for replies in the floating popover. */
  isCardReply?: boolean;
};

/** The menu on one reply, out of sight until the reply is pointed at or focused. */
function ReplyActions({ onDelete }: { onDelete: () => Promise<void> }) {
  return (
    <div
      className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100"
      onClick={(e) => e.stopPropagation()}
    >
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-5" title={copy.editor.comments.more} aria-label={copy.editor.comments.more}>
            <MoreHorizontal size={12} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end" className="min-w-36">
          <MenuItem className="rounded-md" onSelect={() => void onDelete()}>
            <Trash2 size={13} />
            {copy.editor.comments.deleteReply}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

/** One comment or reply: who wrote it and when, then its words with the mentions marked. */
function CommentEntry({ comment, names, onDelete, isUnderActions, hideHeader, isCardReply }: EntryProps) {
  const look = comment.author.startsWith('agent:') ? agentLook(comment.author) : undefined;
  const profile = comment.author === 'user' ? undefined : profileForActor(comment.author);
  const name = actorName(comment.author);

  if (hideHeader) {
    return (
      <div className="group mb-3">
        <CommentBody body={comment.body} names={names} isMarkdown={comment.author !== 'user'} />
      </div>
    );
  }

  if (isCardReply) {
    return (
      <div className="group mb-3 border-t border-border/60 pt-2.5">
        <div className="mb-1 flex items-center justify-between gap-2">
          <AuthorInline comment={comment} />
          {onDelete && <ReplyActions onDelete={onDelete} />}
        </div>
        <CommentBody body={comment.body} names={names} isMarkdown={comment.author !== 'user'} />
      </div>
    );
  }

  return (
    <div className="group mb-4">
      <div className={cn('mb-1 flex items-center gap-2 text-[11px] leading-[14px] text-muted-foreground', isUnderActions && 'pr-14')}>
        {look && (
          <ProfilePopover profile={profile} className="flex shrink-0 rounded-full">
            <MemberAvatar initials={look.initials} color={look.color} size={24} avatar={look.avatar} />
          </ProfilePopover>
        )}
        <div className="min-w-0 flex-1">
          <ProfilePopover
            profile={profile}
            className={cn('flex max-w-full items-center gap-1 font-medium', comment.author === 'persona' ? 'text-primary' : 'text-foreground')}
          >
            <span className="flex min-w-0 items-center gap-1" style={look ? { color: look.color } : undefined}>
              {comment.author === 'persona' && <Sparkles size={11} className="shrink-0" aria-hidden />}
              <span className="truncate" title={name}>
                {name}
              </span>
            </span>
          </ProfilePopover>
          <div className="truncate">{when(comment.createdAt)}</div>
        </div>
        {onDelete && <ReplyActions onDelete={onDelete} />}
      </div>
      <CommentBody body={comment.body} names={names} isMarkdown={comment.author !== 'user'} />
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

/** The reply box of a thread, folded away while its card is compact. It is not removed, so a reply being written is kept. */
function ThreadReply({ isTucked, ...props }: ReplyBoxProps & { isTucked: boolean }) {
  return (
    <div className="unfold unfold-instant" data-state={isTucked ? 'closed' : 'open'}>
      <div>
        <ReplyBox {...props} />
      </div>
    </div>
  );
}

/** Resolve or reopen a thread, or delete it from the menu. */
function ThreadActions({ id, thread, isIconOnly, onDone }: { id: string | null; thread: Comment; isIconOnly: boolean; onDone: () => Promise<void> }) {
  const resolveLabel = thread.resolved ? copy.editor.comments.reopen : copy.editor.comments.resolve;
  const ResolveIcon = thread.resolved ? Undo2 : Check;

  return (
    <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
      <Button
        variant="ghost"
        size={isIconOnly ? 'icon' : 'sm'}
        title={isIconOnly ? resolveLabel : undefined}
        aria-label={resolveLabel}
        onClick={async () => {
          await api.comments.resolve(id!, thread.id, !thread.resolved);

          return onDone();
        }}
      >
        <ResolveIcon size={isIconOnly ? 14 : 12} />
        {!isIconOnly && resolveLabel}
      </Button>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon" title={copy.editor.comments.more} aria-label={copy.editor.comments.more}>
            <MoreHorizontal size={14} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end" className="min-w-36">
          <MenuItem
            className="rounded-md"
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
  /** Shown in place of the quoted words. */
  label?: string;
  /** Given when the thread is all there is in a card beside its passage: no frame and no quote, and these go in its top row. */
  card?: { lead: ReactNode; trail: ReactNode; hasPager?: boolean };
  /** Given beside the text: no quote, and until selected only the first comment. */
  aligned?: { isSelected: boolean };
  onJump: (comment: Comment) => void;
  onChange: () => Promise<void>;
};

type HeaderProps = Pick<Props, 'id' | 'thread' | 'isFound' | 'context' | 'label' | 'card' | 'aligned' | 'onChange'>;

/** What tops a thread: the quoted words, or in a floating card the author inline with icon-only actions (plus a slim pager bar when 2+ threads share a passage). */
function ThreadHeader({ id, thread, isFound, context, label, card, aligned, onChange }: HeaderProps) {
  const actions = <ThreadActions id={id} thread={thread} isIconOnly={!!aligned || !!card} onDone={onChange} />;
  if (aligned) {
    return <div className="absolute right-2 top-2">{actions}</div>;
  }

  if (card) {
    return (
      <div className="mb-2 space-y-1.5">
        {card.hasPager && (
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-[11px] text-muted-foreground">
            <div className="flex min-w-0 items-center gap-1">{card.lead}</div>
            {card.trail}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <AuthorInline comment={thread} />
          <div className="flex shrink-0 items-center gap-0.5">
            {actions}
            {!card.hasPager && card.trail}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-3 flex items-start gap-2">
      <div
        className={cn(
          'mt-1 line-clamp-2 min-w-0 flex-1 border-l-2 pl-2 text-[11px] text-muted-foreground',
          isFound ? 'border-warning' : 'border-border line-through'
        )}
      >
        {context?.before}
        <span className={cn(isFound && 'rounded-sm bg-warning/20 text-foreground')}>{label ?? thread.quote}</span>
        {context?.after}
      </div>
      {actions}
    </div>
  );
}

type EntriesProps = {
  thread: Comment;
  replies: Comment[];
  names: string[];
  /** Only the first comment, cut short, and how many follow. */
  isCompact: boolean;
  /** The thread's buttons float over the first comment's header. */
  isUnderActions: boolean;
  /** Floating card layout: first comment's author is in the card header, replies use compact dividers. */
  isCard: boolean;
  onDelete: (replyId: number) => Promise<void>;
};

function ThreadEntries({ thread, replies, names, isCompact, isUnderActions, isCard, onDelete }: EntriesProps) {
  return (
    <>
      <Clamp isClamped={isCompact}>
        <div className={cn(isCompact && '[&>*]:mb-0')}>
          <CommentEntry comment={thread} names={names} isUnderActions={isUnderActions} hideHeader={isCard} />
        </div>
      </Clamp>
      {isCompact && replies.length > 0 && <div className="mt-1 text-[11px] text-muted-foreground">{copy.editor.comments.moreReplies(replies.length)}</div>}
      <div className="unfold unfold-instant" data-state={isCompact ? 'closed' : 'open'}>
        <div>
          {replies.map((reply) => (
            <CommentEntry key={reply.id} comment={reply} names={names} isCardReply={isCard} onDelete={() => onDelete(reply.id)} />
          ))}
        </div>
      </div>
    </>
  );
}

/** A comment on a passage, with its replies. */
export function CommentThread({ id, thread, replies, isFound, context, label, card, aligned, onJump, onChange }: Props) {
  const { focusedComment } = useCommentsStore();
  const names = useMentionNames();
  const statuses = askStatuses(id, thread, replies, names);
  const isCompact = !!aligned && !aligned.isSelected;
  const deleteReply = async (replyId: number) => {
    await api.comments.delete(id!, replyId);
    await onChange();
  };

  return (
    <div
      className={cn(
        !card && 'rounded-lg border bg-card p-3 transition-[border-color,box-shadow]',
        !card && focusedComment.value === thread.id && 'border-primary/60',
        aligned && 'relative cursor-pointer',
        // The selected card is lifted where it stands: moving it sideways would break the line the cards make.
        aligned?.isSelected && 'shadow-popover',
        thread.resolved && 'opacity-60'
      )}
      data-thread={thread.id}
      onClick={() => onJump(thread)}
    >
      {/* One box for all of it, so that its height can be read while the card's own box is sliding. */}
      <div data-card-body className="flow-root">
        <ThreadHeader id={id} thread={thread} isFound={isFound} context={context} label={label} card={card} aligned={aligned} onChange={onChange} />
        <ThreadEntries
          thread={thread}
          replies={replies}
          names={names}
          isCompact={isCompact}
          isUnderActions={!!aligned}
          isCard={!!card}
          onDelete={deleteReply}
        />
        <ThreadActivity threadId={id} commentId={thread.id} statuses={statuses} />
        <ThreadReply id={id} parent={thread.id} onSent={onChange} isTucked={isCompact} />
      </div>
    </div>
  );
}
