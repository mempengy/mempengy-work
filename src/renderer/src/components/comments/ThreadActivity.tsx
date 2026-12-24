import { usePaneThreadId } from '@/pane-context';
import { CircleAlert, Clock, Lock } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { api } from '@/api';
import { copy } from '../../../../themes/active';
import { ReplyingRow } from '../../actors/ReplyingRow';
import { ProfilePopover, profileForName } from '../../actors/ProfilePopover';
import { personaLook } from '../../actors/looks';
import { chatSlots, type Look } from '../../chat-slots';
import { notice, personaName } from '../../state';
import { Button } from '../ui/button';
import type { AskStatus } from './ask-status';
import { useCommentsStore } from '@/components/pane-view';

const lookFor = (name: string, threadId: string | null): Look | undefined =>
  name === personaName() ? personaLook() : chatSlots.members?.lookNamed(name, threadId);

/** One line about a request that is not being answered just now. */
function Note({ children }: { children: ComponentChildren }) {
  return (
    <div class="mb-1.5 flex items-center gap-2 px-2 text-[11px] text-muted-foreground" aria-live="polite">
      {children}
    </div>
  );
}

/** Text with the named expert turned into a profile popover trigger. */
function WithProfile({ text, name }: { text: string; name: string }) {
  const index = text.indexOf(name);
  const profile = profileForName(name, usePaneThreadId());
  if (index < 0 || !profile) {
    return <>{text}</>;
  }

  return (
    <>
      {text.slice(0, index)}
      <ProfilePopover profile={profile} class="font-medium text-foreground">
        {name}
      </ProfilePopover>
      {text.slice(index + name.length)}
    </>
  );
}

/** Who is replying in a thread, shown as the chat shows it, and what holds up the others. */
export function ThreadActivity({ threadId, commentId, statuses }: { threadId: string | null; commentId: number; statuses: AskStatus[] }) {
  const { commentsOpen } = useCommentsStore();
  const named = (state: AskStatus['state']) => statuses.filter((status) => status.state === state).map((status) => status.name);
  const [queued, waiting, stopped] = [named('queued'), named('waiting'), named('stopped')];
  const retry = () => {
    api.comments.ask(threadId!, commentId).catch((e) => (notice.value = e instanceof Error ? e.message : String(e)));
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <ReplyingRow people={named('replying').map((name) => lookFor(name, threadId)!)} />
      {queued.length > 0 && (
        <Note>
          <Clock size={11} aria-hidden />
          <span>
            <WithProfile text={copy.editor.comments.queued(queued.join(', '))} name={queued[0]} />
          </span>
        </Note>
      )}
      {waiting.length > 0 && (
        <Note>
          <Lock size={11} aria-hidden />
          <span class="min-w-0 flex-1">
            <WithProfile text={copy.editor.comments.waitingPermission(waiting[0])} name={waiting[0]} />
          </span>
          {/* The card to answer is in the chat, under the pane. */}
          <Button variant="ghost" size="sm" onClick={() => (commentsOpen.value = false)}>
            {copy.editor.comments.goToChat}
          </Button>
        </Note>
      )}
      {stopped.length > 0 && (
        <Note>
          <CircleAlert size={11} aria-hidden />
          <span class="min-w-0 flex-1">
            <WithProfile text={copy.editor.comments.unfinished(stopped[0])} name={stopped[0]} />
          </span>
          <Button variant="ghost" size="sm" onClick={retry}>
            {copy.editor.comments.retry}
          </Button>
        </Note>
      )}
    </div>
  );
}
