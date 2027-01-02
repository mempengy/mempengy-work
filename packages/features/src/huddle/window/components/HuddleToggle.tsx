import { Users } from 'lucide-react';
import { cn, usePaneMode, usePaneNewChat, usePaneThread } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import { isHuddleLive } from '../members';
import { hasHuddleMode, isHuddleModeOn, toggleHuddle } from '../mode';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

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
  const idleTitle = on ? huddleCopy.mode.on : huddleCopy.mode.off;
  const title = live ? huddleCopy.mode.running : idleTitle;

  return (
    <Tip label={title}>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={on}
        aria-label={huddleCopy.mode.title}
        disabled={live}
        className={cn('shrink-0', on && 'bg-primary/10 text-primary hover:text-primary')}
        onClick={() => toggleHuddle(thread)}
      >
        <Users size={12} className="shrink-0" />
        <span className="@max-md:hidden">{huddleCopy.mode.title}</span>
      </Button>
    </Tip>
  );
}
