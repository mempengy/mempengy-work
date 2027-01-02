import { MousePointer2 } from 'lucide-react';
import { personaName, placeOf, places, stopRun } from '@mempengy/feature-api/renderer';
import { computerSession } from './state';
import { STOP_KEYS } from '@mempengy/shared/features/computer/common/rules';
import { copy as computerCopy } from '@mempengy/shared/features/computer/copy';
import { Button } from '@mempengy/ui/components/ui/button';

/** Says that this chat is using the computer, with a way to stop it. */
export function ComputerBanner({ threadId }: { threadId: string | null }) {
  if (!threadId || computerSession.value?.threadId !== threadId) {
    return null;
  }

  const placeId = placeOf(threadId);
  const cloudName = placeId ? places.value.find((place) => place.id === placeId)?.name : undefined;
  const label = cloudName ? computerCopy.banner.inUseFromCloud(cloudName) : computerCopy.banner.inUse(personaName());

  return (
    // The tint sits on a solid background, so what scrolls under the banner does not show through it.
    <div className="shrink-0 bg-background">
      <div role="status" className="flex items-center gap-2 bg-danger/10 px-4 py-1.5 text-[13px] text-danger">
        <MousePointer2 size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs tabular-nums opacity-70">{STOP_KEYS}</span>
        <Button size="sm" className="rounded-full bg-danger px-3.5 text-background" onClick={() => void stopRun(threadId)}>
          {computerCopy.banner.stop}
        </Button>
      </div>
    </div>
  );
}
