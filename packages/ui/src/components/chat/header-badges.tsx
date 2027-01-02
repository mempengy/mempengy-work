import { GitFork } from 'lucide-react';
import { selectThread, threadById } from '@/state';
import { cn } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Tip } from '../ui/tooltip';
import { CHIP } from './composer-parts';
import { copy } from '@mempengy/themes/active';

/** Where a forked chat came from. */
export function ForkOrigin({ parentId }: { parentId: string }) {
  const parentThread = threadById(parentId);
  if (!parentThread) {
    return (
      <Badge shape="pill" className="h-6 gap-1">
        <GitFork size={10} className="shrink-0" />
        <span>{copy.chat.header.forked}</span>
      </Badge>
    );
  }

  return (
    <Tip label={copy.chat.header.openParent(parentThread.title)}>
      <button
        type="button"
        onClick={() => void selectThread(parentThread.id)}
        className="no-drag flex h-6 max-w-44 min-w-0 shrink items-center gap-1 rounded-full border border-border/60 bg-muted/80 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <GitFork size={10} className="shrink-0" />
        <span className="truncate">{copy.chat.header.from(parentThread.title)}</span>
      </button>
    </Tip>
  );
}

interface StatusBadgeProps {
  chip: keyof typeof CHIP;
  isRunning: boolean;
  /** Scrolls to the newest message, where a request waits. */
  follow: () => void;
}

export function StatusBadge({ chip, isRunning, follow }: StatusBadgeProps) {
  const isRequest = chip === 'approval' || chip === 'asking';
  const isLive = chip === 'working' || chip === 'thinking' || chip === 'summarizing' || isRequest;

  return (
    <Badge
      role={isRequest ? 'button' : undefined}
      title={isRequest ? copy.chat.list.jumpToRequest : undefined}
      onClick={isRequest ? () => follow() : undefined}
      variant={CHIP[chip][1]}
      shape="pill"
      className={cn(
        isRunning && 'enter-soft',
        isRequest && 'no-drag',
        'h-6 gap-1.5 whitespace-nowrap px-2.5',
        isRequest && 'cursor-pointer hover:brightness-95'
      )}
    >
      {isLive && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {CHIP[chip][0]}
    </Badge>
  );
}
