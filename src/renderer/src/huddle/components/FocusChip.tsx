import { X } from 'lucide-preact';
import { Button } from '../../components/ui/button';
import { copy } from '../../../../themes/active';
import { isHuddleLive } from '../members';
import { clearFocus } from '../mention';
import { focus } from '../state';

/** The expert the next message goes to. */
export function FocusChip({ threadId }: { threadId: string }) {
  if (!focus.value || isHuddleLive()) {
    return null;
  }

  return (
    <div class="flex px-3 pt-3">
      <span class="enter-soft inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
        {copy.chat.focus.talkingTo(focus.value.name)}
        <Button
          variant="ghost"
          size="icon-xs"
          class="size-4 text-primary"
          aria-label={copy.chat.focus.stop(focus.value.name)}
          onClick={() => clearFocus(threadId)}
        >
          <X size={10} />
        </Button>
      </span>
    </div>
  );
}
