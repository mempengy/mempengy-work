import { BellRing } from 'lucide-react';
import type { Block } from '@mempengy/shared/transcript';
import { cn } from '@/lib/utils';
import { Separator } from '../ui/separator';
import { useEnter } from './enter';
import { copy } from '@mempengy/themes/active';

/** Says why the agent carried on without a message from the user: what finished in the background. */
export function WakeNote({ b }: { b: Extract<Block, { kind: 'wake' }> }) {
  return (
    <div className={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <Separator className="flex-1" />
      <span className="flex min-w-0 items-center gap-1.5 text-center">
        <BellRing size={12} className="shrink-0" />
        <span>{b.finished.map(({ name, status, label }) => label ?? copy.chat.wake.job(name, status)).join(' · ')}</span>
      </span>
      <Separator className="flex-1" />
    </div>
  );
}
