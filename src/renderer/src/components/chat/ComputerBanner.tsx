import { MousePointer2 } from 'lucide-preact';
import { stopRun } from '@/agent';
import { personaName } from '@/state';
import { computerSession } from '@/state/computer';
import { STOP_KEYS } from '../../../../shared/computer';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';

/** Says that this chat is using the computer, with a way to stop it. */
export function ComputerBanner({ threadId }: { threadId: string | null }) {
  if (!threadId || computerSession.value?.threadId !== threadId) {
    return null;
  }

  return (
    <div role="status" class="flex shrink-0 items-center gap-2 bg-danger/10 px-4 py-1.5 text-[13px] text-danger">
      <MousePointer2 size={14} class="shrink-0" />
      <span class="min-w-0 flex-1 truncate">{copy.chat.computer.inUse(personaName())}</span>
      <span class="text-xs tabular-nums">{STOP_KEYS}</span>
      <Button variant="danger" size="sm" onClick={() => void stopRun()}>
        {copy.chat.computer.stop}
      </Button>
    </div>
  );
}
