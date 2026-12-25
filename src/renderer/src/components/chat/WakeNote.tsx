import { BellRing } from 'lucide-preact';
import type { Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Separator } from '../ui/separator';
import { useEnter } from './enter';
import { copy } from '../../../../themes/active';

/** Says why the agent carried on without a message from the user: what finished in the background. */
export function WakeNote({ b }: { b: Extract<Block, { kind: 'wake' }> }) {
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <Separator class="flex-1" />
      <span class="flex min-w-0 items-center gap-1.5 text-center">
        <BellRing size={12} class="shrink-0" />
        <span>{b.finished.map(({ name, status, label }) => label ?? copy.chat.wake.job(name, status)).join(' · ')}</span>
      </span>
      <Separator class="flex-1" />
    </div>
  );
}
