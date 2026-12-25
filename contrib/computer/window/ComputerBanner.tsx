import { MousePointer2 } from 'lucide-preact';
import { stopRun } from '../../../src/renderer/src/agent';
import { personaName } from '../../../src/renderer/src/state';
import { computerSession } from './state';
import { STOP_KEYS } from '../common/rules';
import { copy } from '../../../src/themes/active';
import { Button } from '../../../src/renderer/src/components/ui/button';

/** Says that this chat is using the computer, with a way to stop it. */
export function ComputerBanner({ threadId }: { threadId: string | null }) {
  if (!threadId || computerSession.value?.threadId !== threadId) {
    return null;
  }

  return (
    // The tint sits on a solid background, so what scrolls under the banner does not show through it.
    <div class="shrink-0 bg-background">
      <div role="status" class="flex items-center gap-2 bg-danger/10 px-4 py-1.5 text-[13px] text-danger">
        <MousePointer2 size={14} class="shrink-0" />
        <span class="min-w-0 flex-1 truncate">{copy.chat.computer.inUse(personaName())}</span>
        <span class="text-xs tabular-nums opacity-70">{STOP_KEYS}</span>
        <Button size="sm" class="rounded-full bg-danger px-3.5 text-background" onClick={() => void stopRun(threadId)}>
          {copy.chat.computer.stop}
        </Button>
      </div>
    </div>
  );
}
