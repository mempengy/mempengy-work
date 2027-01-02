import { Monitor } from 'lucide-react';
import { frameKey, lastFrames, PreviewCard } from '@mempengy/feature-api/renderer';

import { copy as computerCopy } from '@mempengy/shared/features/computer/copy';

/** What stays in the conversation where the agent worked in a window. */
export function LastWindowCard({ threadId, appName, windowId, image }: { threadId: string; appName: string; windowId: number; image?: string }) {
  const still = lastFrames.value[frameKey(threadId, windowId)] ?? image;

  return (
    <PreviewCard
      picture={still && <img src={still} alt={computerCopy.banner.preview(appName)} className="h-full w-full object-contain" />}
      icon={<Monitor size={16} className="shrink-0" />}
      title={appName}
      detail={computerCopy.lastView}
    />
  );
}
