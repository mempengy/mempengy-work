import { CornerDownRight, GitFork, RotateCcw } from 'lucide-react';
import type { Attachment } from '@/attachments';
import { splitQuotes } from '@/quotes';
import { cn } from '@/lib/utils';
import { Tip } from '../ui/tooltip';
import { useEnter } from './enter';
import { Thumb, AttachChip } from './attachment-chips';
import { Button } from '../ui/button';
import { CopyButton, MsgTime } from './msg-actions';
import { chatSlots } from '../../chat-slots';
import { copy } from '@mempengy/themes/active';

interface UserActionsProps {
  text: string;
  at?: number;
  onRewind?: () => void;
  onFork?: () => void;
  busy?: boolean;
}

/** The row under a message, shown on hover. */
function UserActions({ text, at, onRewind, onFork, busy }: UserActionsProps) {
  return (
    <div className="flex translate-y-0.5 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-200 ease-[var(--ease)] group-hover/msg:translate-y-0 group-hover/msg:opacity-100 focus-within:translate-y-0 focus-within:opacity-100">
      <MsgTime at={at} />
      {onRewind && (
        <Tip label={copy.chat.user.rewindEdit}>
          <Button variant="ghost" size="xs" disabled={busy} aria-label={copy.chat.user.rewindEditLabel} onClick={onRewind}>
            <RotateCcw size={11} />
            {copy.chat.user.rewind}
          </Button>
        </Tip>
      )}
      {onFork && (
        <Tip label={copy.chat.user.forkEdit}>
          <Button variant="ghost" size="xs" disabled={busy} aria-label={copy.chat.user.forkEditLabel} onClick={onFork}>
            <GitFork size={11} />
            {copy.chat.user.fork}
          </Button>
        </Tip>
      )}
      <CopyButton text={text} />
    </div>
  );
}

const PlainText = ({ text }: { text: string }) => <>{text}</>;

export function UserMsg({
  id,
  text,
  attachments,
  at,
  replyTo,
  onRewind,
  onFork,
  busy,
  sideChatIndex,
  isSettled
}: {
  id: number;
  text: string;
  attachments?: Attachment[];
  at?: number;
  replyTo?: string;
  onRewind?: () => void;
  onFork?: () => void;
  busy?: boolean;
  sideChatIndex: number;
  isSettled?: boolean;
}) {
  const { quotes: qs, question } = splitQuotes(text);
  const UserText = chatSlots.transcript?.UserText ?? PlainText;
  const enterClass = useEnter(id);

  return (
    <div
      data-block-id={id}
      data-side-chat-index={sideChatIndex}
      data-side-chat-label={`User message ${sideChatIndex + 1}`}
      className={cn(isSettled ? '' : enterClass, 'group/msg ml-auto mt-8 flex max-w-[80%] flex-col items-end gap-1.5')}
    >
      {attachments && attachments.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {attachments.map((attachment) =>
            attachment.kind === 'image' ? (
              <Thumb key={attachment.id} id={attachment.id} name={attachment.name} className="max-h-40 max-w-64 rounded-xl border" />
            ) : (
              <AttachChip key={attachment.id} a={attachment} />
            )
          )}
        </div>
      )}
      {qs.map((quote, i) => (
        <div key={i} className="max-w-full rounded-lg border-l-2 border-primary/50 bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
          {quote.from && <div className="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{quote.from}</div>}
          <div className="line-clamp-4 select-text whitespace-pre-wrap">{quote.text}</div>
        </div>
      ))}
      {replyTo && (
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <CornerDownRight size={11} className="shrink-0" />
          {copy.chat.user.replyTo}
          <span className="font-medium text-foreground/80">{replyTo}</span>
        </div>
      )}
      {question && (
        <div className="select-text whitespace-pre-wrap rounded-2xl bg-accent px-4 py-2.5 leading-relaxed">
          <UserText text={question} />
        </div>
      )}
      <UserActions text={text} at={at} onRewind={onRewind} onFork={onFork} busy={busy} />
    </div>
  );
}
