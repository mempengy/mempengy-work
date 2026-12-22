import { GitFork, MessageSquarePlus } from 'lucide-preact';
import type { Block } from '../../../../shared/transcript';
import { Markdown } from '../Markdown';
import { Tip } from '../ui/tooltip';
import { Button } from '../ui/button';
import { useEnter } from './enter';
import { CopyButton, MsgTime } from './msg-actions';
import { MESSAGE_BODY, MODERATOR_ROW, ModeratorAvatar, ModeratorName } from '../../huddle/components/huddle-messages';
import { copy } from '../../../../themes/active';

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
  hideHeader
}: {
  b: Extract<Block, { kind: 'text' }>;
  sideChatIndex?: number;
  actions?: ResponseActions;
  hideHeader?: boolean;
}) {
  return (
    <div
      class={useEnter(b.id)}
      data-side-chat-index={sideChatIndex}
      data-side-chat-label={sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`}
    >
      <div class={actions && !b.streaming ? 'group/resp' : undefined}>
        {b.inHuddle ? (
          <div class={MODERATOR_ROW}>
            {hideHeader ? <span class="w-8 shrink-0" /> : <ModeratorAvatar size={32} />}
            <div class="min-w-0 flex-1">
              {!hideHeader && <ModeratorName />}
              <div class={MESSAGE_BODY}>
                <Markdown text={b.text} streaming={b.streaming} />
              </div>
            </div>
          </div>
        ) : (
          <Markdown text={b.text} streaming={b.streaming} />
        )}
        {actions && !actions.busy && !b.streaming && (
          <div class="mt-1 flex translate-y-0.5 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-200 ease-[var(--ease)] group-hover/resp:translate-y-0 group-hover/resp:opacity-100 focus-within:translate-y-0 focus-within:opacity-100">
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
