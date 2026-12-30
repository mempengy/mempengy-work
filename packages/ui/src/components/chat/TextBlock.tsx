import { Fragment } from 'react';
import { GitFork, MessageSquarePlus } from 'lucide-react';
import type { Block } from '@mempengy/shared/transcript';
import { Markdown } from '../Markdown';
import { Tip } from '../ui/tooltip';
import { Button } from '../ui/button';
import { useEnter } from './enter';
import { ReplyQuote } from './ReplyQuote';
import type { ReplyQuoteInfo } from '../../chat-slots';
import { CopyButton, MsgTime } from './msg-actions';
import { chatSlots } from '../../chat-slots';
import { copy } from '@mempengy/themes/active';

/** What the hover row under the last text of a turn needs. */
export interface ResponseActions {
  /** The whole response of the turn, every text block joined. */
  text: string;
  at?: number;
  busy: boolean;
  onFork?: () => void;
  onSideChat?: () => void;
}

export function TextBlock({
  b,
  sideChatIndex,
  actions,
  isContinued = false,
  replyQuote
}: {
  b: Extract<Block, { kind: 'text' }>;
  sideChatIndex?: number;
  actions?: ResponseActions;
  /** Its author is named on the row before it. */
  isContinued?: boolean;
  replyQuote?: ReplyQuoteInfo;
}) {
  const Frame = chatSlots.transcript?.TextFrame ?? Fragment;

  return (
    <div
      className={useEnter(b.id)}
      data-reply={b.id}
      data-side-chat-index={sideChatIndex}
      data-side-chat-label={sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`}
    >
      <div className={actions && !b.streaming ? 'group/resp' : undefined}>
        <Frame block={b} isContinued={isContinued}>
          {replyQuote && <ReplyQuote quote={replyQuote} />}
          <Markdown text={b.text} streaming={b.streaming} />
        </Frame>
        {actions && !actions.busy && !b.streaming && (
          <div className="mt-1 flex translate-y-0.5 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-200 ease-[var(--ease)] group-hover/resp:translate-y-0 group-hover/resp:opacity-100 focus-within:translate-y-0 focus-within:opacity-100">
            <MsgTime at={actions.at} />
            <CopyButton text={actions.text} />
            {actions.onFork && (
              <Tip label={copy.chat.actions.forkHere}>
                <Button variant="ghost" size="xs" disabled={actions.busy} aria-label={copy.chat.actions.forkHere} onClick={actions.onFork}>
                  <GitFork size={11} />
                </Button>
              </Tip>
            )}
            {actions.onSideChat && (
              <Tip label={copy.chat.actions.askSide}>
                <Button variant="ghost" size="xs" disabled={actions.busy} aria-label={copy.chat.actions.askSide} onClick={actions.onSideChat}>
                  <MessageSquarePlus size={11} />
                </Button>
              </Tip>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
