import { Users } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { Tip } from '../../../../src/renderer/src/components/ui/tooltip';
import { copy } from '../../../../src/themes/active';
import { isHuddleLive } from '../members';
import { hasHuddleMode, isHuddleModeOn, toggleHuddle } from '../mode';
import { usePaneMode, usePaneNewChat, usePaneThread } from '@/pane-context';

/** Huddle mode switch for work chats: the agent decides who joins and starts the huddle; you approve it. Off-limits while a huddle runs. */
export function HuddleToggle() {
  const thread = usePaneThread();
  const mode = usePaneMode();
  const newChat = usePaneNewChat();
  if (!hasHuddleMode(mode)) {
    return null;
  }

  const live = !!thread && isHuddleLive(thread.id);
  const on = !live && isHuddleModeOn(thread, newChat.modes);
  const idleTitle = on ? copy.chat.huddleMode.on : copy.chat.huddleMode.off;
  const title = live ? copy.chat.huddleMode.running : idleTitle;

  return (
    <Tip label={title}>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={on}
        aria-label={copy.chat.huddleMode.title}
        disabled={live}
        class={cn('shrink-0', on && 'bg-primary/10 text-primary hover:text-primary')}
        onClick={() => toggleHuddle(thread)}
      >
        <Users size={12} class="shrink-0" />
        <span class="@max-md:hidden">{copy.chat.huddleMode.title}</span>
      </Button>
    </Tip>
  );
}
